"""Collect notices from resolved Android runtime artifacts; verify APK contents."""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import zipfile
import xml.etree.ElementTree as ET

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


APACHE_URL = "https://www.apache.org/licenses/LICENSE-2.0.txt"
APACHE_SHA256 = "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pom_coordinate(pom):
    return ":".join(pom.findtext("{*}" + field) or pom.findtext("{*}parent/{*}" + field) or ""
                    for field in ("groupId", "artifactId", "version"))


def pom_licenses(pom):
    return [{"name": item.findtext("{*}name"), "url": item.findtext("{*}url")}
            for item in pom.findall("{*}licenses/{*}license")]


def apache_declaration(licenses):
    return len(licenses) == 1 and licenses[0]["url"] in {
        "http://www.apache.org/licenses/LICENSE-2.0.txt", APACHE_URL,
    } and licenses[0]["name"] in {
        "The Apache Software License, Version 2.0", "The Apache License, Version 2.0",
        "Apache-2.0", "Apache 2.0",
    }


def checked_file(directory, entry):
    relative = Path(entry["file"])
    path = directory / relative
    if relative.is_absolute() or ".." in relative.parts or path.is_symlink() or not path.is_file() or not path.resolve().is_relative_to(directory):
        raise ValueError(f"unsafe supplementary notice path: {relative}")
    data = path.read_bytes()
    if not data.strip() or digest(data) != entry["sha256"]:
        raise ValueError(f"supplementary notice checksum mismatch: {relative}")
    return data


def maven_url(coordinate, suffix):
    group, name, version = coordinate.split(":")
    if not all(re.fullmatch(r"[A-Za-z0-9_.-]+", part) and part not in (".", "..") for part in (group, name, version)):
        raise ValueError(f"invalid Maven coordinate: {coordinate}")
    host = "https://dl.google.com/dl/android/maven2/" if group.startswith(("androidx.", "com.google.firebase")) else "https://repo.maven.apache.org/maven2/"
    return f"{host}{group.replace('.', '/')}/{name}/{version}/{name}-{version}{suffix}"


def load_supplements(directory, verification_file, lock_text):
    directory = directory.resolve(strict=True)
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("schema_version") != 1:
        raise ValueError("unsupported Android notice supplement manifest")
    canonical = manifest["canonical_apache_license"]
    if canonical["url"] != APACHE_URL or canonical["sha256"] != APACHE_SHA256:
        raise ValueError("unexpected canonical Apache licence provenance")
    license_bytes = checked_file(directory, canonical)
    pinned = {}
    for component in ET.parse(verification_file).getroot().findall(".//{*}component"):
        coordinate = ":".join(component.get(k) for k in ("group", "name", "version"))
        for artifact in component.findall("{*}artifact"):
            pinned[(coordinate, artifact.get("name"))] = {node.get("value") for node in artifact.findall("{*}sha256")}
    locked = {line.partition("=")[0] for line in lock_text.splitlines()
              if set(line.partition("=")[2].split(",")) & {"debugRuntimeClasspath", "releaseRuntimeClasspath"}}
    records = {}
    for record in manifest["packages"]:
        coordinate = record["coordinate"]
        if coordinate not in locked or coordinate in records:
            raise ValueError(f"duplicate or stale Android notice supplement: {coordinate}")
        group, name, version = coordinate.split(":")
        pom_data = record["pom_xml"].encode("utf-8")
        if digest(pom_data) != record["pom_sha256"] or record["pom_url"] != maven_url(coordinate, ".pom"):
            raise ValueError(f"POM evidence mismatch: {coordinate}")
        pom = ET.fromstring(pom_data)
        if pom_coordinate(pom) != coordinate or pom_licenses(pom) != record["licenses"] or pom.findtext("{*}packaging", "jar") != record["packaging"] or pom.findtext("{*}scm/{*}url") != record["scm_url"]:
            raise ValueError(f"POM declarations mismatch: {coordinate}")
        pom_pins = pinned.get((coordinate, f"{name}-{version}.pom"), set())
        if pom_pins and record["pom_sha256"] not in pom_pins:
            raise ValueError(f"POM differs from Gradle verification metadata: {coordinate}")
        fingerprints = [(a["name"], a["sha256"]) for a in record["artifacts"]]
        if len(set(fingerprints)) != len(fingerprints) or any(h not in pinned.get((coordinate, n), set()) for n, h in fingerprints):
            raise ValueError(f"unverified artifact fingerprint: {coordinate}")
        source = record.get("source_archive")
        if source and (source["url"] != maven_url(coordinate, "-sources.jar") or
                       (source["sha256"] is not None and not re.fullmatch(r"[0-9a-f]{64}", source["sha256"]))):
            raise ValueError(f"invalid source archive evidence: {coordinate}")
        licenses = record["licenses"]
        evidence = {"pom_url": record["pom_url"], "pom_sha256": record["pom_sha256"],
                    "pom_hash_pinned_by_gradle": bool(pom_pins), "declared_licenses": licenses,
                    "packaging": record["packaging"], "scm_url": record["scm_url"],
                    "source_archive": source}
        header = None
        if "parent_pom" in record or "source_header" in record:
            # This exception is deliberately limited to the exact reviewed Guava artifact.
            if coordinate != "com.google.guava:listenablefuture:1.0" or licenses:
                raise ValueError(f"unexpected inherited licence evidence: {coordinate}")
            parent = record["parent_pom"]
            parent_coordinate = ":".join(pom.findtext("{*}parent/{*}" + field) or "" for field in ("groupId", "artifactId", "version"))
            parent_data = parent["xml"].encode("utf-8")
            parent_pom = ET.fromstring(parent_data)
            if digest(parent_data) != parent["sha256"] or parent["url"] != maven_url(parent_coordinate, ".pom") or pom_coordinate(parent_pom) != parent_coordinate:
                raise ValueError("Guava parent POM provenance mismatch")
            licenses = pom_licenses(parent_pom)
            original = record["source_header"]
            header = checked_file(directory, original)
            if not source or not source["sha256"] or original["source_archive_sha256"] != source["sha256"] or original["source_path"] != "com/google/common/util/concurrent/ListenableFuture.java" or b"Copyright (C) 2007 The Guava Authors" not in header or b"Apache License, Version 2.0" not in header:
                raise ValueError("Guava source header provenance mismatch")
            evidence["inherited_licenses"] = licenses
            evidence["parent_pom"] = {"url": parent["url"], "sha256": parent["sha256"]}
            evidence["source_header"] = {"source_path": original["source_path"], "sha256": original["sha256"]}
        if apache_declaration(licenses):
            evidence["canonical_license"] = {"spdx": "Apache-2.0", "url": APACHE_URL, "sha256": APACHE_SHA256}
        records[coordinate] = (sorted(fingerprints), evidence, header)
    return records, license_bytes


def collect(manifest, lock_text, supplements=None):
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
    supplement_records, canonical_bytes = supplements or ({}, b"")
    apache_packages = []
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
        record = {"coordinate": coordinate, "locked": coordinate in locked,
                        "resolved_component": coordinate in components, "artifacts": artifacts,
                        "missing_notice": not any(a["notices"] for a in artifacts),
                        "empty_notice_file_count": sum(1 for a in artifacts for n in a["notices"] if n["empty"]),
                        "notice_text_missing": not any(a["notices"] and any(not n["empty"] for n in a["notices"]) for a in artifacts),
                        "artifact_status": "resolved_artifact" if artifacts else "no_resolved_artifact",
                        "review_required": True}
        supplement = supplement_records.get(coordinate)
        if supplement is not None:
            expected, evidence, header = supplement
            actual = sorted({(a["name"], a["sha256"]) for a in artifacts})
            if actual != expected:
                record["supplement_status"] = "artifact_fingerprint_mismatch_review_required"
            else:
                record["supplement_status"] = "matched_artifact_evidence" if artifacts else "matched_artifact_free_metadata"
                record["pom_evidence"] = evidence
                if artifacts and "canonical_license" in evidence:
                    apache_packages.append(coordinate)
                    record["supplemental_license_text"] = evidence["canonical_license"]
                if artifacts and header is not None:
                    chunks.extend([f"\n===== {coordinate} / reviewed source header =====\n".encode(), header, b"\n"])
        records.append(record)
    if apache_packages:
        chunks.extend([b"\n===== Canonical Apache-2.0 licence (publisher declarations verified; attribution review remains required) =====\n",
                       ("Applies to the following matched candidate artifacts:\n" + "\n".join(apache_packages) + "\n").encode(),
                       canonical_bytes, b"\n"])
    if not manifest["artifacts"]:
        raise ValueError("no resolved runtime artifacts")
    report = {"status": "runtime_candidates_not_legal_clearance", "configuration": configuration, "packages": records}
    header = b"HyperCord Android dependency notices\nOriginal texts from resolved runtime AAR/JAR artifacts and separately identified publisher-declared supplementary licences; missing attribution texts require review.\nThird-party terms are independent of the HyperCord project licence. This is not a complete notice set.\n"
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
    generate.add_argument("--supplements", type=Path)
    generate.add_argument("--verification", type=Path)
    check = sub.add_parser("verify")
    check.add_argument("--apk", type=Path, required=True)
    check.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "verify":
        verify(args.apk, args.out)
        return
    if (args.supplements is None) != (args.verification is None):
        parser.error("--supplements and --verification must be supplied together")
    lock_text = args.lock.read_text(encoding="utf-8")
    supplements = load_supplements(args.supplements, args.verification, lock_text) if args.supplements else None
    report, notices = collect(json.loads(args.manifest.read_text(encoding="utf-8")), lock_text, supplements)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / FILES[0]).write_text(json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    (args.out / FILES[1]).write_bytes(notices)


if __name__ == "__main__":
    main()
