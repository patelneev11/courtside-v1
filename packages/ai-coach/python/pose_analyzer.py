import argparse
from dataclasses import dataclass
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import tempfile
import urllib.request


MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/pose_landmarker/"
    "pose_landmarker_lite/float16/1/pose_landmarker_lite.task"
)
MODEL_SHA256 = "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a"
MAX_DURATION_MS = 60_000
MAX_FILE_BYTES = 50 * 1024 * 1024
MAX_FRAMES = 3600
MIN_ANALYSIS_FPS = 5
MIN_CONFIDENCE = 0.5
PHASES = ("unit_turn", "contact", "follow_through")
SIDES = ("left", "right")
SKELETON = [
    ("left_shoulder", "right_shoulder"), ("left_hip", "right_hip"),
    ("left_shoulder", "left_hip"), ("right_shoulder", "right_hip"),
    ("left_shoulder", "left_elbow"), ("right_shoulder", "right_elbow"),
    ("left_elbow", "left_wrist"), ("right_elbow", "right_wrist"),
    ("left_hip", "left_knee"), ("right_hip", "right_knee"),
    ("left_knee", "left_ankle"), ("right_knee", "right_ankle"),
    ("left_ankle", "left_foot_index"), ("right_ankle", "right_foot_index"),
]


class AnalysisError(Exception):
    pass


@dataclass
class PoseFrame:
    offset: int
    points: dict
    world: dict
    confidence: float = 0


def model_file():
    override = os.environ.get("COURTSIDE_POSE_MODEL_PATH")
    if override:
        return str(Path(override).resolve(strict=True))
    cache = Path.home() / ".cache" / "courtside-ai-coach"
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    model = cache / "pose_landmarker_lite.task"
    if model.is_file() and model.stat().st_size <= 8_000_000:
        if hashlib.sha256(model.read_bytes()).hexdigest() == MODEL_SHA256:
            return str(model)
    with urllib.request.urlopen(MODEL_URL, timeout=15) as response:
        data = response.read(8_000_001)
    if hashlib.sha256(data).hexdigest() != MODEL_SHA256:
        raise AnalysisError("analyzer_unavailable")
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temp:
        path = Path(temp.name)
    try:
        path.write_bytes(data)
        path.replace(model)
    finally:
        path.unlink(missing_ok=True)
    return str(model)


def open_video(path):
    if not path.is_file():
        raise AnalysisError("no_video_uploaded")
    if path.stat().st_size > MAX_FILE_BYTES:
        raise AnalysisError("video_limit_exceeded")
    capture = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
    if not capture.isOpened():
        capture.release()
        raise AnalysisError("invalid_video")
    return capture


def video_frames(capture, fps, duration):
    start_pts = None
    previous = -1
    for index in range(math.ceil(MAX_DURATION_MS * fps / 1000) + 2):
        ok, image = capture.read()
        if not ok:
            return
        pts = capture.get(cv2.CAP_PROP_POS_MSEC)
        if start_pts is None:
            start_pts = pts
        elapsed = round(pts - start_pts) if math.isfinite(pts) and math.isfinite(start_pts) else -1
        if elapsed <= previous:
            elapsed = max(previous + 1, round(index * 1000 / fps))
        if elapsed >= duration:
            return
        previous = elapsed
        yield elapsed, image


def detect_frames(path, max_fps, clip_duration):
    capture = open_video(path)
    try:
        fps = capture.get(cv2.CAP_PROP_FPS)
        count = capture.get(cv2.CAP_PROP_FRAME_COUNT)
        width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH))
        height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if not (0 < fps <= 120 and math.isfinite(count) and count > 0 and width > 0 and height > 0):
            raise AnalysisError("invalid_video")
        if fps < MIN_ANALYSIS_FPS:
            raise AnalysisError("insufficient_frame_rate")
        nominal_duration = math.ceil(count * 1000 / fps)
        if nominal_duration > MAX_DURATION_MS or width * height > 3840 * 2160:
            raise AnalysisError("video_limit_exceeded")
        duration = min(nominal_duration, clip_duration) if clip_duration else nominal_duration
        sample_fps = min(max_fps, fps)
        frames = []
        last_decoded = None
        next_sample = 0.0
        vision = mp.tasks.vision
        options = vision.PoseLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_path=model_file()),
            running_mode=vision.RunningMode.VIDEO,
            num_poses=1,
        )
        with vision.PoseLandmarker.create_from_options(options) as detector:
            for offset, image in video_frames(capture, fps, duration):
                last_decoded = offset
                if offset + 0.5 < next_sample:
                    continue
                next_sample += (math.floor(max(0, offset + 0.5 - next_sample) * sample_fps / 1000) + 1) * 1000 / sample_fps
                ratio = min(1, 960 / max(image.shape[:2]))
                if ratio < 1:
                    image = cv2.resize(image, None, fx=ratio, fy=ratio, interpolation=cv2.INTER_AREA)
                rgb = cv2.cvtColor(image, cv2.COLOR_BGR2RGB)
                result = detector.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), offset)
                points, world, scores = {}, {}, []
                if result.pose_landmarks:
                    for index, (xy, xyz) in enumerate(zip(result.pose_landmarks[0], result.pose_world_landmarks[0])):
                        score = min(xy.visibility or 0, xy.presence or 0)
                        if score < MIN_CONFIDENCE or not math.isfinite(score):
                            continue
                        name = vision.PoseLandmark(index).name.lower()
                        point = np.array([xy.x * width, xy.y * height])
                        position = np.array([xyz.x, xyz.y, xyz.z])
                        if np.isfinite(point).all() and np.isfinite(position).all() and in_frame(point, width, height):
                            points[name] = point
                            world[name] = position
                            scores.append(score)
                frames.append(PoseFrame(offset, points, world, float(np.mean(scores)) if scores else 0))
                if len(frames) > MAX_FRAMES:
                    raise AnalysisError("video_limit_exceeded")
        if last_decoded is None:
            raise AnalysisError("invalid_video")
        duration = min(duration, last_decoded + max(1, math.ceil(1000 / fps)))
        return frames, duration, fps, sample_fps, width, height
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
                angles[name] = math.degrees(math.atan2(abs(z), abs(x)))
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


def body_scale(frames):
    heights = []
    for frame in frames:
        for side in SIDES:
            chain = point_pair(frame.points, ["nose", *[f"{side}_{joint}" for joint in
                                                       ("shoulder", "hip", "knee", "ankle", "heel")]])
            if chain is not None:
                height = sum(norm(a - b) for a, b in zip(chain, chain[1:]))
                if height > 20:
                    heights.append(height)
    return 1.75 / float(np.median(heights)) if heights else None


def speed_track(frames, side, scale):
    heads = []
    for frame in frames:
        arm = point_pair(frame.points, [f"{side}_elbow", f"{side}_wrist"])
        heads.append(arm[1] + 1.45 * (arm[1] - arm[0]) if arm is not None else None)
    raw = [None] * len(frames)
    if scale is not None:
        for i in range(1, len(frames) - 1):
            if any(p is None for p in heads[i - 1:i + 2]):
                continue
            elapsed = (frames[i + 1].offset - frames[i - 1].offset) / 1000
            raw[i] = norm(heads[i + 1] - heads[i - 1]) * scale / elapsed
    smoothed = [
        float(np.median([v for v in raw[max(0, i - 1):i + 2] if v is not None]))
        if speed is not None else None for i, speed in enumerate(raw)
    ]
    return heads, smoothed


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


def stroke_candidates(frames, heads, speeds, angles, side, scale, width, height):
    required = [f"{s}_shoulder" for s in SIDES] + [f"{side}_wrist", f"{side}_hip"]
    peaks = [
        i for i in range(1, len(frames) - 1)
        if speeds[i] is not None and speeds[i] >= 1.8 and
        speeds[i] > (speeds[i - 1] or 0) and speeds[i] >= (speeds[i + 1] or 0)
    ]
    if peaks:
        # Ignore weak motions relative to the clip's strongest arm movements without using a single outlier.
        cutoff = max(1.8, 0.4 * float(np.percentile([speeds[i] for i in peaks], 90)))
        peaks = [i for i in peaks if speeds[i] >= cutoff]
    selected = []
    for i in sorted(peaks, key=lambda index: -speeds[index]):
        contact = frames[i]
        if any(abs(contact.offset - frames[k].offset) < 800 for k, _, _ in selected):
            continue
        if not all(name in contact.world for name in required):
            continue
        feet = [contact.points[f"{s}_{part}"][1] for s in SIDES for part in ("heel", "foot_index")
                if f"{s}_{part}" in contact.points]
        if not feet or not in_frame(heads[i], width, height) or not all(
            name in angles[i] for name in ("shoulderRotationDeg", "hipTurnDeg", "kneeBendDeg")
        ):
            continue
        left = i
        while left > 0 and contact.offset - frames[left - 1].offset <= 600:
            j = left - 1
            if speeds[j] is None or not in_frame(heads[j], width, height):
                break
            left = j
            if speeds[j] <= speeds[i] * 0.35 and contact.offset - frames[j].offset >= 100:
                break
        right = i
        while right + 1 < len(frames) and frames[right + 1].offset - contact.offset <= 550:
            j = right + 1
            if speeds[j] is None or not in_frame(heads[j], width, height):
                break
            right = j
            if speeds[j] <= speeds[i] * 0.35 and frames[j].offset - contact.offset >= 100:
                break
        if left == i or right == i or norm(heads[i] - heads[left]) * scale < 0.10:
            continue
        selected.append((i, left, right))
        if len(selected) == 48:
            break
    strokes, checks = [], []
    for i, left, right in sorted(selected):
        if strokes and frames[left].offset <= strokes[-1]["phases"][-1]["atMs"]:
            continue
        contact = frames[i]
        feet = [contact.points[f"{s}_{part}"][1] for s in SIDES for part in ("heel", "foot_index")
                if f"{s}_{part}" in contact.points]
        contact_height = max(0, (max(feet) - heads[i][1]) * scale * 100)
        strokes.append({
            "type": classify(contact, frames[left], frames[right], side),
            "phases": [{"name": phase, "atMs": frames[j].offset} for phase, j in zip(PHASES, (left, i, right))],
            "angles": {name: angles[i][name] for name in ("shoulderRotationDeg", "hipTurnDeg", "kneeBendDeg")},
            "contactPointHeightCm": round(contact_height, 2),
            "racketHeadSpeedKph": round(speeds[i] * 3.6, 2),
            "swingPath": [{"atMs": frames[j].offset, "x": round(heads[j][0] / width, 5),
                           "y": round(heads[j][1] / height, 5)} for j in range(left, right + 1)],
        })
        checks.append({
            "early_turn": (contact.offset - frames[left].offset) / 250,
            "contact_in_front": (forward_wrist_extension(contact.world, side) + 0.05) / 0.2,
            "finish_swing": (frames[right].offset - contact.offset) / 300,
        })
    return strokes, checks


def analyze(path, max_fps, injuries, clip_duration):
    frames, duration, source_fps, fps, width, height = detect_frames(path, max_fps, clip_duration)
    detected = [frame.confidence for frame in frames if frame.points]
    if not detected:
        raise AnalysisError("no_pose_detected")
    scale = body_scale(frames)
    if scale is None:
        raise AnalysisError("no_stroke_detected")
    tracks = {side: speed_track(frames, side, scale) for side in SIDES}
    side = max(SIDES, key=lambda s: sum((v or 0) ** 2 for v in tracks[s][1]))
    heads, speeds = tracks[side]
    angles = [measure_angles(frame, side) for frame in frames]
    strokes, checks = stroke_candidates(frames, heads, speeds, angles, side, scale, width, height)
    if not strokes:
        raise AnalysisError("no_stroke_detected")
    # The existing provider contract requires at least one code. Choose the weakest measured cue.
    feedback = ["injury_referral"] if injuries else [
        min(checks[0], key=lambda code: float(np.median([check[code] for check in checks])))
    ]
    hud_frames, arc = [], []
    for frame, head, speed, values in zip(frames, heads, speeds, angles):
        points = [{"landmark": name, "x": round(p[0] / width, 5), "y": round(p[1] / height, 5)}
                  for name, p in frame.points.items()]
        if head is not None and in_frame(head, width, height):
            arc.append({"offsetMs": frame.offset, "x": round(head[0] / width, 5), "y": round(head[1] / height, 5)})
            points.append({"landmark": "racket_head", "x": arc[-1]["x"], "y": arc[-1]["y"]})
        hud_frames.append({
            "offsetMs": frame.offset, "points": points,
            "angles": [{"joint": name, "degrees": value} for name, value in values.items()],
            "racketHeadSpeedMps": round(speed, 2) if speed is not None else None,
        })
    hud = {
        "status": "analyzed", "durationMs": duration, "fps": fps, "width": width, "height": height,
        "analyzedFrames": len(frames), "detectedPoseFrames": len(detected),
        "meanPoseConfidence": round(float(np.mean(detected)), 4), "strokes": strokes, "swingArc": arc,
        "skeletonConnections": SKELETON, "feedback": feedback,
        "safety": {"statedInjuryCount": injuries, "professionalReferral": injuries > 0},
        "frames": hud_frames,
        "markers": [{"offsetMs": phase["atMs"], "phase": phase["name"]} for stroke in strokes for phase in stroke["phases"]],
    }
    return {"providerResult": {"strokes": strokes, "feedback": feedback}, "jarvisHud": hud}, source_fps, frames


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--video", type=Path, required=True)
    parser.add_argument("--max-fps", type=float, default=15)
    parser.add_argument("--stated-injuries-count", type=int, default=0)
    parser.add_argument("--clip-duration-ms", type=int)
    parser.add_argument("--render-hud", type=Path)
    parser.add_argument("--render-screenshots", type=Path)
    args = parser.parse_args()
    if not MIN_ANALYSIS_FPS <= args.max_fps <= 60:
        parser.error("--max-fps must be between 5 and 60 for stroke analysis")
    if not 0 <= args.stated_injuries_count <= 10 or (
        args.clip_duration_ms is not None and args.clip_duration_ms < 1
    ):
        parser.error("invalid analysis limits")
    path = args.video.resolve()
    if args.render_hud and args.render_hud.resolve() == path:
        parser.error("render output must not overwrite source clip")
    try:
        global cv2, mp, np
        import cv2
        import mediapipe as mp
        import numpy as np

        os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = (
            "protocol_whitelist;file|format_whitelist;mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg"
        )
        cv2.setNumThreads(1)
        payload, source_fps, frames = analyze(path, args.max_fps, args.stated_injuries_count, args.clip_duration_ms)
        if args.render_hud or args.render_screenshots:
            sys.dont_write_bytecode = True
            from render_hud import render
            render(path, source_fps, payload["jarvisHud"], frames, args.render_hud, args.render_screenshots,
                   open_video, video_frames)
        print(json.dumps(payload, allow_nan=False, separators=(",", ":")))
    except AnalysisError as error:
        print(json.dumps({"error": str(error)}))
    except Exception as error:
        print(f"Pose analyzer failed ({type(error).__name__})", file=sys.stderr)
        print(json.dumps({"error": "analyzer_unavailable"}))


if __name__ == "__main__":
    main()
