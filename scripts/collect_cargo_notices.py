"""Collect notices for the target-filtered Cargo resolution, not a link map."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import tomllib

NOTICE = re.compile(r"^(licen[cs]e|copying|unlicense|notice|copyright|authors|patents|third[_-]?party)(?:$|[._-])", re.I)


def load_supplements(directory, lock_path):
    """Load reviewed upstream notices bound to immutable Cargo package inputs."""
    directory = directory.resolve(strict=True)
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 1 or not isinstance(manifest.get("packages"), list):
        raise ValueError("unsupported Cargo notice supplement manifest")
    with lock_path.open("rb") as handle:
        lock = tomllib.load(handle)
    locked = {(p["name"], p["version"], p.get("source")): p.get("checksum") for p in lock["package"]}
    supplements = {}
    for record in manifest["packages"]:
        key = (record["name"], record["version"], record["source"])
        checksum = record["crate_sha256"]
        if key in supplements or not re.fullmatch(r"[a-f0-9]{64}", checksum) or locked.get(key) != checksum:
            raise ValueError(f"duplicate or stale Cargo notice supplement: {key}")
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", record["repository"]) or not re.fullmatch(r"[a-f0-9]{40}", record["revision"]):
            raise ValueError(f"invalid upstream provenance: {key}")
        files = []
        seen_paths = set()
        for entry in record["files"]:
            relative = Path(entry["path"])
            if relative.is_absolute() or ".." in relative.parts or relative in seen_paths:
                raise ValueError(f"invalid supplement notice path: {relative}")
            seen_paths.add(relative)
            path = directory / relative
            if path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(directory):
                raise ValueError(f"unsafe supplement notice path: {relative}")
            data = path.read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
            if not data.strip() or digest != entry["sha256"] or blob != entry["git_blob"]:
                raise ValueError(f"supplement notice checksum mismatch: {relative}")
            upstream = Path(entry["upstream_path"])
            if upstream.is_absolute() or ".." in upstream.parts or not upstream.parts:
                raise ValueError(f"invalid upstream notice path: {upstream}")
            url = f"https://github.com/{record['repository']}/blob/{record['revision']}/{upstream.as_posix()}"
            files.append(({"path": "upstream/" + relative.as_posix(), "sha256": digest,
                           "git_blob": blob, "source_url": url, "origin": "reviewed_upstream"}, data))
        if not files:
            raise ValueError(f"empty Cargo notice supplement: {key}")
        supplements[key] = (record, files)
    return supplements


def collect(metadata, supplements=None):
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
        supplement = (supplements or {}).get((p["name"], p["version"], p["source"]))
        if supplement is not None:
            provenance, upstream_files = supplement
            vcs_path = directory / ".cargo_vcs_info.json"
            if vcs_path.is_symlink() or not vcs_path.is_file() or not vcs_path.resolve().is_relative_to(directory):
                raise ValueError(f"missing or unsafe crate VCS metadata: {key}")
            vcs = json.loads(vcs_path.read_text(encoding="utf-8"))
            if vcs.get("git", {}).get("sha1") != provenance["revision"] or vcs.get("path_in_vcs") != provenance["path_in_vcs"] or vcs.get("git", {}).get("dirty"):
                raise ValueError(f"crate VCS provenance mismatch: {key}")
            for entry, data in upstream_files:
                files.append(entry)
                chunks.extend([f"\n===== {p['name']} {p['version']} / {entry['source_url']} =====\n".encode(), data, b"\n"])
        records.append({"name": p["name"], "version": p["version"], "source": p["source"],
                        "license": p.get("license"), "files": files,
                        "missing_notice": not bool(files), "review_required": True})
    if not records:
        raise ValueError("no resolved third-party crates")
    report = {"status": "candidate_inventory_not_legal_clearance", "packages": records}
    header = b"HyperCord Rust dependency notices\nTarget-filtered Cargo resolution; includes build/test candidates, not an actual link map.\nThird-party terms are independent of the HyperCord project licence. Supplemental upstream texts are identified by their source URLs. Missing notices and other obligations require review.\n"
    return report, header + b"".join(chunks)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--metadata", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--supplements", type=Path)
    parser.add_argument("--lock", type=Path)
    args = parser.parse_args()
    if (args.supplements is None) != (args.lock is None):
        parser.error("--supplements and --lock must be supplied together")
    supplements = load_supplements(args.supplements, args.lock) if args.supplements else None
    report, notices = collect(json.loads(args.metadata.read_text(encoding="utf-8")), supplements)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "CARGO_LICENSE_INVENTORY.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    (args.out / "RUST_THIRD_PARTY_NOTICES.txt").write_bytes(notices)


if __name__ == "__main__":
    main()
