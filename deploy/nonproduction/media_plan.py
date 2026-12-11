#!/usr/bin/env python3
"""Validate a non-secret single-host media port inventory; never change a host."""
import argparse
import ipaddress
import json
from pathlib import Path
import re
import sys

CONTOURS = ("development", "staging", "production")
FIELDS = {"turn_host", "turn_realm", "turn_port", "turn_tls_port",
          "relay_min", "relay_max", "sfu_udp_port", "sfu_tcp_port"}
HOST_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", re.ASCII)


def exact_keys(obj, expected, label):
    if not isinstance(obj, dict) or set(obj) != set(expected):
        raise ValueError(f"{label}: expected exactly {', '.join(sorted(expected))}")


def dns_name(value, label):
    if (not isinstance(value, str) or len(value) > 253
            or "." not in value or not all(HOST_LABEL.fullmatch(x) for x in value.split("."))):
        raise ValueError(f"{label}: expected a canonical DNS hostname")
    try:
        ipaddress.ip_address(value)
    except ValueError:
        return
    raise ValueError(f"{label}: IP literals are not hostnames")


def port(value, label, minimum=1024):
    if type(value) is not int or not minimum <= value <= 65535:
        raise ValueError(f"{label}: expected an integer port in {minimum}..65535")
    return value


def validate(plan):
    exact_keys(plan, {"environments", "reserved"}, "inventory")
    envs = plan["environments"]
    exact_keys(envs, CONTOURS, "environments")
    if not isinstance(plan["reserved"], list):
        raise ValueError("reserved: expected an array of non-media port intervals")
    intervals = []
    hosts, realms = set(), set()
    for name in CONTOURS:
        env = envs[name]
        exact_keys(env, FIELDS, name)
        for key, seen in (("turn_host", hosts), ("turn_realm", realms)):
            value = env[key]
            dns_name(value, f"{name}.{key}")
            if value in seen:
                raise ValueError(f"{name}.{key}: shared TURN identity")
            seen.add(value)
        for key in FIELDS - {"turn_host", "turn_realm"}:
            port(env[key], f"{name}.{key}")
        lo, hi = env["relay_min"], env["relay_max"]
        if hi < lo:
            raise ValueError(f"{name}: reversed relay range")
        intervals.append((lo, hi, f"{name}.relay"))
        for key in ("turn_port", "turn_tls_port"):
            value = env[key]
            intervals.append((value, value, f"{name}.{key}"))
        # TCP and UDP mux may intentionally share a number within one contour.
        # Reserve all other port numbers across both protocols conservatively.
        for value in sorted({env["sfu_udp_port"], env["sfu_tcp_port"]}):
            intervals.append((value, value, f"{name}.sfu"))
    for i, item in enumerate(plan["reserved"]):
        label = f"reserved[{i}]"
        exact_keys(item, {"first", "last"}, label)
        lo = port(item["first"], f"{label}.first", minimum=1)
        hi = port(item["last"], f"{label}.last", minimum=1)
        if hi < lo:
            raise ValueError(f"{label}: reversed interval")
        intervals.append((lo, hi, label))
    intervals.sort()
    for previous, current in zip(intervals, intervals[1:]):
        if current[0] <= previous[1]:
            raise ValueError(f"Port overlap: {previous[2]} and {current[2]}")
    return plan


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key}")
        result[key] = value
    return result


def load(path):
    return validate(json.loads(Path(path).read_text(encoding="utf-8"),
                               object_pairs_hook=unique_object))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inventory", type=Path)
    args = parser.parse_args()
    try:
        load(args.inventory)
    except (OSError, ValueError) as error:
        print(f"Invalid media inventory: {error}", file=sys.stderr)
        return 2
    print("Valid media inventory; actual host availability and firewall remain unverified.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
