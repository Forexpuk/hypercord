"""Exercise the shared public-health verifier against actual local TLS."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import rollout


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def handle(self):
        # Curl may close a connection early when rejecting an oversized body.
        try:
            super().handle()
        except ConnectionResetError:
            pass

    def do_GET(self):
        self.server.requests.append(self.path)
        status, body = self.server.response
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        if status == 302:
            self.send_header("Location", "/redirected")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
            pass


class PublicHealthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture = tempfile.TemporaryDirectory()
        cls.addClassCleanup(fixture.cleanup)
        root = Path(fixture.name)
        cls.cert = root / "cert.pem"
        key = root / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                        "-days", "1", "-subj", "/CN=127.0.0.1", "-addext",
                        "subjectAltName=IP:127.0.0.1", "-keyout", str(key), "-out", str(cls.cert)],
                       check=True, capture_output=True, timeout=15)
        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.addClassCleanup(server.server_close)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cls.cert, key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
        server.requests = []
        server.response = (200, b'{"ok":true,"version":"2.4.0"}')
        cls.server = server
        cls.url = f"https://127.0.0.1:{server.server_port}/healthz"
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        cls.addClassCleanup(worker.join, 5)
        cls.addClassCleanup(server.shutdown)

    def probe(self, *, trusted=True):
        # Only the disposable loopback fixture uses an isolated environment
        # and a temporary trust anchor. Production retains normal trust/routing.
        env = {"CURL_CA_BUNDLE": str(self.cert)} if trusted else {}
        with patch.dict(os.environ, env, clear=True), \
                patch.object(rollout, "PUBLIC_PRODUCTION_HEALTH", self.url):
            rollout.verify_public_health("2.4.0")

    def test_real_https_requires_trust_and_expected_healthy_version(self):
        self.server.response = (200, b'{"ok":true,"version":"2.4.0","initialized":true}')
        self.probe()
        with self.assertRaises(rollout.Refusal):
            self.probe(trusted=False)
        for status, body in ((200, b'{"ok":false,"version":"2.4.0"}'),
                             (200, b'{"ok":1,"version":"2.4.0"}'),
                             (200, b'{"ok":true,"version":"2.3.0"}'),
                             (200, b'{"ok":true,"ok":true,"version":"2.4.0"}'),
                             (200, b'not-json'), (200, b'x' * 16385),
                             (503, b'{"ok":true,"version":"2.4.0"}'),
                             (302, b'{"ok":true,"version":"2.4.0"}')):
            with self.subTest(status=status, body=body[:64]):
                self.server.response = (status, body)
                self.server.requests.clear()
                with self.assertRaises(rollout.Refusal):
                    self.probe()
                self.assertEqual(self.server.requests, ["/healthz"])

    def test_invalid_expected_version_does_not_contact_endpoint(self):
        with patch.object(rollout.subprocess, "run") as run:
            with self.assertRaises(rollout.Refusal):
                rollout.verify_public_health("latest")
            run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
