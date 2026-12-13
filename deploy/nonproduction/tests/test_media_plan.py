import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

MODULE = Path(__file__).resolve().parents[1] / "media_plan.py"
spec = importlib.util.spec_from_file_location("media_plan", MODULE)
media = importlib.util.module_from_spec(spec)
spec.loader.exec_module(media)
FIXTURE = Path(__file__).parent / "fixtures/media-plan.json"


class MediaPlanTests(unittest.TestCase):
    def setUp(self):
        self.plan = json.loads(FIXTURE.read_text())
        self.dev = self.plan["environments"]["development"]
        self.stage = self.plan["environments"]["staging"]
        self.prod = self.plan["environments"]["production"]

    def reject(self, changes):
        for env, key, value in changes:
            with self.subTest(env=env, key=key, value=value):
                candidate = copy.deepcopy(self.plan)
                candidate["environments"][env][key] = value
                with self.assertRaises(ValueError):
                    media.validate(candidate)

    def test_valid(self):
        self.assertEqual(media.load(FIXTURE), self.plan)

    def test_separate_sfu_protocol_ports(self):
        self.dev["sfu_tcp_port"] += 2
        media.validate(self.plan)

    def test_production_and_other_environment_collisions(self):
        self.reject([
            ("development", "turn_port", self.prod["turn_port"]),
            ("staging", "turn_tls_port", self.dev["turn_port"]),
            ("development", "sfu_tcp_port", self.prod["relay_max"]),
            ("development", "sfu_udp_port", self.stage["sfu_tcp_port"]),
            ("staging", "relay_min", self.dev["relay_max"]),
        ])

    def test_own_port_collision_and_relay_endpoints(self):
        self.reject([
            ("development", "sfu_tcp_port", self.dev["relay_min"]),
            ("development", "sfu_udp_port", self.dev["relay_max"]),
            ("development", "turn_tls_port", self.dev["turn_port"]),
            ("development", "relay_max", self.dev["relay_min"] - 1),
        ])

    def test_reject_bad_port_values(self):
        self.reject([("development", "turn_port", value)
                     for value in (0, 1023, 65536, -1, True, 13478.0, "13478", None)])

    def test_reserved_host_service_overlap(self):
        for number in (self.dev["sfu_udp_port"], self.prod["relay_min"]):
            with self.subTest(number=number):
                candidate = copy.deepcopy(self.plan)
                candidate["reserved"].append({"first": number, "last": number})
                with self.assertRaises(ValueError):
                    media.validate(candidate)

    def test_duplicate_turn_identity_and_bad_hosts(self):
        self.reject([
            ("development", "turn_host", self.prod["turn_host"]),
            ("staging", "turn_realm", self.prod["turn_realm"]),
            ("development", "turn_host", "127.0.0.1"),
            ("development", "turn_host", "turn.example.test:3478"),
            ("development", "turn_host", "https://turn.example.test"),
        ])

    def test_missing_and_extra_fields(self):
        for key in ("turn_port", "turn_host"):
            candidate = copy.deepcopy(self.plan)
            del candidate["environments"]["development"][key]
            with self.assertRaises(ValueError):
                media.validate(candidate)
        self.dev["unexpected"] = "value"
        with self.assertRaises(ValueError):
            media.validate(self.plan)

    def test_missing_environment(self):
        del self.plan["environments"]["production"]
        with self.assertRaises(ValueError):
            media.validate(self.plan)

    def test_duplicate_json_keys(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / "duplicate.json"
            path.write_text('{"environments": {}, "environments": {}, "reserved": []}')
            with self.assertRaisesRegex(ValueError, "Duplicate JSON key"):
                media.load(path)


if __name__ == "__main__":
    unittest.main()
