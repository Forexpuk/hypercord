"""Collect notices for the target-filtered Cargo resolution, not a link map."""
import argparse
import hashlib
import json
from pathlib import Path
import re

NOTICE = re.compile(r"^(licen[cs]e|copying|unlicense|notice|copyright|authors|patents|third[_-]?party)(?:$|[._-])", re.I)


def collect(metadata):
    root = metadata["resolve"]["root"]
    packages = {p["id"]: p for p in metadata["packages"]}
    nodes = {n["id"]: n for n in metadata["resolve"]["nodes"]}
    if root not in nodes or packages[root]["name"] != "hypercord-linux":
        raise ValueError("unexpected workspace root")
    pending, seen = [root], set()
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        pending.extend(nodes[key]["dependencies"])
    records, chunks = [], []
    for key in sorted(seen - {root}, key=lambda k: (packages[k]["name"], packages[k]["version"], k)):
        p = packages[key]
        if not (p.get("source") or "").startswith("registry+"):
            raise ValueError(f"unsupported dependency source: {key}")
        directory = Path(p["manifest_path"]).resolve().parent
        if not directory.is_dir():
            raise ValueError(f"missing crate directory: {key}")
        candidates = set()
        if p.get("license_file"):
            explicit = directory / p["license_file"]
            if not explicit.is_file():
                raise ValueError(f"missing declared license-file: {key}")
            candidates.add(explicit)
        for path in directory.rglob("*"):
            if path.is_dir():
                continue
            rel = path.relative_to(directory)
            if NOTICE.match(path.name) or any(part.lower() in ("licenses", "licences") for part in rel.parts[:-1]):
                candidates.add(path)
        files = []
        for path in sorted(candidates):
            if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(directory):
                raise ValueError(f"unsafe notice path: {key}: {path}")
            data = path.read_bytes()
            if not data.strip():
                raise ValueError(f"empty notice: {key}: {path}")
            rel = path.relative_to(directory).as_posix()
            files.append({"path": rel, "sha256": hashlib.sha256(data).hexdigest()})
            chunks.extend([f"\n===== {p['name']} {p['version']} / {rel} =====\n".encode(), data, b"\n"])
        records.append({"name": p["name"], "version": p["version"], "source": p["source"],
                        "license": p.get("license"), "files": files,
                        "missing_notice": not bool(files), "review_required": True})
    if not records:
        raise ValueError("no resolved third-party crates")
    report = {"status": "candidate_inventory_not_legal_clearance", "packages": records}
    header = b"HyperCord Rust dependency notices\nTarget-filtered Cargo resolution; includes build/test candidates, not an actual link map.\nThird-party terms are independent of HCL. Missing notices and other obligations require review.\n"
    return report, header + b"".join(chunks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metadata", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    report, notices = collect(json.loads(args.metadata.read_text(encoding="utf-8")))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "CARGO_LICENSE_INVENTORY.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    (args.out / "RUST_THIRD_PARTY_NOTICES.txt").write_bytes(notices)


if __name__ == "__main__":
    main()
