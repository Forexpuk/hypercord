#!/usr/bin/env python3
"""Fail when CodeQL SARIF contains High/Critical security findings."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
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


def _object(value: Any, label: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"Invalid SARIF {label}")
    return value


def _array(value: Any, label: str) -> list[Any]:
    if not isinstance(value, list):
        raise ValueError(f"Invalid SARIF {label}")
    return value


def _index(value: Any, items: list[Any], label: str) -> Any:
    if type(value) is not int or not 0 <= value < len(items):
        raise ValueError(f"Invalid SARIF {label} index")
    return items[value]


def _rule_for_result(result: dict[str, Any], tool: dict[str, Any]) -> dict[str, Any]:
    # CodeQL query packs describe rules in tool.extensions, not necessarily
    # tool.driver. Honor the explicit component and descriptor references.
    ref = _object(result.get("rule", {}), "rule reference")
    component = _object(ref.get("toolComponent", {}), "tool component reference")
    driver = _object(tool.get("driver"), "driver")
    extensions = [_object(x, "extension") for x in _array(tool.get("extensions", []), "extensions")]
    if "index" in component and type(component["index"]) is not int:
        raise ValueError("Invalid SARIF tool component index")
    if "index" in component and component["index"] != -1:
        owner = _index(component["index"], extensions, "tool component")
    elif "name" in component or "guid" in component:
        matches = [x for x in [driver, *extensions] if all(x.get(k) == component[k] for k in ("name", "guid") if k in component)]
        if len(matches) != 1:
            raise ValueError("Unresolvable SARIF tool component")
        owner = matches[0]
    else:
        owner = driver
    for key in ("name", "guid"):
        if key in component and component[key] != owner.get(key):
            raise ValueError("Conflicting SARIF tool component reference")
    if "index" in component and component["index"] == -1 and owner is not driver:
        raise ValueError("Conflicting SARIF driver reference")
    rules = [_object(x, "rule") for x in _array(owner.get("rules", []), "rules")]
    ids = [x for x in (result.get("ruleId"), ref.get("id")) if x is not None]
    if any(not isinstance(x, str) or not x for x in ids) or len(set(ids)) > 1:
        raise ValueError("Conflicting SARIF rule IDs")
    raw_indices = [obj[key] for obj, key in ((result, "ruleIndex"), (ref, "index")) if key in obj]
    if any(type(x) is not int for x in raw_indices):
        raise ValueError("Invalid SARIF rule index")
    indices = [x for x in raw_indices if x != -1]
    if len(set(indices)) > 1:
        raise ValueError("Conflicting SARIF rule indices")
    if indices:
        rule = _index(indices[0], rules, "rule")
    else:
        matches = [x for x in rules if ids and x.get("id") == ids[0]]
        if len(matches) != 1:
            raise ValueError("Unresolvable SARIF rule")
        rule = matches[0]
    if not isinstance(rule.get("id"), str) or not rule["id"] or (ids and rule["id"] != ids[0]):
        raise ValueError("Conflicting SARIF rule reference")
    if "guid" in ref and ref["guid"] != rule.get("guid"):
        raise ValueError("Conflicting SARIF rule GUID")
    return rule


def _security_severity(rule: dict[str, Any]) -> float | None:
    properties = _object(rule.get("properties", {}), "rule properties")
    tags = _array(properties.get("tags", []), "rule tags")
    if "security-severity" not in properties:
        if "security" in tags:
            raise ValueError("Missing severity for SARIF security rule")
        return None
    value = properties["security-severity"]
    if isinstance(value, bool) or value is None:
        raise ValueError("Invalid SARIF security severity")
    try:
        severity = float(value)
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError("Invalid SARIF security severity") from error
    if not math.isfinite(severity) or not 0 <= severity <= 10:
        raise ValueError("Invalid SARIF security severity")
    return severity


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
    if document.get("version") != "2.1.0":
        raise ValueError("Unsupported SARIF version")
    runs = _array(document.get("runs"), "runs")
    if not runs:
        raise ValueError("Empty SARIF run list")
    for run in runs:
        run = _object(run, "run")
        tool = _object(run.get("tool"), "tool")
        _object(tool.get("driver"), "driver")
        for result in _array(run.get("results"), "results"):
            result = _object(result, "result")
            rule = _rule_for_result(result, tool)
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


def _unique_json_object(items: list[tuple[str, Any]]) -> dict[str, Any]:
    result = {}
    for key, value in items:
        if key in result:
            raise ValueError("Duplicate SARIF JSON key")
        result[key] = value
    return result


def read_sarif(path: Path) -> dict[str, Any]:
    try:
        document = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=_unique_json_object)
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise ValueError(f"Cannot read SARIF file {path}") from error
    return _object(document, "document")


CODEQL_REPORTS = {"go": "go.sarif", "javascript-typescript": "javascript.sarif",
                  "java-kotlin": "java.sarif", "csharp": "csharp.sarif"}


IDENTITY_FIELDS = ("source_sha", "source_tree", "workflow_sha", "workflow_tree", "run_id", "attempt")


def require_codeql_set(root: Path, release_attempt: str | None = None, *,
                       release_identity: dict[str, str] | None = None) -> list[Path]:
    """Require exactly one successfully completed report for each expected language."""
    if release_attempt is not None and not re.fullmatch(r"[1-9][0-9]{0,18}", release_attempt):
        raise ValueError("Invalid CodeQL release attempt")
    if release_attempt is not None:
        if (not isinstance(release_identity, dict) or set(release_identity) != set(IDENTITY_FIELDS)
                or any(not isinstance(value, str) for value in release_identity.values())
                or any(not re.fullmatch(r"[0-9a-f]{40}", release_identity[key]) for key in IDENTITY_FIELDS[:4])
                or not re.fullmatch(r"[1-9][0-9]{0,18}", release_identity["run_id"])
                or release_identity["attempt"] != release_attempt):
            raise ValueError("Missing or invalid CodeQL release identity")
    elif release_identity is not None:
        raise ValueError("CodeQL release identity requires an attempt")
    suffix = f"-attempt-{release_attempt}" if release_attempt is not None else ""
    expected = {root / f"codeql-{lang}-sarif{suffix}" / name: lang for lang, name in CODEQL_REPORTS.items()}
    if not root.is_dir() or root.is_symlink():
        raise ValueError("Missing CodeQL report directory")
    entries = list(root.rglob("*"))
    if any(path.is_symlink() or not (path.is_file() or path.is_dir()) for path in entries):
        raise ValueError("Unexpected entry in CodeQL report set")
    expected_files = set(expected)
    if release_identity is not None:
        expected_files.update(path.parent / "source-identity.json" for path in expected)
    if set(path for path in entries if path.is_file()) != expected_files:
        raise ValueError("Incomplete or unexpected CodeQL report set")
    if set(path for path in entries if path.is_dir()) != {path.parent for path in expected}:
        raise ValueError("Unexpected CodeQL report directory")
    for path, lang in expected.items():
        if release_identity is not None:
            sidecar = read_sarif(path.parent / "source-identity.json")
            with path.open("rb") as stream:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            expected_record = dict(release_identity, schema=1, language=lang,
                                   report=path.name, sha256=digest)
            if type(sidecar.get("schema")) is not int or sidecar != expected_record:
                raise ValueError("CodeQL report source identity or digest mismatch")
        doc = read_sarif(path)
        runs = _array(doc.get("runs"), "runs")
        if len(runs) != 1:
            raise ValueError("Expected exactly one CodeQL run per language")
        run = _object(runs[0], "run")
        tool = _object(run.get("tool"), "tool")
        driver = _object(tool.get("driver"), "driver")
        automation = _object(run.get("automationDetails"), "automation details")
        invocations = _array(run.get("invocations"), "invocations")
        if (driver.get("name") != "CodeQL" or automation.get("id") != f"/language:{lang}/"
                or not invocations or any(_object(x, "invocation").get("executionSuccessful") is not True for x in invocations)):
            raise ValueError("Unsuccessful or mismatched CodeQL report")
    return sorted(expected)


def load_findings(paths: Iterable[Path], threshold: float = 7.0) -> list[Finding]:
    findings: list[Finding] = []
    for path in paths:
        findings.extend(findings_from_sarif(read_sarif(path), threshold))
    return findings


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sarif_path", type=Path, help="SARIF file or directory containing CodeQL SARIF files")
    parser.add_argument("--threshold", type=float, default=7.0, help="Minimum security-severity to fail (default: 7.0)")
    parser.add_argument("--require-codeql-set", action="store_true", help="Require all four complete CodeQL language reports")
    parser.add_argument("--release-attempt", help="Require attempt-qualified CodeQL artifacts for a release")
    parser.add_argument("--source-sha")
    parser.add_argument("--source-tree")
    parser.add_argument("--workflow-sha")
    parser.add_argument("--workflow-tree")
    parser.add_argument("--run-id")
    parser.add_argument("--summary-only", action="store_true", help="Keep detailed findings in the SARIF artifact, not console logs")
    args = parser.parse_args(argv)
    if args.release_attempt is not None and not args.require_codeql_set:
        parser.error("--release-attempt requires --require-codeql-set")

    identity = dict(source_sha=args.source_sha, source_tree=args.source_tree,
                    workflow_sha=args.workflow_sha, workflow_tree=args.workflow_tree,
                    run_id=args.run_id, attempt=args.release_attempt)
    if args.release_attempt is None:
        if any(value is not None for value in identity.values()):
            parser.error("Release identity requires --release-attempt")
        identity = None

    if not math.isfinite(args.threshold) or not 0 <= args.threshold <= 10:
        parser.error("--threshold must be between zero and ten")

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
        if args.require_codeql_set:
            paths = require_codeql_set(args.sarif_path, args.release_attempt, release_identity=identity)
        findings = load_findings(paths, args.threshold)
    except ValueError as error:
        print(f"ERROR: {error}", file=sys.stderr)
        return 2

    if findings:
        print(f"CodeQL security gate failed: {len(findings)} High/Critical finding(s), threshold={args.threshold:.1f}")
        if not args.summary_only:
            for finding in sorted(findings, key=lambda item: item.severity, reverse=True):
                print(f"[{finding.severity:.1f}] {finding.rule_id} at {finding.location}: {finding.message}")
        return 1

    print(f"CodeQL security gate passed: {len(paths)} SARIF file(s), no findings at or above severity {args.threshold:.1f}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
