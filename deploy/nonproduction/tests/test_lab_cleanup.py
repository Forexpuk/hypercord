import contextlib
import io
import unittest
from unittest.mock import Mock

from lab_cleanup import cleanup_lab


class LabCleanupTests(unittest.TestCase):
    def test_all_actions_run_and_success_returns(self):
        calls = []
        cleanup_lab([(str(i), lambda i=i: calls.append(i)) for i in range(3)])
        self.assertEqual(calls, [0, 1, 2])

    def test_failures_do_not_skip_remaining_cleanup(self):
        first = OSError("first")
        actions = [Mock(side_effect=first), Mock(side_effect=ValueError("second")), Mock()]
        diagnostics = io.StringIO()
        with contextlib.redirect_stderr(diagnostics), self.assertRaisesRegex(
                RuntimeError, "Lab cleanup failed: prod, dev") as caught:
            cleanup_lab(list(zip(("prod", "dev", "stage"), actions)))
        for action in actions:
            action.assert_called_once_with()
        self.assertIs(caught.exception.__cause__, first)
        self.assertIn("prod: OSError", diagnostics.getvalue())
        self.assertIn("dev: ValueError", diagnostics.getvalue())

    def test_original_error_is_preserved(self):
        original = AssertionError("original test failure")
        broken = Mock(side_effect=OSError("cleanup"))
        remaining = Mock()
        diagnostics = io.StringIO()
        with contextlib.redirect_stderr(diagnostics), self.assertRaises(AssertionError) as caught:
            try:
                raise original
            finally:
                cleanup_lab([("broken", broken), ("remaining", remaining)],
                            primary_error=original)
        self.assertIs(caught.exception, original)
        broken.assert_called_once_with()
        remaining.assert_called_once_with()
        self.assertIn("broken: OSError", diagnostics.getvalue())


if __name__ == "__main__":
    unittest.main()
