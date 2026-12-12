import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

DEPLOY = Path(__file__).resolve().parents[2]


class ComposeIngressTests(unittest.TestCase):
    def test_overlay_preserves_production(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            deploy = root / "deploy"
            deploy.mkdir()
            for filename in ("docker-compose.yml", "Caddyfile"):
                shutil.copyfile(DEPLOY / filename, deploy / filename)
            envfile = root / ".env"
            envfile.write_text("DOMAIN=prod.localhost\nHYPERCORD_IMAGE=hypercord:ci\n")
            generated = root / "generated.Caddyfile"
            generated.write_text("prod.localhost { respond 200 }\n")
            env = dict(os.environ, NONPROD_CADDY_CONFIG=str(generated))
            args = ["docker", "compose", "--env-file", str(envfile),
                    "-p", "hc-overlay-validation", "-f", str(deploy / "docker-compose.yml")]

            def config(*extra):
                return json.loads(subprocess.check_output(
                    args + list(extra) + ["config", "--format", "json"], env=env
                ))

            base = config()
            result = config("-f", str(DEPLOY / "nonproduction/compose.ingress.yml"))
            services = result["services"]
            self.assertEqual(services["server"], base["services"]["server"])
            self.assertEqual(services["coturn"], base["services"]["coturn"])
            self.assertEqual(result["volumes"], base["volumes"])
            self.assertEqual(set(services["caddy"]["networks"]),
                             {"default", "hc_dev_edge", "hc_stage_edge"})
            self.assertEqual(services["caddy"]["networks"]["default"]["gw_priority"], 1)
            for name in ("dev", "stage"):
                net = result["networks"][f"hc_{name}_edge"]
                self.assertIs(net["external"], True)
                self.assertEqual(net["name"], f"hypercord-{name}_edge")
            mounts = [v for v in services["caddy"]["volumes"]
                      if v["target"] == "/etc/caddy/Caddyfile"]
            self.assertEqual(len(mounts), 1)
            self.assertEqual(mounts[0]["source"], str(generated))
            self.assertIs(mounts[0]["read_only"], True)
            # Other Caddy settings (including ports, hardening, TLS volumes)
            # must not be changed by adding DEV/STAGE routes.
            for field, value in base["services"]["caddy"].items():
                if field not in ("networks", "volumes"):
                    self.assertEqual(services["caddy"][field], value, field)
            def other_mounts(service):
                return [v for v in service["volumes"] if v["target"] != "/etc/caddy/Caddyfile"]
            self.assertEqual(other_mounts(services["caddy"]),
                             other_mounts(base["services"]["caddy"]))


if __name__ == "__main__":
    unittest.main()
