import unittest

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


if __name__ == "__main__":
    unittest.main()
