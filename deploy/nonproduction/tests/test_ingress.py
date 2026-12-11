import importlib.util
from pathlib import Path
import unittest

MODULE = Path(__file__).resolve().parents[1] / "render-ingress.py"
spec = importlib.util.spec_from_file_location("render_ingress", MODULE)
ingress = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ingress)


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


if __name__ == "__main__":
    unittest.main()
