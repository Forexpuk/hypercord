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


class PeriodicRestoreCleanupTests(unittest.TestCase):
    def test_restore_failure_preserved_and_volume_cleanup_attempted(self):
        import hashlib
        import importlib.util
        from pathlib import Path
        import sqlite3
        import tarfile
        import tempfile
        from types import SimpleNamespace
        from unittest.mock import patch

        spec = importlib.util.spec_from_file_location(
            "production_rollout_lab", Path(__file__).with_name("production-rollout-e2e.py"))
        lab = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(lab)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            db_path = root / "fixture.db"
            with contextlib.closing(sqlite3.connect(db_path)) as db, db:
                db.execute("CREATE TABLE fixture (id INTEGER PRIMARY KEY)")
                db.execute("INSERT INTO fixture VALUES (1)")
            database = db_path.read_bytes()
            archive = root / "fixture.tar.gz"
            with tarfile.open(archive, "w:gz") as out:
                out.add(db_path, arcname="fixture.db")
            evidence = {"backup": {"file": archive.name,
                                    "sha256": hashlib.sha256(archive.read_bytes()).hexdigest()},
                        "image_id": "sha256:" + "a" * 64}
            original = lab.Refusal("fixture start failure")
            calls = []

            def fake_docker(*args, **kwargs):
                calls.append(args)
                if args[:2] == ("volume", "create"):
                    return args[2]
                if args[0] == "run":
                    if kwargs.get("stdout") is not None:
                        kwargs["stdout"].write(database)
                        return ""
                    return "stage"
                if args[0] == "create":
                    return "synthetic-container"
                if args[0] == "start":
                    raise original
                if args[0] == "rm":
                    raise OSError("fixture container removal failure")
                if args[:2] == ("volume", "rm"):
                    return ""
                self.fail(f"Unexpected Docker fixture command: {args}")

            with patch.object(lab, "docker", side_effect=fake_docker), \
                    patch.object(lab.subprocess, "run"), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(lab.Refusal) as caught:
                    lab.restore_periodic(SimpleNamespace(directory=root), evidence,
                                         "stage", root, "synthetic")
            self.assertIs(caught.exception, original)
            self.assertEqual(calls[-2:], [("rm", "-fv", "synthetic-container"),
                                         ("volume", "rm", "hc-periodic-restore-stage-synthetic")])


if __name__ == "__main__":
    unittest.main()
