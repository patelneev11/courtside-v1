import subprocess
import hashlib
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

import pose_analyzer


class ContactCueTest(unittest.TestCase):
    def test_extension_sign_follows_anatomical_front_for_either_hand(self):
        pose_analyzer.np = np
        for direction in (-1, 1):
            world = {
                "left_shoulder": np.array([-direction * 0.2, 0, 0]),
                "right_shoulder": np.array([direction * 0.2, 0, 0]),
            }
            for side in ("left", "right"):
                shoulder = world[f"{side}_shoulder"]
                for extension in (-0.3, 0, 0.3):
                    with self.subTest(direction=direction, side=side, extension=extension):
                        world[f"{side}_wrist"] = shoulder + np.array([0, 0, direction * extension])
                        self.assertAlmostEqual(pose_analyzer.forward_wrist_extension(world, side), extension)


class SamplingRateTest(unittest.TestCase):
    def test_cli_rejects_one_fps_before_decoding(self):
        result = subprocess.run(
            [sys.executable, str(Path(pose_analyzer.__file__)), "--video", "unused.mp4", "--max-fps", "1"],
            capture_output=True, text=True, check=False,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn("--max-fps must be between 5 and 120", result.stderr)


class AdrContractTest(unittest.TestCase):
    def test_rounded_verified_duration_does_not_exceed_maximum_fps(self):
        pose_analyzer.np = np
        frames = [pose_analyzer.PoseFrame(i * 1000 / 120, {"nose": [0, 0]}, {}, {"nose": 1}, 1)
                  for i in range(119)]
        with patch.object(pose_analyzer, "detect_frames", return_value=(frames, 991, 120, 100, 100)), \
                patch.object(pose_analyzer, "stroke_candidates", return_value=([{"phases": []}], [{"finish_swing": 1}], [])):
            payload, _, _ = pose_analyzer.analyze(None, None, None, 0, 991)
        hud = payload["jarvisHud"]
        self.assertEqual(hud["videoMetadata"]["fps"], 120)
        self.assertEqual(hud["durationMs"], 991)
        self.assertEqual(len(hud["poseFrames"]), 119)

    def test_rotation_crosses_camera_axis_and_wraps(self):
        pose_analyzer.np = np
        for start, end, expected in ((-30, 30, 60), (30, -30, -60), (170, -170, 20)):
            with self.subTest(start=start, end=end):
                angles = []
                for yaw in (start, end):
                    x, z = np.cos(np.deg2rad(yaw)), np.sin(np.deg2rad(yaw))
                    world = {
                        "left_hip": np.array([0, 0, 0]), "right_hip": np.array([x, 0, z]),
                        "left_shoulder": np.array([0, -1, 0]), "right_shoulder": np.array([x, -1, z]),
                    }
                    frame = pose_analyzer.PoseFrame(0, {}, world, {})
                    angles.append(pose_analyzer.measure_angles(frame, "right"))
                    self.assertGreaterEqual(angles[-1]["hipTurnDeg"], 0)
                measurements = pose_analyzer.biomechanics(angles, [{"frameIndex": 0}, {"frameIndex": 1}])
                self.assertEqual(measurements["hipRotationDeg"]["value"], expected)
                self.assertEqual(measurements["shoulderRotationDeg"]["value"], expected)

    def test_uses_fractional_presentation_times_and_rejects_frame_overflow(self):
        class Capture:
            def __init__(self, timestamps):
                self.timestamps = iter(timestamps)

            def read(self):
                self.timestamp = next(self.timestamps, None)
                return self.timestamp is not None, np.zeros((1, 1, 3), dtype=np.uint8)

            def get(self, _):
                return self.timestamp

        with patch.object(pose_analyzer, "cv2", SimpleNamespace(CAP_PROP_POS_MSEC=0), create=True):
            self.assertEqual(
                [t for t, _ in pose_analyzer.video_frames(Capture([100, 134.25, 280.5]), 30, 300)],
                [0, 34.25, 180.5],
            )
            self.assertEqual(list(pose_analyzer.video_frames(Capture([]), 30, 300)), [])
            with self.assertRaisesRegex(pose_analyzer.AnalysisError, "video_limit_exceeded"):
                list(pose_analyzer.video_frames(Capture(range(3601)), 30, 60_000))

    def test_rejects_bad_dimensions_on_a_later_decoded_frame(self):
        for shape, reason in (((0, 1, 3), "invalid_video"), ((1, 3841, 3), "video_limit_exceeded"),
                              ((2161, 3840, 3), "video_limit_exceeded")):
            with self.subTest(shape=shape):
                images = iter([SimpleNamespace(shape=(240, 320, 3)), SimpleNamespace(shape=shape)])
                capture = SimpleNamespace(read=lambda: (True, next(images)), get=lambda _: 0)
                with patch.object(pose_analyzer, "cv2", SimpleNamespace(CAP_PROP_POS_MSEC=0), create=True):
                    frames = pose_analyzer.video_frames(capture, 30, 500)
                    self.assertEqual(next(frames)[0], 0)
                    with self.assertRaisesRegex(pose_analyzer.AnalysisError, reason):
                        next(frames)

    def test_cli_supervisor_cleans_partial_exports_after_timeout(self):
        with TemporaryDirectory() as home:
            directory = Path(home)
            worker = directory / "worker.py"
            worker.write_text(
                "import sys,time\nfrom pathlib import Path\n"
                "Path(sys.argv[sys.argv.index('--render-hud')+1]).write_bytes(b'partial')\n"
                "Path(sys.argv[sys.argv.index('--render-screenshots')+1], 'contact.png').write_bytes(b'partial')\n"
                "time.sleep(30)\n", encoding="utf-8")
            final = directory / "final.mp4"
            final.write_bytes(b"existing")
            images = directory / "images"
            args = SimpleNamespace(video="unused", render_hud=final, render_screenshots=images,
                                   stated_injuries_count=0, max_fps=None, clip_duration_ms=None, timeout_ms=500)
            with patch.object(pose_analyzer, "__file__", str(worker)):
                with self.assertRaises(subprocess.TimeoutExpired):
                    pose_analyzer.supervise(args)
            self.assertEqual(final.read_bytes(), b"existing")
            self.assertEqual(set(directory.iterdir()), {worker, final, images})
            self.assertEqual(list(images.iterdir()), [])

    def test_missing_model_fails_closed_without_creating_cache(self):
        with TemporaryDirectory() as home, patch.dict("os.environ", {}, clear=True):
            with patch.object(Path, "home", return_value=Path(home)):
                with self.assertRaisesRegex(pose_analyzer.AnalysisError, "analyzer_unavailable"):
                    pose_analyzer.model_file()
                self.assertEqual(list(Path(home).iterdir()), [])
            model = Path(home) / "local.task"
            model.write_bytes(b"pre-provisioned")
            with patch.dict("os.environ", {"COURTSIDE_POSE_MODEL_PATH": str(model)}):
                with self.assertRaisesRegex(pose_analyzer.AnalysisError, "analyzer_unavailable"):
                    pose_analyzer.model_file()
                with patch.object(pose_analyzer, "MODEL_SHA256", hashlib.sha256(model.read_bytes()).hexdigest()):
                    self.assertEqual(pose_analyzer.model_file(), str(model))

    def test_cli_supervisor_creates_missing_export_parents(self):
        with TemporaryDirectory() as home:
            output = Path(home) / "exports" / "overlay.mp4"
            screenshots = output.parent / "frames" / "keyframes"
            args = SimpleNamespace(video="unused", render_hud=output, render_screenshots=screenshots,
                                   stated_injuries_count=0, max_fps=None, clip_duration_ms=None, timeout_ms=500)

            def worker(command, **_):
                video = Path(command[command.index("--render-hud") + 1])
                images = Path(command[command.index("--render-screenshots") + 1])
                video.write_bytes(b"overlay")
                (images / "contact.png").write_bytes(b"screenshot")
                return SimpleNamespace(stdout=b'{"jarvisHud": {}}')

            with patch.object(pose_analyzer.subprocess, "run", side_effect=worker), patch.object(pose_analyzer.sys, "stdout"):
                pose_analyzer.supervise(args)

            self.assertEqual(output.read_bytes(), b"overlay")
            self.assertEqual((screenshots / "contact.png").read_bytes(), b"screenshot")
            self.assertEqual(set(output.parent.iterdir()), {output, screenshots.parent})
            self.assertEqual(list(screenshots.iterdir()), [screenshots / "contact.png"])

    def test_cli_rejects_remote_url_and_local_playlist_before_native_decode(self):
        with TemporaryDirectory() as home:
            playlist = Path(home) / "video.mp4"
            playlist.write_text("#EXTM3U\nhttps://example.invalid/segment", encoding="utf-8")
            for source in (str(playlist), "https://example.invalid/video.mp4"):
                result = subprocess.run(
                    [sys.executable, pose_analyzer.__file__, "--video", source],
                    capture_output=True, text=True, check=True,
                )
                self.assertEqual(json.loads(result.stdout), {"error": "invalid_video"})

    def test_quicktime_atoms_select_the_mov_demuxer(self):
        with TemporaryDirectory() as home:
            clip = Path(home) / "clip.mov"
            for atom in (b"ftyp", b"moov", b"wide", b"free", b"mdat"):
                with self.subTest(atom=atom):
                    clip.write_bytes(b"\x00\x00\x00\x0c" + atom + b"data")
                    self.assertIn("mov", pose_analyzer.verify_video(clip).split(","))

    def test_decoder_sandbox_blocks_sockets_and_unapproved_reads(self):
        result = subprocess.run(
            [sys.executable, "-c", """
import socket
from decoder_sandbox import limit_resources, restrict_files
limit_resources()
restrict_files(("/dev/urandom",))
for operation in (socket.socket, lambda: open("/etc/passwd")):
    try:
        operation()
    except PermissionError:
        continue
    raise AssertionError("sandbox allowed prohibited access")
with open("/dev/urandom", "rb") as permitted:
    assert permitted.read(1)
"""],
            cwd=Path(pose_analyzer.__file__).parent, capture_output=True, text=True, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_physical_metrics_are_unavailable_even_with_measured_joint_angles(self):
        result = pose_analyzer.biomechanics(
            [{"hipTurnDeg": 10}, {"hipTurnDeg": 40, "kneeBendDeg": 20}],
            [{"frameIndex": 0}, {"frameIndex": 1}],
        )
        self.assertEqual(result["hipRotationDeg"], {"measurementStatus": "measured", "value": 30, "frameIndex": 1})
        for key in ("contactPointHeightM", "tossOffsetM", "kineticChainTiming", "racketHeadSpeedMps"):
            self.assertEqual(result[key], {"measurementStatus": "unavailable", "value": None})


if __name__ == "__main__":
    unittest.main()
