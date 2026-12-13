import hashlib
import importlib.util
from pathlib import Path
import unittest
from tempfile import TemporaryDirectory

MODULE = Path(__file__).resolve().parents[1] / "render-ingress.py"
spec = importlib.util.spec_from_file_location("render_ingress", MODULE)
ingress = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ingress)

LIVE_VPS_FIXTURE = Path(__file__).parent / "fixtures/live_vps_baseline.Caddyfile"
LIVE_VPS_FIXTURE_HASH = hashlib.sha256(LIVE_VPS_FIXTURE.read_bytes()).hexdigest()


class IngressTests(unittest.TestCase):
    def setUp(self):
        template = ingress.TEMPLATE.read_text()
        self.args = dict(
            template=template, production=template,
            production_host="prod.example.test", dev_host="dev.example.test",
            stage_host="stage.example.test", dev_allow=["198.51.100.1/32"],
            stage_allow=["198.51.100.2/32"], dev_edge=["192.0.2.0/25"],
            stage_edge=["192.0.2.128/25"],
        )

    def render(self, **overrides):
        return ingress.render(**(self.args | overrides))

    def test_routes_and_preserved_policy(self):
        config = self.render()
        for hostname in ("prod", "dev", "stage"):
            self.assertIn(f"{hostname}.example.test {{", config)
        for upstream in ("server", "hypercord-dev-upstream", "hypercord-stage-upstream"):
            self.assertEqual(config.count(f"reverse_proxy {upstream}:8080"), 1)
        for header in ("Strict-Transport-Security", "Content-Security-Policy"):
            self.assertEqual(config.count(header), 3)
        self.assertEqual(config.count("handle @nonprod_edge"), 3)
        self.assertEqual(config.count("handle @team"), 2)
        self.assertNotIn("{$DOMAIN}", config)
        self.assertEqual(config.count("(strip_server_fingerprint)"), 1)
        self.assertEqual(config.count("import strip_server_fingerprint"), 9)
        for host in ("prod", "dev", "stage"):
            self.assertIn(f"http://{host}.example.test {{", config)
            self.assertIn(f"redir https://{host}.example.test{{uri}} 308", config)

    def test_exact_legacy_template_migrates(self):
        old = (Path(__file__).parent / "fixtures/legacy.Caddyfile").read_text()
        self.assertEqual(self.render(production=old), self.render())
        with self.assertRaises(ValueError):
            self.render(production=old + "# modified legacy template\n")

    def test_preserve_custom_production(self):
        with self.assertRaises(ValueError):
            self.render(production=self.args["production"] + "# custom configuration\n")

    def test_duplicate_hosts(self):
        with self.assertRaises(ValueError):
            self.render(dev_host=self.args["production_host"])

    def test_invalid_hostnames(self):
        for value in ("https://dev.example.test", "dev.example.test:443", "*.example.test",
                      "127.0.0.1", "dev.example.test\n", "DEV.example.test"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.render(dev_host=value)

    def test_invalid_and_overlapping_cidrs(self):
        for value in ("0.0.0.0/0", "::/0", "198.51.100.1", "192.0.2.1/25",
                      "192.0.2.0/24"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.render(dev_allow=[value])
        with self.assertRaises(ValueError):
            self.render(stage_edge=["192.0.2.0/24"])

    def test_ipv6_policy(self):
        config = self.render(dev_edge=["fd00:1::/64"], stage_edge=["fd00:2::/64"],
                             dev_allow=["2001:db8:1::/64"], stage_allow=["2001:db8:2::/64"])
        self.assertIn("remote_ip fd00:1::/64 fd00:2::/64", config)

    def test_live_vps_adapter_preserves_existing_sites(self):
        self.assertEqual(LIVE_VPS_FIXTURE_HASH, ingress.LIVE_VPS_CADDYFILE_SHA256)
        live_vps_config = ingress.read_production_config(LIVE_VPS_FIXTURE)
        config = self.render(production=live_vps_config)

        # Verify production, dev, stage sites are present with correct upstreams.
        self.assertIn("prod.example.test {", config)
        self.assertIn("dev.example.test {", config)
        self.assertIn("stage.example.test {", config)
        # Production site uses the flush_interval block; gazenwagen uses bare reverse_proxy.
        self.assertEqual(config.count("reverse_proxy server:8080 {"), 2)
        self.assertEqual(config.count("reverse_proxy hypercord-dev-upstream:8080"), 1)
        self.assertEqual(config.count("reverse_proxy hypercord-stage-upstream:8080"), 1)

        # Verify gazenwagen site is preserved exactly once with static root and X-Robots-Tag.
        self.assertEqual(config.count("gazenwagen.nexxrt.com {"), 1)
        self.assertIn("root * /srv/gazenwagen-staging/web", config)
        self.assertIn('X-Robots-Tag "noindex, nofollow"', config)
        # Verify the complete gazenwagen site contract, including all backend paths
        # and the static SPA fallback, not merely the site name/upstream.
        gazenwagen_section = ingress._extract_site_block(
            config, "gazenwagen.nexxrt.com {"
        )
        self.assertIn("import strip_server_fingerprint", gazenwagen_section)
        self.assertIn("Strict-Transport-Security", gazenwagen_section)
        self.assertIn("X-Robots-Tag \"noindex, nofollow\"", gazenwagen_section)
        self.assertIn("path /api/* /ws /mcp /healthz /captcha", gazenwagen_section)
        self.assertIn("reverse_proxy server:8080 {", gazenwagen_section)
        self.assertIn("flush_interval -1", gazenwagen_section)
        self.assertIn("root * /srv/gazenwagen-staging/web", gazenwagen_section)
        self.assertIn("try_files {path} /index.html", gazenwagen_section)
        self.assertIn("file_server", gazenwagen_section)

        # Verify the complete orchestrator site contract and both upstreams.
        self.assertEqual(config.count("orch.nexxrt.com {"), 1)
        orch_section = ingress._extract_site_block(config, "orch.nexxrt.com {")
        self.assertIn("import strip_server_fingerprint", orch_section)
        self.assertIn("Strict-Transport-Security", orch_section)
        self.assertIn("path /api/* /health/* /metrics", orch_section)
        self.assertIn("reverse_proxy hyper-orch-api:8080 {", orch_section)
        self.assertIn("flush_interval -1", orch_section)
        self.assertIn("reverse_proxy hyper-orch-web:80", orch_section)

        # Every HTTPS site must deny both application edges before its handlers.
        self.assertEqual(config.count("handle @nonprod_edge"), 5)
        for section in (gazenwagen_section, orch_section):
            self.assertIn("@nonprod_edge remote_ip 192.0.2.0/25 192.0.2.128/25", section)
            self.assertLess(section.index("route {"), section.index("handle @nonprod_edge"))
            self.assertLess(section.index("handle @nonprod_edge"), section.index("handle @backend"))
            self.assertLess(section.index("respond 403"), section.index("handle @backend"))
        self.assertEqual(config.count("handle @team"), 2)

        # Verify production site has header hardening.
        self.assertEqual(config.count("Strict-Transport-Security"), 5)
        self.assertEqual(config.count("Content-Security-Policy"), 3)

    def test_preserved_sites_use_ipv6_edges_and_reject_hostname_collisions(self):
        production = ingress.read_production_config(LIVE_VPS_FIXTURE)
        config = self.render(production=production, dev_edge=["fd00:1::/64"], stage_edge=["fd00:2::/64"])
        for marker in (ingress.GAZENWAGEN_MARKER, ingress.ORCH_MARKER):
            section = ingress._extract_site_block(config, marker)
            self.assertIn("@nonprod_edge remote_ip fd00:1::/64 fd00:2::/64", section)
            host = marker.split()[0]
            for field in ("production_host", "dev_host", "stage_host"):
                with self.subTest(field=field, host=host), self.assertRaises(ValueError):
                    self.render(production=production, **{field: host})

    def test_live_vps_adapter_accepts_crlf_baseline_without_normalizing_hash(self):
        crlf_bytes = LIVE_VPS_FIXTURE.read_bytes().replace(b"\n", b"\r\n")
        crlf_hash = hashlib.sha256(crlf_bytes).hexdigest()
        with TemporaryDirectory() as directory:
            path = Path(directory) / "Caddyfile"
            path.write_bytes(crlf_bytes)
            production = ingress.read_production_config(path)

        self.assertIn("\r\n", production)
        self.assertEqual(crlf_hash, "a9bb0252c600ebed4225405a48ec97d3eee200a8b8c337b2e130373fd8f7eff8")
        config = self.render(production=production)
        self.assertEqual(config, self.render(production=ingress.read_production_config(LIVE_VPS_FIXTURE)))

        self.assertIn("gazenwagen.nexxrt.com {", config)
        self.assertIn("orch.nexxrt.com {", config)
        self.assertNotIn("\r", config)

    def test_live_vps_adapter_rejects_modified_baseline(self):
        live_vps_config = ingress.read_production_config(LIVE_VPS_FIXTURE)
        crlf = live_vps_config.replace("\n", "\r\n")
        for modified in (live_vps_config + " ", crlf + " ",
                         crlf.replace("\r\n", "\n", 1),
                         live_vps_config.replace("\n", "\r\n", 1)):
            with self.subTest(digest=hashlib.sha256(modified.encode()).hexdigest()), self.assertRaises(ValueError):
                self.render(production=modified)


if __name__ == "__main__":
    unittest.main()
