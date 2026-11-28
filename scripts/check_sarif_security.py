#!/usr/bin/env python3
"""Fail when CodeQL SARIF contains High/Critical security findings."""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable


@dataclass(frozen=True)
class Finding:
    severity: float
    rule_id: str
    message: str
    location: str


def _rule_for_result(result: dict[str, Any], rules: list[dict[str, Any]]) -> dict[str, Any] | None:
    rule_index = result.get("ruleIndex")
    if isinstance(rule_index, int) and 0 <= rule_index < len(rules):
        return rules[rule_index]

    rule_id = result.get("ruleId")
    if isinstance(rule_id, str):
        for rule in rules:
            if rule.get("id") == rule_id:
                return rule
    return None


def _security_severity(rule: dict[str, Any]) -> float | None:
    value = rule.get("properties", {}).get("security-severity")
    if isinstance(value, bool) or value is None:
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _location_for_result(result: dict[str, Any]) -> str:
    locations = result.get("locations") or []
    if not locations:
        return "<location unavailable>"
    physical = locations[0].get("physicalLocation") or {}
    artifact = physical.get("artifactLocation") or {}
    uri = artifact.get("uri") or "<file unavailable>"
    region = physical.get("region") or {}
    line = region.get("startLine")
    return f"{uri}:{line}" if line is not None else str(uri)


def findings_from_sarif(document: dict[str, Any], threshold: float = 7.0) -> list[Finding]:
    findings: list[Finding] = []
    for run in document.get("runs") or []:
        driver = ((run.get("tool") or {}).get("driver") or {})
        rules = driver.get("rules") or []
        for result in run.get("results") or []:
            rule = _rule_for_result(result, rules)
            if rule is None:
                continue
            severity = _security_severity(rule)
            if severity is None or severity < threshold:
                continue
            message = result.get("message") or {}
            text = message.get("text") or message.get("markdown") or "No message supplied"
            findings.append(
                Finding(
                    severity=severity,
                    rule_id=str(result.get("ruleId") or rule.get("id") or "unknown-rule"),
                    message=str(text).replace("\n", " "),
                    location=_location_for_result(result),
                )
            )
    return findings


def load_findings(paths: Iterable[Path], threshold: float = 7.0) -> list[Finding]:
    findings: list[Finding] = []
    for path in paths:
        try:
            document = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            raise ValueError(f"Cannot read SARIF file {path}: {error}") from error
        if not isinstance(document, dict) or not isinstance(document.get("runs"), list):
            raise ValueError(f"Invalid SARIF document: {path}")
        findings.extend(findings_from_sarif(document, threshold))
    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sarif_path", type=Path, help="SARIF file or directory containing CodeQL SARIF files")
    parser.add_argument("--threshold", type=float, default=7.0, help="Minimum security-severity to fail (default: 7.0)")
    args = parser.parse_args(argv)

    if args.threshold < 0:
        parser.error("--threshold must be non-negative")

    if args.sarif_path.is_file():
        paths = [args.sarif_path] if args.sarif_path.suffix.lower() == ".sarif" else []
    elif args.sarif_path.is_dir():
        paths = sorted(args.sarif_path.rglob("*.sarif"))
    else:
        paths = []

    if not paths:
        print(f"ERROR: no SARIF files found under {args.sarif_path}", file=sys.stderr)
        return 2

    try:
        findings = load_findings(paths, args.threshold)
    except ValueError as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2

    if findings:
        print(f"CodeQL security gate failed: {len(findings)} High/Critical finding(s), threshold={args.threshold:.1f}")
        for finding in sorted(findings, key=lambda item: item.severity, reverse=True):
            print(f"[{finding.severity:.1f}] {finding.rule_id} at {finding.location}: {finding.message}")
        return 1

    print(f"CodeQL security gate passed: {len(paths)} SARIF file(s), no findings at or above severity {args.threshold:.1f}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
