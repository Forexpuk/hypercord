"""Guard the narrowly reviewed Gitleaks historical false-positive baseline."""

import base64
import hashlib
import json
import subprocess
import tempfile
import os
import re
import textwrap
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
    "36ae4d55c639ed95d15bf92d0f36f9a23acfe208:.github/workflows/oci-transport-fixture.yml:curl-auth-user:198": "test-fixture",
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
                self.assertEqual(entry["RuleID"], fingerprint.rsplit(":", 2)[-2])
                self.assertIn("reviewed-false-positive", entry["Tags"])
                self.assertIn(classification, entry["Tags"])
                self.assertEqual(entry["Secret"], "[REDACTED]")
                self.assertTrue(entry["Match"].startswith("[REDACTED:"))
                for field in ("Description", "StartLine", "EndLine", "StartColumn", "EndColumn", "File", "Commit", "Author", "Email", "Date", "Message", "Entropy", "Fingerprint", "Link"):
                    self.assertIn(field, entry)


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


class ReleaseScannerPolicyTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        workflow = (ROOT / '.github/workflows/security.yml').read_text()
        cls.job = re.split(r'^  [a-z][a-z0-9-]+:\n', workflow.split('  secrets:\n', 1)[1], maxsplit=1, flags=re.M)[0]

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / 'selected-source'
        self.source.mkdir()
        self.env = dict(os.environ, POLICY_ROOT=str(ROOT), RUNNER_TEMP=temp.name, RELEASE_SCAN='true')

    def execute(self, step, expected):
        body = self.job.split('      - name: '+step+'\n', 1)[1].split('\n\n      - name:', 1)[0]
        shell = textwrap.dedent(body.split('        run: |\n',1)[1])
        result = subprocess.run(['bash','-c',shell], cwd=self.source, env=self.env,
                                capture_output=True, timeout=30)
        self.assertEqual(result.returncode, expected, 'Unexpected scanner exit status: '+step)

    def test_release_uses_trusted_config_and_rejects_source_ignore_file(self):
        (self.source/'.gitleaks.toml').write_text('not a valid TOML policy\n')
        self.execute('Refuse source-controlled Gitleaks ignore file', 0)
        self.execute('Scan current source tree', 0)
        ignore = self.source/'.gitleaksignore'
        ignore.touch()
        self.execute('Refuse source-controlled Gitleaks ignore file', 1)
        ignore.unlink()
        ignore.symlink_to(self.source/'missing')
        self.execute('Refuse source-controlled Gitleaks ignore file', 1)

    def test_public_vector_exception_is_exact_and_new_findings_fail(self):
        # Public RFC 6238 vector and deterministic synthetic control; no live credentials.
        public = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
        control = hashlib.sha256(b'HyperCord public release scanner control').hexdigest()
        path = self.source/'server/internal/totp/totp_test.go'
        path.parent.mkdir(parents=True)
        path.write_text(f'secret := "{public}"\n')
        self.execute('Scan current source tree', 0)
        path.write_text(f'secret := "{public}"\napiKey = "{control}"\n')
        self.execute('Scan current source tree', 1)
        path.write_text(f'secret := "{public}"\n')
        (self.source/'unrelated.go').write_text(f'secret := "{public}"\n')
        self.execute('Scan current source tree', 1)

    def test_release_current_tree_ignores_inline_suppression(self):
        value = hashlib.sha256(b'Public synthetic inline scanner control').hexdigest()
        (self.source/'unrelated.go').write_text(f'apiKey = "{value}" // gitleaks:allow\n')
        self.execute('Scan current source tree', 1)
        self.env['RELEASE_SCAN'] = 'false'
        self.execute('Scan current source tree', 0)

    def test_history_uses_trusted_baseline_and_fails_new_synthetic_finding(self):
        def git(*args):
            subprocess.run(['git', *args], cwd=self.source, check=True, capture_output=True)
        git('init','-q')
        git('config','user.name','Synthetic fixture')
        git('config','user.email','fixture@example.invalid')
        (self.source/'clean.txt').write_text('public text\n')
        (self.source/'.gitleaks-baseline.json').write_text('not a valid baseline\n')
        git('add','.')
        git('commit','-qm','clean fixture')
        self.execute('Scan Git history against reviewed redacted baseline', 0)
        control = hashlib.sha256(b'HyperCord public historical scanner control').hexdigest()
        path = self.source/'unrelated.go'
        path.write_text(f'apiKey = "{control}"\n')
        git('add','unrelated.go')
        git('commit','-qm','synthetic control')
        self.execute('Scan Git history against reviewed redacted baseline', 1)
        result = json.loads((self.root/'gitleaks-history.json').read_text())
        self.assertTrue(any(f['File']=='unrelated.go' and f['RuleID']=='generic-api-key' for f in result))
        self.assertTrue(all(f['Secret']=='REDACTED' for f in result))


if __name__ == "__main__":
    unittest.main()
