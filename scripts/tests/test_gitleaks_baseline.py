"""Guard the narrowly reviewed Gitleaks historical false-positive baseline."""

import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BASELINE_PATH = ROOT / ".gitleaks-baseline.json"
PREVIOUSLY_REVIEWED = {
    "5b2973d24bb57eca619871161feda7e171a931f3:android/app/google-services.json:gcp-api-key:18",
    "f4f8cdb0c32bb04a9ca05b3c66f800cecbe41382:server/internal/api/handlers.go:generic-api-key:956",
    "a8f3eaa26294c3c020de5428e17adad30ec2d2f2:server/internal/api/handlers.go:generic-api-key:829",
    "1734a160286def9880eeb5252015157322bef20b:server/internal/ws/sfu_ice_delivery_test.go:generic-api-key:1531",
}
EXPECTED = {
    "240150765ad62bdf5222aefa3d5a8588d2b58900:server/internal/e2ee/room_key_v3.go:generic-api-key:22": "protocol-algorithm-identifier",
    "240150765ad62bdf5222aefa3d5a8588d2b58900:server/internal/e2ee/room_key_v3.go:generic-api-key:24": "protocol-algorithm-identifier",
    "240150765ad62bdf5222aefa3d5a8588d2b58900:web/src/lib/pqc-crypto.ts:generic-api-key:16": "protocol-algorithm-identifier",
    "240150765ad62bdf5222aefa3d5a8588d2b58900:web/src/lib/pqc-crypto.ts:generic-api-key:17": "protocol-algorithm-identifier",
    "240150765ad62bdf5222aefa3d5a8588d2b58900:server/internal/e2ee/testdata/pqc-wire-interop-v3.json:generic-api-key:4": "deterministic-test-vector",
    "98ecb23217be8074758bc04d8aad846b06db773a:scripts/tests/test_installers.py:generic-api-key:357": "synthetic-installer-test-secret",
    "98ecb23217be8074758bc04d8aad846b06db773a:scripts/tests/test_installers.py:generic-api-key:365": "synthetic-installer-preservation-sentinel",
    "98ecb23217be8074758bc04d8aad846b06db773a:scripts/tests/test_installers.py:generic-api-key:357": "test-fixture",
    "98ecb23217be8074758bc04d8aad846b06db773a:scripts/tests/test_installers.py:generic-api-key:365": "test-fixture",
}


class GitleaksBaselineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.entries = json.loads(BASELINE_PATH.read_text(encoding="utf-8"))
        cls.by_fingerprint = {entry["Fingerprint"]: entry for entry in cls.entries}

    def test_baseline_has_unique_fingerprints_and_expected_reviewed_size(self):
        fingerprints = [entry["Fingerprint"] for entry in self.entries]
        self.assertEqual(len(fingerprints), len(set(fingerprints)))
        self.assertEqual(set(fingerprints), PREVIOUSLY_REVIEWED | set(EXPECTED))

    def test_only_exact_synthetic_findings_are_added_as_reviewed_false_positives(self):
        for fingerprint, classification in EXPECTED.items():
            with self.subTest(fingerprint=fingerprint):
                entry = self.by_fingerprint[fingerprint]
                self.assertEqual(entry["RuleID"], "generic-api-key")
                self.assertIn("reviewed-false-positive", entry["Tags"])
                self.assertIn(classification, entry["Tags"])
                self.assertEqual(entry["Secret"], "[REDACTED]")
                self.assertTrue(entry["Match"].startswith("[REDACTED:"))


if __name__ == "__main__":
    unittest.main()
