#!/usr/bin/env python3
"""Render a reviewed, direct-ingress Caddy configuration without changing a host."""
import argparse
import ipaddress
from pathlib import Path
import re
import sys

TEMPLATE = Path(__file__).resolve().parents[1] / "Caddyfile"
SITE = "{$DOMAIN} {"
PROXY = """    reverse_proxy server:8080 {
        flush_interval -1
    }
"""


def hostname(value):
    if len(value) > 253 or not re.fullmatch(
        r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+"
        r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", value, re.ASCII
    ):
        raise ValueError("Expected a canonical lower-case DNS hostname")
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return value
    raise ValueError("IP literals are not site hostnames")


def networks(values):
    result = []
    for value in values:
        if "/" not in value:
            raise ValueError("Explicit CIDR prefixes are required")
        net = ipaddress.ip_network(value, strict=True)
        if net.prefixlen == 0:
            raise ValueError("An unrestricted CIDR is not permitted")
        if net not in result:
            result.append(net)
    if not result:
        raise ValueError("At least one CIDR is required")
    return result


def overlaps(first, second):
    return any(a.version == b.version and a.overlaps(b)
               for a in first for b in second)


def ip_match(entries):
    return " ".join(str(entry) for entry in entries)


def render(template, production, production_host, dev_host, stage_host,
           dev_allow, stage_allow, dev_edge, stage_edge):
    # A custom installed production config requires a separate reviewed adapter.
    # Do not silently drop site blocks, global options or local hardening.
    if production != template:
        raise ValueError("Installed production Caddyfile differs from the reviewed template")
    if template.count(SITE) != 1 or template.count(PROXY) != 1:
        raise ValueError("Reviewed production template structure changed")
    hosts = [hostname(value) for value in (production_host, dev_host, stage_host)]
    if len(set(hosts)) != 3:
        raise ValueError("Production, development and staging hostnames must differ")
    dev_nets, stage_nets = networks(dev_edge), networks(stage_edge)
    if overlaps(dev_nets, stage_nets):
        raise ValueError("Development and staging edge networks overlap")
    edges = dev_nets + stage_nets
    allows = [networks(dev_allow), networks(stage_allow)]
    if any(overlaps(allowed, edges) for allowed in allows):
        raise ValueError("A team allowlist overlaps an application edge network")

    def route(upstream, allowed=None):
        lines = [
            "    route {",
            f"        @nonprod_edge remote_ip {ip_match(edges)}",
            "        handle @nonprod_edge {",
            "            respond 403",
            "        }",
        ]
        if allowed is not None:
            lines.append(f"        @team remote_ip {ip_match(allowed)}")
        selector = " @team" if allowed is not None else ""
        lines.extend([
            f"        handle{selector} {{",
            f"            reverse_proxy {upstream}:8080 {{",
            "                flush_interval -1",
            "            }",
            "        }",
        ])
        if allowed is not None:
            lines.extend(["        handle {", "            respond 403", "        }"])
        lines.append("    }")
        return "\n".join(lines) + "\n"

    # Keep the actual production hostname, upstream and TLS/header policy.
    result = [production.replace(SITE, f"{hosts[0]} {{").replace(PROXY, route("server"))]
    for host, upstream, allowed in zip(
        hosts[1:], ("hypercord-dev-upstream", "hypercord-stage-upstream"), allows
    ):
        result.append(template.replace(SITE, f"{host} {{").replace(PROXY, route(upstream, allowed)))
    return "\n".join(part.rstrip() for part in result) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--production-config", type=Path, required=True)
    parser.add_argument("--production-host", required=True)
    parser.add_argument("--dev-host", required=True)
    parser.add_argument("--stage-host", required=True)
    for name in ("dev-allow", "stage-allow", "dev-edge", "stage-edge"):
        parser.add_argument("--" + name, action="append", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        config = render(TEMPLATE.read_text(), args.production_config.read_text(),
                        args.production_host, args.dev_host, args.stage_host,
                        args.dev_allow, args.stage_allow, args.dev_edge, args.stage_edge)
        with args.output.open("x", encoding="utf-8") as output:
            output.write(config)
    except (OSError, ValueError) as error:
        print(f"Cannot render ingress: {error}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
