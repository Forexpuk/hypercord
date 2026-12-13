"""Guard the narrowly reviewed Gitleaks historical false-positive baseline."""

import base64
import hashlib
import json
import subprocess
import tempfile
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
    "98ecb23217be8074758bc04d8aad846b06db773a:scripts/tests/test_installers.py:generic-api-key:357": "test-fixture",
    "98ecb23217be8074758bc04d8aad846b06db773a:scripts/tests/test_installers.py:generic-api-key:365": "test-fixture",
    "36ae4d55c639ed95d15bf92d0f36f9a23acfe208:.github/workflows/oci-transport-fixture.yml:curl-auth-user:198": "synthetic-loopback-registry-auth",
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
                is_curl_fixture = fingerprint.startswith(
                    "36ae4d55c639ed95d15bf92d0f36f9a23acfe208:"
                )
                expected_rule = "curl-auth-user" if is_curl_fixture else "generic-api-key"
                self.assertEqual(entry["RuleID"], expected_rule)
                self.assertIn("reviewed-false-positive", entry["Tags"])
                self.assertIn(classification, entry["Tags"])
                if is_curl_fixture:
                    self.assertEqual(entry["Secret"], "REDACTED")
                    self.assertEqual(entry["Match"], "curl -fsS -u REDACTED ")
                else:
                    self.assertEqual(entry["Secret"], "[REDACTED]")
                    self.assertTrue(entry["Match"].startswith("[REDACTED:"))
                for field in ("Description", "StartLine", "EndLine", "StartColumn", "EndColumn", "File", "Commit", "Author", "Email", "Date", "Message", "Entropy", "Fingerprint", "Link"):
                    self.assertIn(field, entry)

    def test_curl_auth_baseline_is_one_exact_synthetic_loopback_fixture(self):
        fingerprint = "36ae4d55c639ed95d15bf92d0f36f9a23acfe208:.github/workflows/oci-transport-fixture.yml:curl-auth-user:198"
        entry = self.by_fingerprint[fingerprint]
        self.assertEqual(entry["RuleID"], "curl-auth-user")
        self.assertEqual(entry["File"], ".github/workflows/oci-transport-fixture.yml")
        self.assertEqual(entry["Commit"], "36ae4d55c639ed95d15bf92d0f36f9a23acfe208")
        self.assertEqual(entry["StartLine"], 198)
        self.assertIn("synthetic-loopback-registry-auth", entry["Tags"])
        self.assertEqual(entry["Secret"], "REDACTED")
        self.assertIn("REDACTED", entry["Match"])


class GitleaksSourceAllowlistTests(unittest.TestCase):
    def test_public_crypto_vectors_do_not_exempt_entire_source_files(self):
        # Deterministic public data, never an actual credential.
        synthetic = hashlib.sha256(b"HyperCord public scanner regression fixture").hexdigest()
        fixture_paths = (
            "server/internal/e2ee/room_key_v3.go",
            "web/src/lib/pqc-crypto.ts",
            "server/internal/e2ee/testdata/pqc-wire-interop-v3.json",
            "server/internal/e2ee/testdata/account-key-record-interop.json",
            "server/internal/e2ee/testdata/room-key-grant-batch-interop.json",
            "unrelated.go",
        )
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp) / "source"
            report = Path(temp) / "findings.json"
            for name in fixture_paths:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                public_vector = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
                content = f'apiKey = "{synthetic}"\n'
                if name.endswith(".json") or name == "unrelated.go":
                    content += f'auth_seed = "{public_vector}"\n'
                path.write_text(content, encoding="utf-8")
            result = subprocess.run(
                ["gitleaks", "dir", str(root), "--config", str(ROOT / ".gitleaks.toml"),
                 "--redact=100", "--no-banner", "--report-format", "json", "--report-path", str(report)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(result.returncode, 1, "synthetic control must be detected")
            findings = json.loads(report.read_text(encoding="utf-8"))
            for name in fixture_paths:
                with self.subTest(path=name):
                    self.assertTrue(any(
                        f["RuleID"] == "generic-api-key" and f["File"].endswith(name)
                        and f["StartLine"] == 1
                        for f in findings
                    ), "source allowlist suppressed an unrelated synthetic finding")
                    if name.endswith(".json") or name == "unrelated.go":
                        self.assertEqual(any(
                            f["RuleID"] == "generic-api-key" and f["File"].endswith(name)
                            and f["StartLine"] == 2 for f in findings
                        ), name == "unrelated.go", "public vector allowance must be path-scoped")


if __name__ == "__main__":
    unittest.main()
