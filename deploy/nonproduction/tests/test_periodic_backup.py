from datetime import datetime, timezone
from pathlib import Path
import tempfile
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from periodic_backup import admit, validate_policy, ENVIRONMENTS
from rollout import Refusal, private_record, retain_deployment_record


def policy():
    return {"enabled": True, "start_utc": "23:00", "end_utc": "01:00",
            "min_remaining_seconds": 600, "min_interval_seconds": 3600, "min_free_mib": 1024}


def utc(hour, minute, second=0):
    return datetime(2026, 12, 11, hour, minute, second, tzinfo=timezone.utc)


class PeriodicPolicyTests(unittest.TestCase):
    def test_exact_window_including_midnight(self):
        for now in (utc(23, 0), utc(0, 0), utc(0, 50)):
            admit(policy(), {}, now=now)
        for now in (utc(22, 59, 59), utc(0, 50, 1), utc(1, 0), utc(12, 0)):
            with self.subTest(now=now), self.assertRaises(Refusal):
                admit(policy(), {}, now=now)

    def test_nonwrapping_window(self):
        item = dict(policy(), start_utc="08:00", end_utc="09:00")
        admit(item, {}, now=utc(8, 0))
        admit(item, {}, now=utc(8, 50))
        with self.assertRaises(Refusal):
            admit(item, {}, now=utc(8, 51))

    def test_disabled_and_capture_interval(self):
        with self.assertRaises(Refusal):
            admit(dict(policy(), enabled=False), {}, now=utc(0, 0))
        previous = {"periodic_backup": {"captured_at": utc(0, 0).isoformat()}}
        with self.assertRaises(Refusal):
            admit(policy(), previous, now=utc(0, 50))
        admit(dict(policy(), min_interval_seconds=3000), previous, now=utc(0, 50))
        previous["periodic_backup"]["captured_at"] = utc(1, 0).isoformat()
        with self.assertRaises(Refusal):
            admit(policy(), previous, now=utc(0, 0))

    def test_previous_records_are_retained_separately_and_privately(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            record = {"phase": "ready", "backup": {"file": "backups/data-abcd1234.tar.gz"}}
            one = retain_deployment_record(root, record)
            record["phase"] = "pending"
            two = retain_deployment_record(root, record)
            self.assertNotEqual(one, two)
            history = root / "deployment-history"
            self.assertEqual(history.stat().st_mode & 0o777, 0o700)
            first, second = [history / (item + ".json") for item in (one, two)]
            self.assertEqual(first.stat().st_mode & 0o777, 0o600)
            self.assertEqual(private_record(first)["record"]["phase"], "ready")
            self.assertEqual(private_record(second)["record"]["phase"], "pending")
            history.chmod(0o755)
            with self.assertRaises(Refusal):
                retain_deployment_record(root, record)

    def test_requires_explicit_complete_policy(self):
        config = {"schema": 1, "contours": {name: policy() for name in ENVIRONMENTS}}
        self.assertEqual(validate_policy(config), config)
        for update in ({"enabled": 1}, {"start_utc": "24:00"}, {"end_utc": "23:00"},
                       {"min_remaining_seconds": 7201}, {"min_interval_seconds": 0},
                       {"min_free_mib": True}):
            with self.subTest(update=update), self.assertRaises(Refusal):
                validate_policy({"schema": 1, "contours": dict(config["contours"],
                    production=dict(policy(), **update))})
        with self.assertRaises(Refusal):
            validate_policy({"schema": 1, "contours": {"production": policy()}})


if __name__ == "__main__":
    unittest.main()
