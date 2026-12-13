import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

DEPLOY = Path(__file__).resolve().parents[2]
NONPROD = DEPLOY / "nonproduction"


class ComposeMediaTests(unittest.TestCase):
    def test_lab_only_media_contract(self):
        plan = json.loads((NONPROD / "tests/fixtures/media-plan.json").read_text())
        production = (DEPLOY / "docker-compose.yml").read_text()
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            (root / "app.env").write_text("MCP_ENABLED=false\n")
            (root / "turn.conf").touch()
            (root / "tls").mkdir()
            for contour in ("development", "staging"):
                with self.subTest(contour=contour):
                    item = plan["environments"][contour]
                    env = dict(os.environ, NONPROD_IMAGE="hypercord:ci",
                               NONPROD_ENV_FILE=str(root / "app.env"),
                               NONPROD_UPSTREAM=f"hypercord-{contour}-upstream",
                               NONPROD_EDGE_NETWORK=f"{contour}-edge",
                               NONPROD_CPU_LIMIT="0.5", NONPROD_MEMORY_LIMIT="256m",
                               NONPROD_TURN_CONFIG=str(root / "turn.conf"),
                               NONPROD_TURN_TLS_DIR=str(root / "tls"),
                               **{f"NONPROD_{key.upper()}": str(item[key])
                                  for key in ("turn_host", "turn_port", "turn_tls_port",
                                              "sfu_udp_port", "sfu_tcp_port")})
                    result = json.loads(subprocess.check_output(
                        ["docker", "compose", "--env-file", "/dev/null", "-p", "media-lab-validation",
                         "-f", str(NONPROD / "compose.vps.yml"),
                         "-f", str(NONPROD / "compose.media-lab.yml"),
                         "config", "--format", "json"], env=env))
                    app = result["services"]["nonprod-app"]
                    turn = result["services"]["nonprod-turn"]
                    self.assertIn(f"image: {turn['image']}", production)
                    self.assertEqual(turn["pull_policy"], "never")
                    for service in (app, turn):
                        self.assertFalse(service.get("ports"))
                        self.assertNotEqual(service.get("network_mode"), "host")
                        self.assertIs(service["read_only"], True)
                    self.assertEqual(set(app["networks"]), {"edge", "media_lab"})
                    self.assertEqual(set(turn["networks"]), {"media_lab"})
                    self.assertIs(result["networks"]["media_lab"]["internal"], True)
                    self.assertEqual(app["environment"]["SFU_NAT_1TO1_IP"], "off")
                    for key in ("turn_host", "turn_port", "turn_tls_port",
                                "sfu_udp_port", "sfu_tcp_port"):
                        self.assertEqual(app["environment"][key.upper()], str(item[key]))
                    self.assertEqual(turn["networks"]["media_lab"]["aliases"], [item["turn_host"]])
                    self.assertNotIn("TURN_SECRET", turn.get("environment", {}))
                    self.assertEqual({v["target"] for v in turn["volumes"]},
                                     {"/etc/coturn/turnserver.conf", "/qa/tls"})
                    self.assertTrue(all(v["read_only"] for v in turn["volumes"]))


if __name__ == "__main__":
    unittest.main()
