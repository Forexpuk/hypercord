"""Collect notices from resolved Android runtime artifacts; verify APK contents."""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import zipfile

NOTICE = re.compile(r"^(licen[cs]e|copying|unlicense|notice|copyright|authors|patents|third[_-]?party|oss_licen[cs]e)(?:$|[._-])", re.I)
FILES = ("ANDROID_LICENSE_INVENTORY.json", "ANDROID_THIRD_PARTY_NOTICES.txt")
MAX_NOTICE = 8 * 1024 * 1024
MAX_JAR = 128 * 1024 * 1024


def archive_notices(archive, prefix="", nested=False):
    seen = set()
    for item in sorted(archive.infolist(), key=lambda i: i.filename):
        if item.is_dir():
            continue
        name = item.filename
        path = PurePosixPath(name)
        if path.is_absolute() or ".." in path.parts or "\\" in name or name in seen:
            raise ValueError(f"unsafe or duplicate archive entry: {name}")
        seen.add(name)
        if NOTICE.match(path.name) or any(p.lower() in ("licenses", "licences") for p in path.parts[:-1]):
            if item.file_size > MAX_NOTICE:
                raise ValueError(f"oversized notice: {name}")
            data = archive.read(item)
            yield prefix + name, data, not bool(data.strip())
        elif nested and (name == "classes.jar" or (name.startswith("libs/") and name.endswith(".jar"))):
            if item.file_size > MAX_JAR:
                raise ValueError(f"oversized embedded JAR: {name}")
            with zipfile.ZipFile(io.BytesIO(archive.read(item))) as jar:
                yield from archive_notices(jar, prefix + name + "!/")


def collect(manifest, lock_text):
    configuration = manifest["configuration"]
    if configuration not in ("debugRuntimeClasspath", "releaseRuntimeClasspath"):
        raise ValueError("unexpected runtime configuration")
    locked = set()
    for line in lock_text.splitlines():
        coordinate, sep, configurations = line.partition("=")
        if sep and configuration in configurations.split(","):
            locked.add(coordinate)
    if not locked:
        raise ValueError("no locked runtime dependencies")
    components = set(manifest["components"])
    grouped = {c: [] for c in locked | components}
    for artifact in manifest["artifacts"]:
        coordinate = artifact["coordinate"]
        if coordinate not in locked or coordinate not in components:
            raise ValueError(f"unlocked or unlisted artifact: {coordinate}")
        grouped[coordinate].append(Path(artifact["path"]))
    records, chunks = [], []
    for coordinate, paths in sorted(grouped.items()):
        artifacts = []
        for path in sorted(paths, key=lambda p: p.name):
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            notices = []
            if path.suffix.lower() in (".aar", ".jar"):
                with zipfile.ZipFile(path) as archive:
                    for name, data, empty in archive_notices(archive, nested=path.suffix.lower() == ".aar"):
                        notices.append({"path": name, "sha256": hashlib.sha256(data).hexdigest(), "empty": empty})
                        chunks.extend([f"\n===== {coordinate} / {path.name} / {name} =====\n".encode(), data, b"\n"])
            artifacts.append({"name": path.name, "sha256": digest, "notices": notices})
        records.append({"coordinate": coordinate, "locked": coordinate in locked,
                        "resolved_component": coordinate in components, "artifacts": artifacts,
                        "missing_notice": not any(a["notices"] for a in artifacts),
                        "empty_notice_file_count": sum(1 for a in artifacts for n in a["notices"] if n["empty"]),
                        "notice_text_missing": not any(a["notices"] and any(not n["empty"] for n in a["notices"]) for a in artifacts),
                        "review_required": True})
    if not manifest["artifacts"]:
        raise ValueError("no resolved runtime artifacts")
    report = {"status": "runtime_candidates_not_legal_clearance", "configuration": configuration, "packages": records}
    header = b"HyperCord Android dependency notices\nOriginal texts from resolved runtime AAR/JAR artifacts; missing texts require review.\nThird-party terms are independent of HCL. This is not a complete notice set.\n"
    return report, header + b"".join(chunks)


def verify(apk, directory):
    with zipfile.ZipFile(apk) as archive:
        for name in FILES:
            member = "assets/hypercord-licenses/" + name
            if archive.namelist().count(member) != 1 or archive.read(member) != (directory / name).read_bytes():
                raise ValueError(f"missing, duplicate or changed APK notice: {member}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    generate = sub.add_parser("collect")
    generate.add_argument("--manifest", type=Path, required=True)
    generate.add_argument("--lock", type=Path, required=True)
    generate.add_argument("--out", type=Path, required=True)
    check = sub.add_parser("verify")
    check.add_argument("--apk", type=Path, required=True)
    check.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "verify":
        verify(args.apk, args.out)
        return
    report, notices = collect(json.loads(args.manifest.read_text(encoding="utf-8")), args.lock.read_text(encoding="utf-8"))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / FILES[0]).write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    (args.out / FILES[1]).write_bytes(notices)


if __name__ == "__main__":
    main()
