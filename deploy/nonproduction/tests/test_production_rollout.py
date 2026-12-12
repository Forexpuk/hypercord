import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import production_rollout as transaction
from rollout import BACKUP_IMAGE, Refusal


class ProductionBackupPreflightTests(unittest.TestCase):
    def test_lab_requires_pinned_backup_image_before_proceeding(self):
        with tempfile.TemporaryDirectory() as directory:
            production = SimpleNamespace(directory=Path(directory), lab=True)
            with patch.object(transaction, "inspect", side_effect=Refusal("backup image missing")):
                with self.assertRaisesRegex(Refusal, "backup image missing"):
                    transaction.preflight_backup(production)

    def test_untrusted_backup_path_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            production = SimpleNamespace(directory=Path(directory), lab=True)
            (production.directory / "backups").write_text("not a directory")
            with self.assertRaisesRegex(Refusal, "Untrusted production backup directory"):
                transaction.preflight_backup(production)

    def test_insufficient_backup_space_is_rejected_before_image_inspection(self):
        with tempfile.TemporaryDirectory() as directory:
            production = SimpleNamespace(directory=Path(directory), lab=True)
            space = SimpleNamespace(f_bavail=0, f_frsize=4096)
            with patch.object(transaction.os, "statvfs", return_value=space), \
                    patch.object(transaction, "inspect") as inspect:
                with self.assertRaisesRegex(Refusal, "Insufficient approved production backup free space"):
                    transaction.preflight_backup(production)
            inspect.assert_not_called()

    def test_production_pulls_pinned_utility_and_uses_approved_free_space_policy(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            operations = root / "operations"
            operations.mkdir(mode=0o700)
            contour = {
                "enabled": False,
                "start_utc": "00:00",
                "end_utc": "01:00",
                "min_remaining_seconds": 60,
                "min_interval_seconds": 3600,
                "min_free_mib": 256,
            }
            policy = {"schema": 1, "contours": {
                "development": dict(contour),
                "staging": dict(contour),
                "production": dict(contour),
            }}
            policy_path = operations / "backup-policy.json"
            policy_path.write_text(json.dumps(policy))
            policy_path.chmod(0o600)
            production = SimpleNamespace(directory=root, lab=False)
            events = []

            def fake_docker(*args, **kwargs):
                events.append(("docker", args, kwargs))
                return "pulled"

            def fake_inspect(kind, reference):
                events.append(("inspect", kind, reference))
                return {"Id": "sha256:backup-image"}

            with patch("operations_readiness.operations_directory", return_value=operations), \
                    patch.object(transaction, "docker", side_effect=fake_docker), \
                    patch.object(transaction, "inspect", side_effect=fake_inspect):
                with patch.object(transaction.os, "statvfs", return_value=SimpleNamespace(
                        f_bavail=255 * 256, f_frsize=4096)):
                    with self.assertRaisesRegex(Refusal, "Insufficient approved production backup free space"):
                        transaction.preflight_backup(production)
                self.assertEqual(events, [])
                with patch.object(transaction.os, "statvfs", return_value=SimpleNamespace(
                        f_bavail=256 * 256, f_frsize=4096)):
                    transaction.preflight_backup(production)

            self.assertEqual(events[0], ("docker", ("pull", BACKUP_IMAGE), {"timeout": 300}))
            self.assertEqual(events[1], ("inspect", "image", BACKUP_IMAGE))


if __name__ == "__main__":
    unittest.main()
