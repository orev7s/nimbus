import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "manager"))

import restore


class RestoreActionTest(unittest.TestCase):
    def test_non_ephemeral_is_always_ensured(self):
        for state in ("running", "stopped", "off"):
            self.assertEqual(restore.restore_action({"ephemeral": False}, state),
                             ("ensure",))

    def test_running_ephemeral_is_left_alone(self):
        self.assertEqual(restore.restore_action({"ephemeral": True}, "running"),
                         ("skip",))

    def test_stopped_or_absent_ephemeral_is_wiped(self):
        for state in ("stopped", "off"):
            self.assertEqual(restore.restore_action({"ephemeral": True}, state),
                             ("wipe",))


if __name__ == "__main__":
    unittest.main()