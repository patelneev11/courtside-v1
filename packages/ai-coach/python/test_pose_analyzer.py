import subprocess
import sys
import unittest
from pathlib import Path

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
        self.assertIn("--max-fps must be between 5 and 60", result.stderr)


if __name__ == "__main__":
    unittest.main()
