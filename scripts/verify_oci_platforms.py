#!/usr/bin/env python3
"""Verify required platforms in an OCI image archive, including nested indexes."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import tarfile
from pathlib import Path
from typing import Any

INDEX_MEDIA_TYPES = {
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
}
MAX_INDEX_DEPTH = 4
MAX_DESCRIPTORS = 10_000
MAX_INDEX_BYTES = 16 * 1024 * 1024


def _read_archive_member(
    archive: tarfile.TarFile,
    path: str,
    *,
    missing_message: str,
) -> bytes:
    try:
        info = archive.getmember(path)
    except KeyError as exc:
        raise ValueError(missing_message) from exc
    if not info.isfile():
        raise ValueError(missing_message)
    if info.size > MAX_INDEX_BYTES:
        raise ValueError(f"OCI index member exceeds the {MAX_INDEX_BYTES}-byte safety limit: {path}")

    member = archive.extractfile(info)
    if member is None:
        raise ValueError(missing_message)
    payload = member.read(MAX_INDEX_BYTES + 1)
    if len(payload) > MAX_INDEX_BYTES:
        raise ValueError(f"OCI index member exceeds the {MAX_INDEX_BYTES}-byte safety limit: {path}")
    if len(payload) != info.size:
        raise ValueError(f"OCI archive member is truncated: {path}")
    return payload


def _read_blob(archive: tarfile.TarFile, digest: str) -> bytes:
    algorithm, separator, value = digest.partition(":")
    if not separator or algorithm != "sha256" or not re.fullmatch(r"[0-9a-f]{64}", value):
        raise ValueError(f"Unsupported or malformed OCI descriptor digest: {digest!r}")

    path = f"blobs/{algorithm}/{value}"
    payload = _read_archive_member(
        archive,
        path,
        missing_message=f"OCI descriptor blob is missing: {path}",
    )
    if hashlib.sha256(payload).hexdigest() != value:
        raise ValueError(f"OCI descriptor digest verification failed: {digest}")
    return payload


def collect_platforms(archive: tarfile.TarFile) -> set[str]:
    """Read the OCI root index and recursively collect concrete platform descriptors."""
    root_payload = _read_archive_member(
        archive,
        "index.json",
        missing_message="OCI archive does not contain index.json",
    )
    try:
        root = json.loads(root_payload)
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError(f"OCI root index.json is not valid JSON: {exc}") from exc

    platforms: set[str] = set()
    visited_indexes: set[str] = set()
    descriptor_count = 0

    def collect(index: dict[str, Any], depth: int = 0) -> None:
        nonlocal descriptor_count
        if depth > MAX_INDEX_DEPTH:
            raise ValueError("OCI index nesting exceeds the supported depth")
        if not isinstance(index, dict) or index.get("schemaVersion") != 2:
            raise ValueError("Invalid OCI image index")
        manifests = index.get("manifests")
        if not isinstance(manifests, list):
            raise ValueError("Invalid OCI image index")

        for descriptor in manifests:
            descriptor_count += 1
            if descriptor_count > MAX_DESCRIPTORS:
                raise ValueError("OCI index contains too many descriptors")
            if not isinstance(descriptor, dict):
                raise ValueError("Invalid OCI image descriptor")

            platform = descriptor.get("platform")
            if platform is None:
                platform = {}
            elif not isinstance(platform, dict):
                raise ValueError("Invalid OCI platform descriptor")
            os_name = platform.get("os")
            architecture = platform.get("architecture")
            if os_name is not None and not isinstance(os_name, str):
                raise ValueError("Invalid OCI platform operating system")
            if architecture is not None and not isinstance(architecture, str):
                raise ValueError("Invalid OCI platform architecture")
            if os_name and architecture and os_name != "unknown" and architecture != "unknown":
                platforms.add(f"{os_name}/{architecture}")

            media_type = descriptor.get("mediaType")
            if media_type is not None and not isinstance(media_type, str):
                raise ValueError("Invalid OCI descriptor media type")
            if media_type in INDEX_MEDIA_TYPES:
                digest = descriptor.get("digest")
                if not isinstance(digest, str):
                    raise ValueError("Nested OCI index descriptor has no valid digest")
                if digest in visited_indexes:
                    continue
                visited_indexes.add(digest)
                try:
                    nested = json.loads(_read_blob(archive, digest))
                except (json.JSONDecodeError, UnicodeDecodeError) as exc:
                    raise ValueError(f"Nested OCI index {digest} is not valid JSON: {exc}") from exc
                collect(nested, depth + 1)

    collect(root)
    return platforms


def verify_oci_archive(path: Path, required: set[str]) -> set[str]:
    if not required:
        raise ValueError("At least one required platform must be supplied")
    with tarfile.open(path, "r:*") as archive:
        found = collect_platforms(archive)
    missing = required - found
    if missing:
        raise ValueError(
            f"Multi-platform OCI index missing: {sorted(missing)}; found: {sorted(found)}"
        )
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Buildx OCI archive (type=oci tarball)")
    parser.add_argument(
        "--require",
        action="append",
        dest="required",
        default=[],
        metavar="OS/ARCH",
        help="required platform; may be repeated",
    )
    args = parser.parse_args()
    required = set(args.required)
    try:
        found = verify_oci_archive(args.archive, required)
    except (OSError, tarfile.TarError, json.JSONDecodeError, ValueError) as exc:
        parser.error(str(exc))
    print(f"Verified OCI platforms: {', '.join(sorted(required))}")
    print(f"Additional OCI platforms: {', '.join(sorted(found - required)) or 'none'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
