from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import operations_readiness as ops
from rollout import Refusal, target_lock
from types import SimpleNamespace


def policy():
    return {"schema": 1, "min_memory_available_mib": 1, "min_disk_free_mib": 1,
            "min_disk_free_percent": 1, "min_inode_free_percent": 1,
            "max_backup_age_seconds": {name: 3600 for name in ops.CONTOURS},
            "require_initialized": {name: True for name in ops.CONTOURS}}


class ReadinessTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        (self.directory / "backups").mkdir(mode=0o700)
        self.archive = self.directory / "backups/data-abcd1234.tar.gz"
        self.archive.write_bytes(b"synthetic archive bytes")
        self.archive.chmod(0o600)
        self.now = int(self.archive.stat().st_mtime)
        os.utime(self.archive, (self.now, self.now))
        self.record = {"file": "backups/data-abcd1234.tar.gz",
                       "sha256": hashlib.sha256(self.archive.read_bytes()).hexdigest(),
                       "captured_at": datetime.fromtimestamp(self.now, timezone.utc).isoformat()}

    def test_explicit_thresholds(self):
        ops.thresholds(policy())
        for changes in ({"schema": True}, {"min_memory_available_mib": 0},
                        {"min_disk_free_percent": 101}, {"min_inode_free_percent": True},
                        {"max_backup_age_seconds": {"production": 5}}, {"require_initialized": {"production": 1}}):
            with self.subTest(changes=changes), self.assertRaises(Refusal):
                ops.thresholds(dict(policy(), **changes))

    def test_exact_age_boundary_and_integrity(self):
        fresh = ops.archive_sample(self.directory, self.record, 60, now=self.now + 60)
        self.assertEqual(fresh["status"], "pass")
        self.assertEqual(fresh["integrity"], "not_checked")
        verified = ops.archive_sample(self.directory, self.record, 60,
                                      now=self.now + 60, verify_hash=True)
        self.assertEqual(verified["integrity"], "verified")
        legacy = dict(self.record)
        del legacy["captured_at"]
        self.assertEqual(ops.archive_sample(self.directory, legacy, 60, verify_hash=True)["status"], "age_unverified")
        # A touched old archive cannot satisfy the freshness threshold.
        os.utime(self.archive, (self.now + 61, self.now + 61))
        self.assertEqual(ops.archive_sample(self.directory, self.record, 60, now=self.now + 61)["status"], "stale")
        os.utime(self.archive, (self.now, self.now))
        self.assertEqual(ops.archive_sample(self.directory, self.record, 60,
                                           now=self.now + 61)["status"], "stale")
        self.assertEqual(ops.archive_sample(self.directory, self.record, 60,
                                           now=self.now - 1)["status"], "invalid_archive")
        self.archive.write_bytes(b"tampered")
        self.assertEqual(ops.archive_sample(self.directory, self.record, 60,
                                           verify_hash=True)["status"], "integrity_failed")

    def test_untrusted_or_missing_archives(self):
        for name in ("../data-abcd1234.tar.gz", "/tmp/data-abcd1234.tar.gz", "backups/unknown.gz"):
            value = ops.archive_sample(self.directory, dict(self.record, file=name), 60)
            self.assertEqual(value["status"], "invalid_record")
        self.archive.chmod(0o644)
        self.assertEqual(ops.archive_sample(self.directory, self.record, 60)["status"], "unavailable")
        self.archive.unlink()
        self.archive.symlink_to("/etc/passwd")
        self.assertEqual(ops.archive_sample(self.directory, self.record, 60)["status"], "unavailable")
        self.assertEqual(ops.archive_sample(self.directory, None, 60)["status"], "missing")

    def test_lock_never_created_and_contention_is_reported(self):
        lock = self.directory / ".deploy.lock"
        with self.assertRaises(FileNotFoundError), ops.shared_lock(self.directory):
            pass
        self.assertFalse(lock.exists())
        with target_lock(SimpleNamespace(directory=self.directory)):
            with self.assertRaises(ops.Busy), ops.shared_lock(self.directory):
                pass
            observed = ops.contour_sample("development", SimpleNamespace(directory=self.directory), policy())
            self.assertEqual(observed["service"], "busy")
        before = lock.stat().st_mtime_ns
        with ops.shared_lock(self.directory):
            with ops.shared_lock(self.directory):
                pass
        self.assertEqual(lock.stat().st_mtime_ns, before)

    def test_real_filesystem_and_low_capacity(self):
        result = ops.disk_sample(self.directory, policy())
        self.assertIn(result["status"], ("pass", "low_capacity"))
        impossible = dict(policy(), min_disk_free_mib=result["free_mib"] + 1)
        self.assertEqual(ops.disk_sample(self.directory, impossible)["status"], "low_capacity")
        host = ops.host_sample(policy())
        self.assertGreater(host["memory_total_mib"], 0)
        self.assertGreater(host["cpu_affinity_count"], 0)
        self.assertEqual(ops.host_sample(dict(policy(), min_memory_available_mib=host["memory_total_mib"] + 1))["status"], "low_memory")

    def test_missing_targets_and_unavailable_docker_are_not_success(self):
        with patch.object(ops, "docker", side_effect=Refusal("synthetic-secret")):
            report = ops.snapshot({}, policy())
        self.assertEqual(report["status"], "attention")
        self.assertEqual(set(report["contours"]), set(ops.CONTOURS))
        self.assertEqual(report["filesystems"]["docker_data"]["status"], "unavailable")
        self.assertNotIn("synthetic-secret", json.dumps(report))
        self.assertIn("offsite_backup", report["not_assessed"])


if __name__ == "__main__":
    unittest.main()
