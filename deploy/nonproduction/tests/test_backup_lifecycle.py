"""Backup container ownership and cleanup regressions."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rollout


class BackupCleanupTests(unittest.TestCase):
    def test_foreign_container_is_not_removed(self):
        identity = "a" * 64
        token = "b" * 32
        name = "hc-offline-backup-" + token
        for label, volume, rw in (("other", "fixture", False),
                                  (token, "other", False), (token, "fixture", True)):
            info = {"Id": identity, "Name": "/" + name,
                    "Config": {"Labels": {"hypercord.backup-attempt": label}},
                    "Mounts": [{"Name": volume, "RW": rw}]}
            with self.subTest(label=label, volume=volume, rw=rw), \
                    patch.object(rollout, "docker", return_value=identity) as docker, \
                    patch.object(rollout, "inspect", return_value=info):
                with self.assertRaisesRegex(rollout.Refusal, "identity changed"):
                    rollout.remove_backup_container(name, "fixture", token)
                self.assertEqual(docker.call_count, 1)

    def test_unconfirmed_cleanup_refused(self):
        identity = "a" * 64
        token = "b" * 32
        name = "hc-offline-backup-" + token
        info = {"Id": identity, "Name": "/" + name,
                "Config": {"Labels": {"hypercord.backup-attempt": token}},
                "Mounts": [{"Name": "fixture", "RW": False}]}
        with patch.object(rollout, "docker", side_effect=[identity, "", identity]) as docker, \
                patch.object(rollout, "inspect", return_value=info):
            with self.assertRaisesRegex(rollout.Refusal, "cleanup not confirmed"):
                rollout.remove_backup_container(name, "fixture", token)
            self.assertEqual(docker.call_args_list[1].args, ("rm", "-f", identity))
