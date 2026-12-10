#!/usr/bin/env python3
"""Fail a ZAP passive baseline report on High-risk alerts; keep Medium reviewable."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def high_risk_alerts(report: object) -> list[dict[str, object]]:
    if not isinstance(report, dict) or not isinstance(report.get("site"), list) or not report["site"]:
        raise ValueError("ZAP report must contain at least one site")
    found: list[dict[str, object]] = []
    for site in report["site"]:
        if not isinstance(site, dict) or not isinstance(site.get("alerts"), list):
            raise ValueError("ZAP site entry must contain an alerts array")
        for alert in site["alerts"]:
            if not isinstance(alert, dict):
                raise ValueError("ZAP alert entry must be an object")
            raw_risk = alert.get("riskcode")
            if isinstance(raw_risk, bool) or str(raw_risk) not in {"0", "1", "2", "3"}:
                raise ValueError("ZAP alert has a missing or invalid riskcode")
            if str(raw_risk) == "3":
                found.append(alert)
    return found


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("report", type=Path)
    args = parser.parse_args()
    try:
        data = json.loads(args.report.read_text(encoding="utf-8"))
        alerts = high_risk_alerts(data)
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError) as exc:
        print(f"ZAP report validation failed: {exc}", file=sys.stderr)
        return 2
    for alert in alerts:
        name = str(alert.get("alert", "Unspecified alert"))
        plugin = str(alert.get("pluginid", "unknown"))
        print(f"HIGH: {name} (rule {plugin})", file=sys.stderr)
    if alerts:
        print(f"ZAP found {len(alerts)} High-risk alert(s).", file=sys.stderr)
        return 1
    print("ZAP baseline gate: no High-risk alerts.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
