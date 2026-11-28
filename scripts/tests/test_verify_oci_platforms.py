import hashlib
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts.verify_oci_platforms import collect_platforms, verify_oci_archive


def _json_bytes(value):
    return json.dumps(value, separators=(",", ":")).encode("utf-8")


def _add_bytes(archive, name, payload):
    info = tarfile.TarInfo(name)
    info.size = len(payload)
    archive.addfile(info, io.BytesIO(payload))


def make_oci_archive(path: Path, *, include_arm64=True, corrupt_nested_digest=False, omit_nested_blob=False):
    manifests = [
        {
            "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "digest": "sha256:" + "1" * 64,
            "platform": {"os": "linux", "architecture": "amd64"},
        },
    ]
    if include_arm64:
        manifests.append(
            {
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": "sha256:" + "2" * 64,
                "platform": {"os": "linux", "architecture": "arm64"},
            }
        )
    # BuildKit adds SBOM/provenance attestation manifests with unknown platform.
    manifests.append(
        {
            "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "digest": "sha256:" + "3" * 64,
            "platform": {"os": "unknown", "architecture": "unknown"},
        }
    )
    nested_bytes = _json_bytes({"schemaVersion": 2, "manifests": manifests})
    actual_digest = hashlib.sha256(nested_bytes).hexdigest()
    declared_digest = (("0" * 64) if corrupt_nested_digest else actual_digest)
    root = {
        "schemaVersion": 2,
        "manifests": [
            {
                "mediaType": "application/vnd.oci.image.index.v1+json",
                "digest": f"sha256:{declared_digest}",
            }
        ],
    }
    with tarfile.open(path, "w") as archive:
        _add_bytes(archive, "index.json", _json_bytes(root))
        if not omit_nested_blob:
            _add_bytes(archive, f"blobs/sha256/{declared_digest}", nested_bytes)


class OciPlatformVerifierTests(unittest.TestCase):
    def test_recursively_finds_amd64_and_arm64_in_nested_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            make_oci_archive(path)
            found = verify_oci_archive(path, {"linux/amd64", "linux/arm64"})
        self.assertIn("linux/amd64", found)
        self.assertIn("linux/arm64", found)
        self.assertNotIn("unknown/unknown", found)

    def test_rejects_missing_required_architecture(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            make_oci_archive(path, include_arm64=False)
            with self.assertRaisesRegex(ValueError, "linux/arm64"):
                verify_oci_archive(path, {"linux/amd64", "linux/arm64"})

    def test_verifies_nested_index_digest(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            make_oci_archive(path, corrupt_nested_digest=True)
            with tarfile.open(path, "r:*") as archive:
                with self.assertRaisesRegex(ValueError, "digest verification failed"):
                    collect_platforms(archive)

    def test_rejects_missing_nested_index_blob(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            make_oci_archive(path, omit_nested_blob=True)
            with tarfile.open(path, "r:*") as archive:
                with self.assertRaisesRegex(ValueError, "descriptor blob is missing"):
                    collect_platforms(archive)

    def test_rejects_missing_root_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            with tarfile.open(path, "w"):
                pass
            with tarfile.open(path, "r:*") as archive:
                with self.assertRaisesRegex(ValueError, "index.json"):
                    collect_platforms(archive)

    def test_rejects_empty_required_platform_set(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            make_oci_archive(path)
            with self.assertRaisesRegex(ValueError, "At least one required platform"):
                verify_oci_archive(path, set())


    def test_rejects_non_object_root_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            with tarfile.open(path, "w") as archive:
                _add_bytes(archive, "index.json", b"[]")
            with tarfile.open(path, "r:*") as archive:
                with self.assertRaisesRegex(ValueError, "Invalid OCI image index"):
                    collect_platforms(archive)

    def test_rejects_non_object_descriptor(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            with tarfile.open(path, "w") as archive:
                _add_bytes(archive, "index.json", _json_bytes({"schemaVersion": 2, "manifests": [None]}))
            with tarfile.open(path, "r:*") as archive:
                with self.assertRaisesRegex(ValueError, "Invalid OCI image descriptor"):
                    collect_platforms(archive)

    def test_rejects_non_object_platform(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            descriptor = {
                "mediaType": "application/vnd.oci.image.manifest.v1+json",
                "digest": "sha256:" + "1" * 64,
                "platform": "linux/amd64",
            }
            with tarfile.open(path, "w") as archive:
                _add_bytes(archive, "index.json", _json_bytes({"schemaVersion": 2, "manifests": [descriptor]}))
            with tarfile.open(path, "r:*") as archive:
                with self.assertRaisesRegex(ValueError, "Invalid OCI platform descriptor"):
                    collect_platforms(archive)

    def test_rejects_oversized_root_index_before_parsing(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "image.oci.tar"
            with tarfile.open(path, "w") as archive:
                _add_bytes(archive, "index.json", b" " * 33)
            with patch("scripts.verify_oci_platforms.MAX_INDEX_BYTES", 32):
                with tarfile.open(path, "r:*") as archive:
                    with self.assertRaisesRegex(ValueError, "safety limit"):
                        collect_platforms(archive)


if __name__ == "__main__":
    unittest.main()
