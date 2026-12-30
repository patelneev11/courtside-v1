import shutil
import subprocess
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import Mock, patch

import cv2
import numpy as np

from render_hud import render, render_frames


class RenderTimingTest(unittest.TestCase):
    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg CLI is required for metadata verification")
    def test_pixel_only_exports_do_not_copy_source_location_metadata(self):
        with TemporaryDirectory() as temp:
            directory = Path(temp)
            source = directory / "source.mp4"
            output = directory / "overlay.mp4"
            subprocess.run([
                "ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=size=320x240:rate=10",
                "-frames:v", "1", "-c:v", "mpeg4", "-metadata", "location=+12.3456-065.4321/", str(source),
            ], check=True, capture_output=True)

            def tags(path):
                result = subprocess.check_output([
                    "ffprobe", "-v", "error", "-show_entries", "format_tags:stream_tags", "-of", "json", str(path),
                ])
                return result.lower()

            self.assertIn(b"location", tags(source))
            hud = {
                "durationMs": 100, "fps": 10, "frames": [{"offsetMs": 0, "points": [], "angles": [],
                                                         "racketHeadSpeedMps": None}],
                "strokePhases": [{"timestampMs": 0, "phase": "contact"}],
                "markers": [{"offsetMs": 0, "phase": "contact"}],
                "swingArc": [], "strokes": [], "skeletonConnections": [],
            }
            raw = SimpleNamespace(timestamp=0, offset=0, confidence=0)

            def frames(capture, *_):
                ok, decoded = capture.read()
                self.assertTrue(ok)
                yield 0, decoded

            render(source, 10, hud, [raw], output, directory, cv2.VideoCapture, frames)
            for tag in (b"location", b"exif", b"gps", b"12.3456"):
                self.assertNotIn(tag, tags(output))
            png, types, metadata = cv2.imreadWithMetadata(str(directory / "contact.png"), cv2.IMREAD_COLOR)
            self.assertIsNotNone(png)
            self.assertEqual(len(types), 0)
            self.assertEqual(len(metadata), 0)

    def test_variable_rate_frames_follow_export_clock_and_keep_exact_screenshot(self):
        source = [(0, "start"), (50, "early"), (290, "contact")]
        rendered = list(render_frames(source, 10, 400, {290}, True))
        self.assertEqual(rendered, [
            (0, 0, "start", True), (100, 50, "early", True), (200, 50, "early", True),
            (290, 290, "contact", False), (300, 290, "contact", True),
        ])

    def test_rounded_30_fps_timestamps_keep_every_source_frame(self):
        offsets = [round(index * 1000 / 30) for index in range(12)]
        source = [(offset, index) for index, offset in enumerate(offsets)]
        self.assertEqual(list(render_frames(source, 30, 400, {}, True)), [
            (offset, offset, index, True) for index, offset in enumerate(offsets)
        ])

    def test_screenshot_only_and_empty_source(self):
        self.assertEqual(list(render_frames([(0, "ignored"), (75, "keyframe")], 30, 100, {75}, False)), [
            (75, 75, "keyframe", False),
        ])
        self.assertEqual(list(render_frames([], 30, 100, {75}, True)), [])

    def test_held_image_uses_its_exact_pose_not_the_next_pose(self):
        frames = [{"offsetMs": 0}, {"offsetMs": 100}]
        hud = {
            "durationMs": 101, "frames": frames, "swingArc": [], "strokePhases": [],
            "strokes": [{
                "phases": [{"atMs": 0}, {"atMs": 50}, {"atMs": 100}],
                "swingPath": [{"atMs": 50}],
            }],
        }
        image = np.zeros((2, 2, 3), dtype=np.uint8)
        source = [(offset, image) for offset in (0, 100)]
        poses = [SimpleNamespace(timestamp=0, offset=0, confidence=0.8),
                 SimpleNamespace(timestamp=100, offset=100, confidence=0.9)]
        with TemporaryDirectory() as temp, patch("render_hud.cv2.VideoWriter"), patch("render_hud.draw") as draw:
            render("source.mp4", 20, hud, poses, Path(temp) / "overlay.mp4", None,
                   Mock(), lambda *_: iter(source))
        self.assertEqual([(call.args[4], call.args[1], call.args[2]) for call in draw.call_args_list], [
            (0, frames[0], 0.8), (0, frames[0], 0.8), (100, frames[1], 0.9),
        ])
