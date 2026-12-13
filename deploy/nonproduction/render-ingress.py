#!/usr/bin/env python3
"""Render a reviewed, direct-ingress Caddy configuration without changing a host."""
import argparse
import hashlib
import ipaddress
from pathlib import Path
import re
import sys

TEMPLATE = Path(__file__).resolve().parents[1] / "Caddyfile"
SITE = "{$DOMAIN} {"
# Exact previously reviewed stock production template, before header hardening.
# Reject every other customized installed configuration.
LEGACY_TEMPLATE_SHA256 = "052b91ddf2910293c6e156bd4b72e4f6746a5832ae29710cdebe2cbd48f45a82"
# Exact live VPS Caddyfile baseline with gazenwagen and orch site blocks.
# Only the two exact byte representations of the reviewed fixture are accepted.
# Mixed line endings and all other drift fail closed.
LIVE_VPS_CADDYFILE_SHA256 = "4a53188681caf1c33199f9d1bb76c30116f7e4499445c44f50d50bb97186323b"
LIVE_VPS_CADDYFILE_CRLF_SHA256 = "a9bb0252c600ebed4225405a48ec97d3eee200a8b8c337b2e130373fd8f7eff8"
PROXY = """    reverse_proxy server:8080 {
        flush_interval -1
    }
"""
GAZENWAGEN_MARKER = "gazenwagen.nexxrt.com {"
ORCH_MARKER = "orch.nexxrt.com {"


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
    production_hash = hashlib.sha256(production.encode("utf-8")).hexdigest()
    is_live_vps = production_hash in (LIVE_VPS_CADDYFILE_SHA256, LIVE_VPS_CADDYFILE_CRLF_SHA256)
    is_legacy = production_hash == LEGACY_TEMPLATE_SHA256
    if production != template and not is_live_vps and not is_legacy:
        raise ValueError("Installed production Caddyfile differs from the reviewed template")
    if template.count("\n" + SITE) != 1 or template.count(PROXY) != 1:
        raise ValueError("Reviewed production template structure changed")
    hosts = [hostname(value) for value in (production_host, dev_host, stage_host)]
    if len(set(hosts)) != 3:
        raise ValueError("Production, development and staging hostnames must differ")
    if is_live_vps and set(hosts) & {GAZENWAGEN_MARKER.split()[0], ORCH_MARKER.split()[0]}:
        raise ValueError("Configured hostname collides with a preserved site")
    dev_nets, stage_nets = networks(dev_edge), networks(stage_edge)
    if overlaps(dev_nets, stage_nets):
        raise ValueError("Development and staging edge networks overlap")
    edges = dev_nets + stage_nets
    allows = [networks(dev_allow), networks(stage_allow)]
    if any(overlaps(allowed, edges) for allowed in allows):
        raise ValueError("A team allowlist overlaps an application edge network")

    def edge_guard():
        return [
            "    route {",
            f"        @nonprod_edge remote_ip {ip_match(edges)}",
            "        handle @nonprod_edge {",
            "            respond 403",
            "        }",
        ]

    def route(upstream, allowed=None):
        lines = edge_guard()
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
    preamble, sites = template.split("\n" + SITE, 1)
    sites = SITE + sites
    result = [preamble.rstrip(), sites.replace("{$DOMAIN}", hosts[0]).replace(PROXY, route("server"))]
    for host, upstream, allowed in zip(
        hosts[1:], ("hypercord-dev-upstream", "hypercord-stage-upstream"), allows
    ):
        result.append(sites.replace("{$DOMAIN}", host).replace(PROXY, route(upstream, allowed)))

    # Live VPS adapter: preserve site blocks from the exact verified byte baseline.
    # Normalize CRLF only after hashing, so Windows-style line endings do not
    # change the identity check and the generated Caddyfile remains LF-only.
    if is_live_vps:
        preserved_source = production.replace("\r\n", "\n")
        gazenwagen_block = _extract_site_block(preserved_source, GAZENWAGEN_MARKER)
        orch_block = _extract_site_block(preserved_source, ORCH_MARKER)
        # Verify each expected site marker occurs exactly once and in expected order.
        if preserved_source.count(GAZENWAGEN_MARKER) != 1:
            raise ValueError("Live VPS baseline: gazenwagen site marker count mismatch")
        if preserved_source.count(ORCH_MARKER) != 1:
            raise ValueError("Live VPS baseline: orch site marker count mismatch")
        gazenwagen_pos = preserved_source.index(GAZENWAGEN_MARKER)
        orch_pos = preserved_source.index(ORCH_MARKER)
        if not (gazenwagen_pos < orch_pos):
            raise ValueError("Live VPS baseline: site block order mismatch")
        # Keep the original header policy, then enforce the same edge guard
        # before either original handler. The route preserves handler order.
        for block in (gazenwagen_block, orch_block):
            block = _inject_header_import(block)
            marker = "\n    @backend {"
            if block.count(marker) != 1 or not block.endswith("\n}"):
                raise ValueError("Preserved site handler structure changed")
            preamble, handlers = block.split(marker, 1)
            original_handlers = (marker + handlers).removesuffix("\n}")
            nested = ["    " + line if line else "" for line in original_handlers.splitlines()]
            result.append("\n".join([preamble.rstrip(), *edge_guard(), *nested, "    }", "}"]))

    return "\n".join(part.rstrip() for part in result) + "\n"


def _extract_site_block(config, marker):
    """Extract a complete site block starting with the given marker."""
    start = config.index(marker)
    # Find the matching closing brace for the site block.
    brace_count = 0
    i = start
    while i < len(config):
        if config[i] == '{':
            brace_count += 1
        elif config[i] == '}':
            brace_count -= 1
            if brace_count == 0:
                return config[start:i+1]
        i += 1
    raise ValueError(f"Unclosed site block for {marker}")


def _inject_header_import(block):
    """Insert 'import strip_server_fingerprint' immediately inside the site's opening block."""
    # Find the first '{' and insert after it.
    first_brace = block.index('{')
    return block[:first_brace+1] + "\n    import strip_server_fingerprint" + block[first_brace+1:]


def read_production_config(path):
    """Read exact UTF-8 bytes without universal-newline translation."""
    return path.read_bytes().decode("utf-8")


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
        config = render(TEMPLATE.read_text(), read_production_config(args.production_config),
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
