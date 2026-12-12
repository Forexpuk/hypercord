import importlib.util
import io
import json
from datetime import datetime, timezone
from pathlib import Path
import tempfile
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
spec = importlib.util.spec_from_file_location("remote_rollout", ROOT / "remote-rollout.py")
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)


class RestrictedApprovalTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "approved.json"
        self.request = {
            "environment": "dev", "digest": "sha256:" + "a" * 64,
            "source_sha": "b" * 40, "expected_previous": "none",
            "approval_id": "c" * 32,
        }
        self.now = datetime(2030, 1, 1, tzinfo=timezone.utc)
        self.approve()

    def approve(self, **overrides):
        self.path.write_text(json.dumps({**self.request, "expires_at": "2030-01-02T00:00:00Z", **overrides}))
        self.path.chmod(0o600)

    def verify(self, request=None, environment="dev"):
        return gateway.check_approval(self.path, self.request if request is None else request,
                                      environment, now=self.now)

    def test_exact_approval(self):
        gateway.check_request(self.request, "dev")
        self.verify()
        self.assertEqual(gateway.read_request(io.BytesIO(json.dumps(self.request).encode())), self.request)

    def test_all_subject_changes_denied(self):
        for key, value in {
            "digest": "sha256:" + "d" * 64, "source_sha": "e" * 40,
            "expected_previous": "sha256:" + "f" * 64, "approval_id": "1" * 32,
            "environment": "stage",
        }.items():
            with self.subTest(key=key), self.assertRaises(gateway.Denied):
                self.verify(dict(self.request, **{key: value}))

    def test_wrong_contour_and_nonproduction_only(self):
        for environment in ("stage", "production", "prod", "../stage"):
            with self.subTest(environment=environment), self.assertRaises(gateway.Denied):
                gateway.check_request(self.request, environment)

    def test_expired_and_invalid_expiry(self):
        for value in ("2030-01-01T00:00:00Z", "2029-12-31T23:59:59Z", "2030-01-02"):
            record = dict(self.request, expires_at=value)
            self.path.write_text(json.dumps(record))
            with self.subTest(value=value), self.assertRaises(gateway.Denied):
                self.verify()

    def test_approval_permission_and_symlink(self):
        self.path.chmod(0o644)
        with self.assertRaises(gateway.Denied):
            self.verify()
        alternate = self.path.with_name("alternate.json")
        self.path.chmod(0o600)
        self.path.rename(alternate)
        self.path.symlink_to(alternate)
        with self.assertRaises(gateway.Denied):
            self.verify()

    def test_malformed_and_oversized_input(self):
        for value in (b'{"digest":"a","digest":"b"}', b'[]', b'{"a":1}', b' ' * 2049,
                      b'{"a":{"b":"c"}}'):
            with self.subTest(value=value[:50]), self.assertRaises(gateway.Denied):
                gateway.strict_json(value)
        with self.assertRaises(ValueError):
            gateway.strict_json(b'{"a":')

    def test_unsupported_fields_and_commands(self):
        for payload in (dict(self.request, command="shell"), dict(self.request, digest="latest"),
                        dict(self.request, expected_previous="*"), dict(self.request, source_sha="a"),
                        dict(self.request, approval_id="xyz")):
            with self.subTest(payload=payload), self.assertRaises(gateway.Denied):
                gateway.check_request(payload, "dev")

    def test_private_receipt_is_durable_and_identity_bound(self):
        receipt = {"deployment_id": "1"*32, "approval_id": "2"*32, "digest": "sha256:" + "a"*64}
        root = self.path.parent
        gateway.persist_receipt(root, receipt)
        gateway.persist_receipt(root, receipt)
        paths = list((root / "receipts").glob("*.json"))
        self.assertEqual(len(paths), 1)
        self.assertEqual(paths[0].stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(paths[0].read_text()), receipt)
        with self.assertRaises(gateway.Denied):
            gateway.persist_receipt(root, dict(receipt, digest="sha256:" + "b"*64))

    def test_revocation_by_replacement(self):
        self.verify()
        self.approve(approval_id="d" * 32)
        with self.assertRaises(gateway.Denied):
            self.verify()
        self.path.unlink()
        with self.assertRaises(FileNotFoundError):
            self.verify()


if __name__ == "__main__":
    unittest.main()
