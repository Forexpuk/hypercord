from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rollout import Refusal, Target, lease_active, private_record, require_stage_unleased, save


class StageLeaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.now = datetime.now(timezone.utc)
        self.record = {
            "schema": 1, "phase": "active", "lease_id": "a" * 32,
            "issued_at": (self.now - timedelta(minutes=1)).isoformat(),
            "expires_at": (self.now + timedelta(hours=1)).isoformat(),
        }

    def target(self, environment):
        return Target(environment, self.directory, "hypercord-" + environment,
                      "a" * 64, "0.5", "256m")

    def test_expiry_boundary_and_revocation(self):
        self.assertTrue(lease_active(self.record, self.now))
        self.assertFalse(lease_active(self.record, datetime.fromisoformat(self.record["expires_at"])))
        self.assertFalse(lease_active(dict(self.record, phase="revoked"), self.now))

    def test_invalid_leases_fail_closed(self):
        for changes in ({"schema": True}, {"phase": "unknown"}, {"lease_id": "bad"},
                        {"issued_at": (self.now + timedelta(seconds=1)).isoformat()},
                        {"expires_at": (self.now + timedelta(hours=49)).isoformat()},
                        {"expires_at": (self.now - timedelta(hours=1)).isoformat()}):
            with self.subTest(changes=changes), self.assertRaises(Refusal):
                lease_active(dict(self.record, **changes), self.now)

    def test_active_stage_lease_does_not_block_dev(self):
        path = self.directory / "acceptance-lease.json"
        save(path, self.record)
        require_stage_unleased(self.target("dev"))
        with self.assertRaisesRegex(Refusal, "lease is active"):
            require_stage_unleased(self.target("stage"))
        save(path, dict(self.record, phase="revoked"))
        require_stage_unleased(self.target("stage"))

    def test_expired_lease_allows_new_rollout(self):
        save(self.directory / "acceptance-lease.json",
             dict(self.record, issued_at=(self.now - timedelta(hours=2)).isoformat(),
                  expires_at=(self.now - timedelta(hours=1)).isoformat()))
        require_stage_unleased(self.target("stage"))

    def test_duplicate_or_untrusted_lease_record_rejected(self):
        path = self.directory / "acceptance-lease.json"
        path.write_text('{"schema":1,"schema":1}')
        path.chmod(0o600)
        with self.assertRaisesRegex(Refusal, "Duplicate"):
            private_record(path)
        path.chmod(0o644)
        with self.assertRaisesRegex(Refusal, "Expected private"):
            private_record(path)


if __name__ == "__main__":
    unittest.main()
