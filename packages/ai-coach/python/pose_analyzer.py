import argparse
from contextlib import ExitStack
from dataclasses import dataclass
import hashlib
import json
import math
import os
from pathlib import Path
import signal
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

from decoder_sandbox import limit_resources, restrict_files


MODEL_SHA256 = "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a"
MAX_DURATION_MS = 60_000
MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_FRAMES = 3600
MAX_TIMEOUT_MS = 90_000
MIN_ANALYSIS_FPS = 5
MIN_CONFIDENCE = 0.5
PHASES = ("unit_turn", "contact", "follow_through")
SIDES = ("left", "right")
COCO_LANDMARKS = {
    0: "nose", 2: "left_eye", 5: "right_eye", 7: "left_ear", 8: "right_ear",
    11: "left_shoulder", 12: "right_shoulder", 13: "left_elbow", 14: "right_elbow",
    15: "left_wrist", 16: "right_wrist", 23: "left_hip", 24: "right_hip",
    25: "left_knee", 26: "right_knee", 27: "left_ankle", 28: "right_ankle",
}
SKELETON = [
    ("left_shoulder", "right_shoulder"), ("left_hip", "right_hip"),
    ("left_shoulder", "left_hip"), ("right_shoulder", "right_hip"),
    ("left_shoulder", "left_elbow"), ("right_shoulder", "right_elbow"),
    ("left_elbow", "left_wrist"), ("right_elbow", "right_wrist"),
    ("left_hip", "left_knee"), ("right_hip", "right_knee"),
    ("left_knee", "left_ankle"), ("right_knee", "right_ankle"),
]


class AnalysisError(Exception):
    pass


@dataclass
class PoseFrame:
    timestamp: float
    points: dict
    world: dict
    scores: dict
    confidence: float = 0

    @property
    def offset(self):
        return math.floor(self.timestamp)


def model_file():
    override = os.environ.get("COURTSIDE_POSE_MODEL_PATH")
    model = Path(override) if override else Path.home() / ".cache/courtside-ai-coach/pose_landmarker_lite.task"
    if model.is_file() and 0 < model.stat().st_size <= 8_000_000:
        if hashlib.sha256(model.read_bytes()).hexdigest() == MODEL_SHA256:
            return str(model.resolve())
    raise AnalysisError("analyzer_unavailable")


def verify_video(path):
    if path.is_symlink():
        raise AnalysisError("invalid_video")
    try:
        info = path.stat()
    except FileNotFoundError as error:
        raise AnalysisError("no_video_uploaded") from error
    if not stat.S_ISREG(info.st_mode) or info.st_size < 12:
        raise AnalysisError("invalid_video")
    if info.st_size > MAX_FILE_BYTES:
        raise AnalysisError("video_limit_exceeded")
    with path.open("rb") as clip:
        header = clip.read(12)
    if header[4:8] in (b"ftyp", b"moov", b"wide", b"free", b"mdat") and int.from_bytes(header[:4], "big") >= 8:
        return "mov,mp4,m4a,3gp,3g2,mj2"
    if header[:4] == b"\x1a\x45\xdf\xa3":
        return "matroska,webm"
    if header[:4] == b"OggS":
        return "ogg"
    if header[:4] == b"RIFF" and header[8:12] == b"AVI ":
        return "avi"
    raise AnalysisError("invalid_video")


def open_video(path):
    capture = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
    if not capture.isOpened():
        capture.release()
        raise AnalysisError("invalid_video")
    return capture


def check_deadline(deadline):
    if deadline is not None and time.monotonic() >= deadline:
        raise AnalysisError("provider_timeout")


def video_frames(capture, fps, duration, deadline=None):
    start_pts = None
    previous = -1
    for index in range(MAX_FRAMES + 1):
        check_deadline(deadline)
        ok, image = capture.read()
        check_deadline(deadline)
        if not ok:
            return
        height, width = image.shape[:2]
        if min(height, width) <= 0:
            raise AnalysisError("invalid_video")
        if max(height, width) > 3840 or width * height > 3840 * 2160:
            raise AnalysisError("video_limit_exceeded")
        if index == MAX_FRAMES:
            raise AnalysisError("video_limit_exceeded")
        pts = capture.get(cv2.CAP_PROP_POS_MSEC)
        if start_pts is None and math.isfinite(pts):
            start_pts = pts
        if start_pts is None or not math.isfinite(pts) or (index > 0 and pts == 0 and start_pts == 0):
            elapsed = max(previous + 1000 / fps, index * 1000 / fps) if index else 0
        else:
            elapsed = pts - start_pts
        if elapsed < previous:
            raise AnalysisError("invalid_video")
        if elapsed >= duration:
            raise AnalysisError("video_limit_exceeded")
        previous = elapsed
        yield elapsed, image


def detect_frames(path, model, max_fps, clip_duration, deadline=None):
    capture = open_video(path)
    try:
        fps = capture.get(cv2.CAP_PROP_FPS)
        count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
        width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if not (0 < fps <= 120 and width > 0 and height > 0):
            raise AnalysisError("invalid_video")
        if fps < MIN_ANALYSIS_FPS:
            raise AnalysisError("insufficient_frame_rate")
        nominal_duration = math.ceil(count * 1000 / fps) if math.isfinite(count) and count > 0 else 0
        if ((clip_duration and clip_duration > MAX_DURATION_MS) or max(width, height) > 3840 or
                width * height > 3840 * 2160):
            raise AnalysisError("video_limit_exceeded")
        if max_fps is not None and fps > max_fps:
            raise AnalysisError("video_limit_exceeded")
        frames = []
        detector_time = -1
        vision = mp.tasks.vision
        options = vision.PoseLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_path=model),
            running_mode=vision.RunningMode.VIDEO,
            num_poses=1,
        )
        with vision.PoseLandmarker.create_from_options(options) as detector:
            for timestamp, image in video_frames(capture, fps, clip_duration or MAX_DURATION_MS, deadline):
                if image.shape[:2] != (height, width):
                    raise AnalysisError("invalid_video")
                ratio = min(1, 960 / max(image.shape[:2]))
                if ratio < 1:
                    image = cv2.resize(image, None, fx=ratio, fy=ratio, interpolation=cv2.INTER_AREA)
                rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
                detector_time = max(round(timestamp), detector_time + 1)
                result = detector.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), detector_time)
                check_deadline(deadline)
                points, world, scores = {}, {}, {}
                if result.pose_landmarks:
                    for index, name in COCO_LANDMARKS.items():
                        xy = result.pose_landmarks[0][index]
                        score = min(xy.visibility or 0, xy.presence or 0)
                        if score < MIN_CONFIDENCE or not math.isfinite(score):
                            continue
                        point = np.array([xy.x * width, xy.y * height])
                        if np.isfinite(point).all() and in_frame(point, width, height):
                            points[name] = point
                            scores[name] = min(1, score)
                            if result.pose_world_landmarks:
                                xyz = result.pose_world_landmarks[0][index]
                                position = np.array([xyz.x, xyz.y, xyz.z])
                                if np.isfinite(position).all():
                                    world[name] = position
                frames.append(PoseFrame(timestamp, points, world, scores,
                                        float(np.mean(list(scores.values()))) if scores else 0))
        if not frames:
            raise AnalysisError("invalid_video")
        last = frames[-1].timestamp
        duration = clip_duration or (nominal_duration if nominal_duration > last and len(frames) == count
                                     else math.ceil(last + 1000 / fps))
        if duration > MAX_DURATION_MS:
            raise AnalysisError("video_limit_exceeded")
        return frames, duration, fps, width, height
    finally:
        capture.release()


def in_frame(point, width, height):
    return 0 <= point[0] <= width and 0 <= point[1] <= height


def norm(vector):
    return float(np.linalg.norm(vector))


def point_pair(points, names):
    if all(name in points for name in names):
        return [points[name] for name in names]
    return None


def angle(a, b):
    lengths = norm(a) * norm(b)
    return math.degrees(math.acos(float(np.clip(np.dot(a, b) / lengths, -1, 1)))) if lengths > 1e-9 else None


def measure_angles(frame, side):
    angles = {}
    world = frame.world
    for part, name in (("shoulder", "shoulderRotationDeg"), ("hip", "hipTurnDeg")):
        pair = point_pair(world, [f"{s}_{part}" for s in SIDES])
        if pair is not None:
            x, _, z = pair[1] - pair[0]
            if math.hypot(x, z) > 1e-9:
                angles[name] = math.degrees(math.atan2(z, x)) % 360
    for joints, name in ((("hip", "knee", "ankle"), "kneeBendDeg"),
                         (("shoulder", "elbow", "wrist"), "dominantElbowDeg")):
        triplet = point_pair(world, [f"{side}_{joint}" for joint in joints])
        if triplet is not None:
            a, b, c = triplet
            degrees = angle(a - b, c - b)
            if degrees is not None:
                angles[name] = 180 - degrees if name == "kneeBendDeg" else degrees
    torso = point_pair(world, ["left_shoulder", "right_shoulder", "left_hip", "right_hip"])
    if torso is not None:
        lean = angle(torso[0] + torso[1] - torso[2] - torso[3], np.array([0, -1, 0]))
        if lean is not None:
            angles["torsoTiltDeg"] = lean
    return {name: round(value, 2) for name, value in angles.items()}


def wrist_motion(frames, side, diagonal):
    wrists = [frame.points.get(f"{side}_wrist") for frame in frames]
    raw = [None] * len(frames)
    for i in range(1, len(frames) - 1):
        elapsed = (frames[i + 1].timestamp - frames[i - 1].timestamp) / 1000
        if elapsed > 0 and all(p is not None for p in wrists[i - 1:i + 2]):
            raw[i] = norm(wrists[i + 1] - wrists[i - 1]) / diagonal / elapsed
    smoothed = [
        float(np.median([v for v in raw[max(0, i - 1):i + 2] if v is not None]))
        if speed is not None else None for i, speed in enumerate(raw)
    ]
    return wrists, smoothed


def classify(frame, early, finish, side):
    other = "left" if side == "right" else "right"
    wrist, shoulder, opposite, hip = [frame.world[name] for name in
                                      (f"{side}_wrist", f"{side}_shoulder", f"{other}_shoulder", f"{side}_hip")]
    lateral = shoulder - opposite
    lateral_position = float(np.dot(wrist - shoulder, lateral)) / max(norm(lateral), 1e-9)
    if wrist[1] < shoulder[1] - 0.10:
        toss = early.world.get(f"{other}_wrist")
        toss_shoulder = early.world.get(f"{other}_shoulder")
        return "serve" if toss is not None and toss_shoulder is not None and toss[1] < toss_shoulder[1] else "overhead"
    if finish.offset - early.offset < 400 and wrist[1] < hip[1] and abs(lateral_position) < 0.2:
        return "volley"
    return "forehand" if lateral_position >= -0.08 else "backhand"


def forward_wrist_extension(world, side):
    shoulders = world["right_shoulder"] - world["left_shoulder"]
    front = np.cross(np.array([0, -1, 0]), shoulders)
    wrist_from_shoulder = world[f"{side}_wrist"] - world[f"{side}_shoulder"]
    return float(np.dot(wrist_from_shoulder, front)) / max(norm(front), 1e-9)


def stroke_candidates(frames, wrists, speeds, angles, side, width, height):
    required = [f"{s}_shoulder" for s in SIDES] + [f"{side}_wrist", f"{side}_hip"]
    peaks = [
        i for i in range(1, len(frames) - 1)
        if speeds[i] is not None and speeds[i] >= 0.35 and
        speeds[i] > (speeds[i - 1] or 0) and speeds[i] >= (speeds[i + 1] or 0)
    ]
    if peaks:
        # Ignore weak motions relative to the clip's strongest arm movements without using a single outlier.
        cutoff = max(0.35, 0.4 * float(np.percentile([speeds[i] for i in peaks], 90)))
        peaks = [i for i in peaks if speeds[i] >= cutoff]
    selected = []
    for i in sorted(peaks, key=lambda index: -speeds[index]):
        contact = frames[i]
        if any(abs(contact.offset - frames[k].offset) < 800 for k, _, _ in selected):
            continue
        if not all(name in contact.world for name in required):
            continue
        if not all(
            name in angles[i] for name in ("shoulderRotationDeg", "hipTurnDeg", "kneeBendDeg")
        ):
            continue
        left = i
        while left > 0 and contact.offset - frames[left - 1].offset <= 600:
            j = left - 1
            if speeds[j] is None:
                break
            left = j
            if speeds[j] <= speeds[i] * 0.35 and contact.offset - frames[j].offset >= 100:
                break
        right = i
        while right + 1 < len(frames) and frames[right + 1].offset - contact.offset <= 550:
            j = right + 1
            if speeds[j] is None:
                break
            right = j
            if speeds[j] <= speeds[i] * 0.35 and frames[j].offset - contact.offset >= 100:
                break
        if not frames[left].offset < contact.offset < frames[right].offset or (
            norm(wrists[i] - wrists[left]) / math.hypot(width, height) < 0.025
        ):
            continue
        selected.append((i, left, right))
        if len(selected) == 48:
            break
    strokes, checks, events = [], [], []
    for i, left, right in sorted(selected):
        if strokes and frames[left].offset <= strokes[-1]["phases"][-1]["atMs"]:
            continue
        contact = frames[i]
        for phase, j in zip(PHASES, (left, i, right)):
            events.append({"phase": phase, "frameIndex": j, "timestampMs": frames[j].timestamp,
                           "confidence": round(frames[j].scores[f"{side}_wrist"], 4)})
        strokes.append({
            "type": classify(contact, frames[left], frames[right], side),
            "phases": [{"name": phase, "atMs": frames[j].offset} for phase, j in zip(PHASES, (left, i, right))],
            "angles": {name: angles[i][name] for name in ("shoulderRotationDeg", "hipTurnDeg", "kneeBendDeg")},
            "swingPath": [{"atMs": frames[j].offset, "x": round(wrists[j][0] / width, 5),
                           "y": round(wrists[j][1] / height, 5)} for j in range(left, right + 1)
                          if j == left or frames[j].offset > frames[j - 1].offset],
        })
        checks.append({
            "early_turn": (contact.offset - frames[left].offset) / 250,
            "contact_in_front": (forward_wrist_extension(contact.world, side) + 0.05) / 0.2,
            "finish_swing": (frames[right].offset - contact.offset) / 300,
        })
    return strokes, checks, events


def biomechanics(angles, events):
    unavailable = {"measurementStatus": "unavailable", "value": None}
    result = dict.fromkeys(("hipRotationDeg", "shoulderRotationDeg", "kneeBendDeg", "elbowExtensionDeg",
                            "contactPointHeightM", "tossOffsetM", "kineticChainTiming", "racketHeadSpeedMps"),
                           unavailable)
    if events:
        stance, contact = (event["frameIndex"] for event in events[:2])
        for metric, angle_name in (("hipRotationDeg", "hipTurnDeg"), ("shoulderRotationDeg", "shoulderRotationDeg"),
                                   ("kneeBendDeg", "kneeBendDeg"), ("elbowExtensionDeg", "dominantElbowDeg")):
            value = angles[contact].get(angle_name)
            if metric in ("hipRotationDeg", "shoulderRotationDeg"):
                base = angles[stance].get(angle_name)
                value = round((value - base + 180) % 360 - 180, 2) if value is not None and base is not None else None
            if value is not None:
                result[metric] = {"measurementStatus": "measured", "value": value, "frameIndex": contact}
    return result


def analyze(path, model, max_fps, injuries, clip_duration, deadline=None):
    frames, duration, source_fps, width, height = detect_frames(path, model, max_fps, clip_duration, deadline)
    fps = min(120.0, len(frames) * 1000 / duration)
    detected = [frame.confidence for frame in frames if frame.points]
    if not detected:
        raise AnalysisError("no_pose_detected")
    tracks = {side: wrist_motion(frames, side, math.hypot(width, height)) for side in SIDES}
    side = max(SIDES, key=lambda s: sum((v or 0) ** 2 for v in tracks[s][1]))
    wrists, speeds = tracks[side]
    angles = [measure_angles(frame, side) for frame in frames]
    strokes, checks, events = stroke_candidates(frames, wrists, speeds, angles, side, width, height)
    if not strokes:
        raise AnalysisError("no_stroke_detected")
    # The existing provider contract requires at least one code. Choose the weakest measured cue.
    feedback = ["injury_referral"] if injuries else [
        min(checks[0], key=lambda code: float(np.median([check[code] for check in checks])))
    ]
    hud_frames, pose_frames, arc = [], [], []
    for index, (frame, wrist, values) in enumerate(zip(frames, wrists, angles)):
        landmarks = [{"name": name, "x": round(p[0] / width, 5), "y": round(p[1] / height, 5),
                      "confidence": round(frame.scores[name], 4)} for name, p in frame.points.items()]
        pose_frames.append({"frameIndex": index, "timestampMs": frame.timestamp, "landmarks": landmarks})
        if hud_frames and hud_frames[-1]["offsetMs"] == frame.offset:
            continue
        if wrist is not None:
            arc.append({"offsetMs": frame.offset, "x": round(wrist[0] / width, 5), "y": round(wrist[1] / height, 5)})
        hud_frames.append({
            "offsetMs": frame.offset, "points": [{"landmark": p["name"], "x": p["x"], "y": p["y"]} for p in landmarks],
            "angles": [{"joint": name, "degrees": value} for name, value in values.items()],
            "racketHeadSpeedMps": None,
        })
    hud = {
        "status": "analyzed", "durationMs": duration, "fps": fps, "width": width, "height": height,
        "analyzedFrames": len(frames), "detectedPoseFrames": len(detected),
        "meanPoseConfidence": round(float(np.mean(detected)), 4), "strokes": strokes, "swingArc": arc,
        "skeletonConnections": SKELETON, "feedback": feedback,
        "safety": {"statedInjuryCount": injuries, "professionalReferral": injuries > 0},
        "frames": hud_frames,
        "markers": [{"offsetMs": phase["atMs"], "phase": phase["name"]} for stroke in strokes for phase in stroke["phases"]],
        "schemaVersion": "cv_v1",
        "videoMetadata": {"durationMs": duration, "fps": fps, "width": width, "height": height,
                          "frameCount": len(frames), "supportsByteRanges": True},
        "poseFrames": pose_frames, "strokePhases": events, "biomechanics": biomechanics(angles, events),
    }
    return {"jarvisHud": hud}, source_fps, frames


def supervise(args):
    def interrupted(_signal, _frame):
        raise AnalysisError("provider_aborted")

    with ExitStack() as cleanup:
        for sig in (signal.SIGTERM, signal.SIGINT):
            cleanup.callback(signal.signal, sig, signal.signal(sig, interrupted))
        command = [sys.executable, str(Path(__file__).resolve()), "--video", args.video,
                   "--stated-injuries-count", str(args.stated_injuries_count), "--timeout-ms", str(args.timeout_ms)]
        for flag in ("max_fps", "clip_duration_ms"):
            value = getattr(args, flag)
            if value is not None:
                command.extend(("--" + flag.replace("_", "-"), str(value)))
        staged_video = staged_images = None
        if args.render_hud:
            args.render_hud.parent.mkdir(parents=True, exist_ok=True)
            directory = Path(cleanup.enter_context(TemporaryDirectory(dir=args.render_hud.parent)))
            staged_video = directory / args.render_hud.name
            command.extend(("--render-hud", str(staged_video)))
        if args.render_screenshots:
            args.render_screenshots.mkdir(parents=True, exist_ok=True)
            staged_images = Path(cleanup.enter_context(TemporaryDirectory(dir=args.render_screenshots)))
            command.extend(("--render-screenshots", str(staged_images)))
        result = subprocess.run(command, env={**os.environ, "COURTSIDE_CV_SUPERVISED": "1",
                                                "PYTHONDONTWRITEBYTECODE": "1"},
                                stdout=subprocess.PIPE, timeout=args.timeout_ms / 1000, check=True)
        payload = json.loads(result.stdout)
        if "jarvisHud" in payload:
            if staged_video:
                os.replace(staged_video, args.render_hud)
            if staged_images:
                for image in staged_images.glob("*.png"):
                    os.replace(image, args.render_screenshots / image.name)
        sys.stdout.buffer.write(result.stdout)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--video", required=True)
    parser.add_argument("--max-fps", type=float, help="Reject sources above this FPS instead of dropping frames")
    parser.add_argument("--stated-injuries-count", type=int, default=0)
    parser.add_argument("--clip-duration-ms", type=int)
    parser.add_argument("--render-hud", type=Path)
    parser.add_argument("--render-screenshots", type=Path)
    parser.add_argument("--timeout-ms", type=int, default=MAX_TIMEOUT_MS)
    args = parser.parse_args()
    if args.max_fps is not None and not MIN_ANALYSIS_FPS <= args.max_fps <= 120:
        parser.error("--max-fps must be between 5 and 120 for stroke analysis")
    if not 1 <= args.timeout_ms <= MAX_TIMEOUT_MS or not 0 <= args.stated_injuries_count <= 10 or (
        args.clip_duration_ms is not None and args.clip_duration_ms < 1
    ):
        parser.error("invalid analysis limits")
    path = Path(args.video).absolute()
    if args.render_hud and args.render_hud.resolve() == path.resolve():
        parser.error("render output must not overwrite source clip")
    try:
        if os.environ.get("COURTSIDE_CV_SUPERVISED") != "1":
            supervise(args)
            return
        deadline = time.monotonic() + args.timeout_ms / 1000
        if "://" in args.video or args.video.lstrip().startswith("#EXTM3U"):
            raise AnalysisError("invalid_video")
        limit_resources()
        formats = verify_video(path)
        model = model_file()
        os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = f"protocol_whitelist;file|format_whitelist;{formats}"
        os.environ["OPENBLAS_NUM_THREADS"] = "1"
        os.environ["OMP_NUM_THREADS"] = "1"
        global cv2, mp, np
        import cv2
        import mediapipe as mp
        import numpy as np

        cv2.setNumThreads(1)
        output_dirs = set()
        if args.render_hud or args.render_screenshots:
            sys.dont_write_bytecode = True
            from render_hud import render
            if args.render_hud:
                output_dirs.add(args.render_hud.parent.resolve())
            if args.render_screenshots:
                args.render_screenshots.mkdir(parents=True, exist_ok=True)
                output_dirs.add(args.render_screenshots.resolve())
        from mediapipe.tasks.python.core import mediapipe_c_bindings
        mediapipe_c_bindings.load_raw_library()
        restrict_files((path, model, "/dev/urandom"), output_dirs)
        payload, source_fps, frames = analyze(path, model, args.max_fps, args.stated_injuries_count,
                                             args.clip_duration_ms, deadline)
        if args.render_hud or args.render_screenshots:
            render(path, source_fps, payload["jarvisHud"], frames, args.render_hud, args.render_screenshots,
                   open_video, lambda capture, fps, duration: video_frames(capture, fps, duration, deadline))
        print(json.dumps(payload, allow_nan=False, separators=(",", ":")))
    except AnalysisError as error:
        print(json.dumps({"error": str(error)}))
    except subprocess.TimeoutExpired:
        print(json.dumps({"error": "provider_timeout"}))
    except Exception as error:
        print(f"Pose analyzer failed ({type(error).__name__})", file=sys.stderr)
        print(json.dumps({"error": "analyzer_unavailable"}))


if __name__ == "__main__":
    main()
