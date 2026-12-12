#!/usr/bin/env python3
"""Reconcile installed APK package metadata with a Trivy image report.

This records source provenance leads, not corresponding source or legal clearance.
"""
import argparse
import json
import re
from pathlib import Path


FIELDS = {"P", "V", "A", "o", "L", "c"}
ARCH = {"amd64": "x86_64", "arm64": "aarch64"}


def installed_records(text):
    records = {}
    fields = {}
    for line in text.splitlines() + [""]:
        if not line:
            if fields:
                if not all(fields.get(k) for k in ("P", "V", "A")):
                    raise ValueError("incomplete installed package record")
                key = tuple(fields[k] for k in ("P", "V", "A"))
                if key in records:
                    raise ValueError(f"duplicate installed package: {key}")
                records[key] = fields
                fields = {}
            continue
        key, sep, value = line.partition(":")
        if sep and key in FIELDS:
            if key in fields:
                raise ValueError(f"duplicate metadata field {key}")
            fields[key] = value
    if not records:
        raise ValueError("empty installed database")
    return records


def inventory(report, database, architecture, expected_image_id):
    meta = report["Metadata"]
    if meta["ImageConfig"]["architecture"] != architecture:
        raise ValueError("image architecture mismatch")
    image_id = meta["ImageID"]
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", image_id):
        raise ValueError("missing or malformed image ID")
    if image_id != expected_image_id:
        raise ValueError("scanner and inspected image IDs differ")
    alpine = [r for r in report["Results"] if r.get("Type") == "alpine" and r.get("Class") == "os-pkgs"]
    if len(alpine) != 1 or not alpine[0].get("Packages"):
        raise ValueError("expected one nonempty Alpine package result")
    records = installed_records(database)
    packages = []
    seen = set()
    for p in alpine[0]["Packages"]:
        key = (p["Name"], p["Version"], p["Arch"])
        if key in seen or key not in records:
            raise ValueError(f"duplicate or unmatched scanned package: {key}")
        if key[2] not in (ARCH[architecture], "noarch"):
            raise ValueError(f"unexpected package architecture: {key}")
        seen.add(key)
        db = records[key]
        if db.get("o") and p.get("SrcName") and db["o"] != p["SrcName"]:
            raise ValueError(f"source origin mismatch: {key}")
        commit = db.get("c")
        if not re.fullmatch(r"[0-9a-f]{40}", commit or ""):
            commit = None
        packages.append({
            "name": key[0], "version": key[1], "architecture": key[2],
            "origin": db.get("o") or p.get("SrcName"),
            "source_version": p.get("SrcVersion"),
            "declared_license_expression": db.get("L"),
            "scanner_licenses": sorted(p.get("Licenses") or []),
            "aports_commit": commit,
            "aports_commit_url": f"https://gitlab.alpinelinux.org/alpine/aports/-/commit/{commit}" if commit else None,
            "source_review_required": True,
        })
    if seen != set(records):
        raise ValueError("installed database and scan package sets differ")
    return {
        "schema_version": 1,
        "image": report.get("ArtifactName"), "image_id": image_id,
        "architecture": architecture, "os": meta.get("OS"),
        "status": "inventory_only_not_corresponding_source",
        "packages": sorted(packages, key=lambda p: (p["name"], p["version"], p["architecture"])),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", type=Path, required=True)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--architecture", choices=tuple(ARCH), required=True)
    parser.add_argument("--image-id", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    result = inventory(json.loads(args.report.read_text(encoding="utf-8")),
                       args.database.read_text(encoding="utf-8"), args.architecture, args.image_id)
    args.out.write_text(json.dumps(result, indent=2, sort_keys=True) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
