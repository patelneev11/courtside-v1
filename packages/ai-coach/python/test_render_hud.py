import unittest

from render_hud import render_frames


class RenderTimingTest(unittest.TestCase):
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
