"""Actual loopback TLS handshakes with a disposable CA and leaf certificate."""
from contextlib import contextmanager
from pathlib import Path
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import tls_readiness as tls
from rollout import Refusal


class TLSReadinessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name)
        def openssl(*args):
            subprocess.run(["openssl", *args], cwd=cls.root, check=True,
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=15)
        openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
                "-subj", "/CN=Synthetic test CA", "-keyout", "ca.key", "-out", "ca.crt",
                "-addext", "basicConstraints=critical,CA:TRUE",
                "-addext", "keyUsage=critical,keyCertSign,cRLSign")
        openssl("req", "-new", "-newkey", "rsa:2048", "-nodes",
                "-subj", "/CN=dev.example.test", "-keyout", "leaf.key", "-out", "leaf.csr")
        (cls.root / "leaf.ext").write_text(
            "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n"
            "extendedKeyUsage=serverAuth\nsubjectAltName=DNS:dev.example.test\n")
        openssl("x509", "-req", "-in", "leaf.csr", "-CA", "ca.crt", "-CAkey", "ca.key",
                "-CAcreateserial", "-days", "1", "-extfile", "leaf.ext", "-out", "leaf.crt")

    @contextmanager
    def endpoint(self):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(self.root / "leaf.crt", self.root / "leaf.key")
        listener = socket.socket()
        listener.bind(("127.0.0.1", 0))
        listener.listen(1)
        listener.settimeout(8)
        address = listener.getsockname()
        failures = []
        def server():
            try:
                connection, _ = listener.accept()
                with connection:
                    connection.settimeout(5)
                    try:
                        with context.wrap_socket(connection, server_side=True):
                            pass
                    except ssl.SSLError:
                        # Client correctly rejects invalid certificates in negative tests.
                        pass
            except OSError as exc:
                failures.append(exc)
        worker = threading.Thread(target=server)
        worker.start()
        try:
            yield lambda _address, timeout: socket.create_connection(address, timeout=timeout)
        finally:
            worker.join(timeout=10)
            listener.close()
            self.assertFalse(worker.is_alive())
            self.assertFalse(failures)

    def test_trusted_certificate_and_expiry_threshold(self):
        context = ssl.create_default_context(cafile=str(self.root / "ca.crt"))
        with self.endpoint() as dial:
            result = tls.probe("dev.example.test", 3600, context=context, dial=dial)
        self.assertEqual(result["status"], "pass")
        self.assertGreater(result["remaining_seconds"], 3600)
        with self.endpoint() as dial:
            self.assertEqual(tls.probe("dev.example.test", 2 * 86400, context=context, dial=dial)["status"], "expiring")

    def test_untrusted_certificate_and_wrong_hostname(self):
        context = ssl.create_default_context(cafile=str(self.root / "ca.crt"))
        with self.endpoint() as dial:
            self.assertEqual(tls.probe("stage.example.test", 3600, context=context, dial=dial)["status"], "certificate_invalid")
        with self.endpoint() as dial:
            self.assertEqual(tls.probe("dev.example.test", 3600, dial=dial)["status"], "certificate_invalid")

    def test_missing_endpoint_and_disabled_verification(self):
        def fail(_address, timeout):
            raise ConnectionRefusedError("synthetic private endpoint")
        self.assertEqual(tls.probe("dev.example.test", 3600, dial=fail), {"status": "unavailable"})
        with self.assertRaises(Refusal):
            tls.probe("dev.example.test", 3600, context=ssl._create_unverified_context())

    def test_distinct_approved_hostnames_and_policy(self):
        config = {"schema": 1, "hostnames": {
            "development": "dev.example.test", "staging": "stage.example.test", "production": "prod.example.test"},
            "min_remaining_seconds": 86400}
        self.assertEqual(tls.validate(config), config)
        for changed in ("dev.example.test", "https://stage.example.test", "127.0.0.1"):
            with self.subTest(changed=changed), self.assertRaises((Refusal, ValueError)):
                tls.validate(dict(config, hostnames=dict(config["hostnames"], staging=changed)))
        with self.assertRaises(Refusal):
            tls.validate(dict(config, min_remaining_seconds=0))


if __name__ == "__main__":
    unittest.main()
