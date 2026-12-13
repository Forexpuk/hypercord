import importlib.util
import io
import json
from pathlib import Path
import subprocess
import stat
from types import SimpleNamespace
from unittest.mock import patch
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from candidate_evidence import Invalid
from deploy_candidate import ssh_command
from promote_candidate import make_request, verify_receipt
from test_candidate_evidence import candidate, digest

spec = importlib.util.spec_from_file_location("remote_production", ROOT / "remote-production.py")
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)


class PromotionInstallTests(unittest.TestCase):
    def test_backup_dependencies_require_trusted_regular_files(self):
        for name in ("operations_readiness.py", "periodic_backup.py"):
            for mode, uid in ((stat.S_IFREG | 0o666, 0), (stat.S_IFREG | 0o644, 1000),
                              (stat.S_IFLNK | 0o777, 0)):
                def metadata(path):
                    if path.name == name:
                        return SimpleNamespace(st_mode=mode, st_uid=uid)
                    return SimpleNamespace(st_mode=(stat.S_IFDIR | 0o755) if path in
                                           (Path("/opt"), gateway.INSTALL.parent, gateway.INSTALL)
                                           else (stat.S_IFREG | 0o644), st_uid=0)
                with self.subTest(name=name, mode=mode, uid=uid), patch.object(Path, "lstat", metadata):
                    with self.assertRaises(gateway.Denied):
                        gateway.verify_install()


class PromotionRequestTests(unittest.TestCase):
    def setUp(self):
        self.candidate = candidate()
        self.request = make_request(self.candidate, "a"*32, digest("1"), digest("2"))
        self.receipt = {"phase": "ready", "promotion_id": "b"*32,
                        "digest": self.candidate["index_digest"],
                        "image_id": self.candidate["platforms"]["amd64"]["image"],
                        "source_sha": self.candidate["source_sha"], "lease_id": self.request["lease_id"],
                        "approval_sha256": self.request["approval_sha256"],
                        "client_artifacts_digest": digest("9")}

    def test_exact_request_and_receipt(self):
        self.assertEqual(gateway.read_request(io.BytesIO(json.dumps(self.request).encode())), self.request)
        verify_receipt(self.receipt, self.request)

    def test_retained_manifest_is_bound_to_request_and_receipt(self):
        request = make_request(self.candidate, "a"*32, digest("1"), digest("2"),
                               retained_manifest=self.receipt["client_artifacts_digest"])
        self.assertEqual(gateway.read_request(io.BytesIO(json.dumps(request).encode())), request)
        verify_receipt(self.receipt, request)
        with self.assertRaises(Invalid):
            verify_receipt(dict(self.receipt, client_artifacts_digest=digest("0")), request)
        for value in ("", "latest", True, None):
            with self.subTest(value=value), self.assertRaises((Invalid, gateway.Denied)):
                gateway.read_request(io.BytesIO(json.dumps(dict(request, retained_manifest=value)).encode()))

    def test_invalid_requests(self):
        for changes in ({"lease_id": "bad"}, {"expected_previous": "latest"},
                        {"approval_sha256": "bad"}, {"command": "shell"},
                        {"candidate": dict(self.candidate, run_attempt=True)},
                        {"candidate": dict(self.candidate, index_digest="latest")}):
            with self.subTest(changes=changes), self.assertRaises((Invalid, gateway.Denied)):
                gateway.read_request(io.BytesIO(json.dumps(dict(self.request, **changes)).encode()))
        for raw in (b" " * 4097, b"", b'{"candidate":{},"candidate":{}}'):
            with self.subTest(raw=raw[:30]), self.assertRaises((Invalid, gateway.Denied)):
                gateway.read_request(io.BytesIO(raw))

    def test_mismatched_runtime_receipt_denied(self):
        for key, value in (("digest", digest("0")), ("image_id", digest("0")),
                           ("phase", "pending"), ("lease_id", "0"*32),
                           ("approval_sha256", digest("0")), ("client_artifacts_digest", "invalid"), ("source_sha", "0"*40)):
            with self.subTest(key=key), self.assertRaises(Invalid):
                verify_receipt(dict(self.receipt, **{key: value}), self.request)

    def test_production_ssh_fixed_identity_and_command(self):
        command = ssh_command("example.invalid", "prod", "/tmp/key", "/tmp/known_hosts")
        self.assertEqual(command[-2:], ["hypercord-prod-deploy@example.invalid", "promote"])
        self.assertIn("StrictHostKeyChecking=yes", command)
        self.assertIn("IdentityAgent=none", command)

    def test_legacy_probe_is_nonmutating(self):
        import os
        import tempfile
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            marker = root / "docker-called"
            executable = root / "docker"
            executable.write_text('#!/bin/sh\ntouch "$PROBE_DOCKER_MARKER"\nexit 1\n')
            executable.chmod(0o700)
            self.check_probe(root, marker)

    def check_probe(self, root, marker):
        import os
        for request, data, message in (
            ("deploy test-actor " + digest("a"), b"", "Missing ephemeral GHCR read token"),
            ("deploy test-actor " + digest("a"), b"synthetic-token\n", "Legacy production deployment disabled"),
            ("id", b"", "Only the legacy no-token diagnostic"),
        ):
            result = subprocess.run(["bash", str(ROOT / "legacy-probe-only.sh")],
                                    env=dict(os.environ, SSH_ORIGINAL_COMMAND=request,
                                             PATH=str(root) + os.pathsep + os.environ["PATH"],
                                             PROBE_DOCKER_MARKER=str(marker)),
                                    input=data, capture_output=True, timeout=5)
            self.assertEqual(result.returncode, 1)
            self.assertIn(message.encode(), result.stderr)
            self.assertFalse(marker.exists(), "Legacy probe invoked Docker")


if __name__ == "__main__":
    unittest.main()
