import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from scripts.collect_cargo_notices import collect, load_supplements


class CargoNoticesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.crate = self.root / "crate"
        self.crate.mkdir()
        self.metadata = {"packages": [
            {"id": "root", "name": "hypercord-linux"},
            {"id": "crate", "name": "fixture", "version": "1.0.0", "source": "registry+fixture", "manifest_path": str(self.crate / "Cargo.toml"), "license": "MIT AND BSD-3-Clause"},
            {"id": "unused", "name": "unused"},
        ], "resolve": {"root": "root", "nodes": [{"id": "root", "dependencies": ["crate"]}, {"id": "crate", "dependencies": []}]}}

    def test_exact_text_and_raw_expression(self):
        (self.crate / "LICENSE-MIT").write_bytes(b"first\r\n")
        (self.crate / "licenses").mkdir()
        (self.crate / "licenses" / "BSD").write_bytes(b"second\n")
        report, notices = collect(self.metadata)
        self.assertEqual(len(report["packages"]), 1)
        self.assertEqual(report["packages"][0]["license"], "MIT AND BSD-3-Clause")
        self.assertIn(b"first\r\n", notices)
        self.assertIn(b"second\n", notices)
        self.assertEqual(collect(self.metadata), (report, notices))

    def test_missing_is_explicit(self):
        report, _ = collect(self.metadata)
        self.assertTrue(report["packages"][0]["missing_notice"])

    def test_declared_nonstandard_file(self):
        (self.crate / "TERMS").write_text("original")
        self.metadata["packages"][1]["license_file"] = "TERMS"
        self.assertIn(b"original", collect(self.metadata)[1])
        (self.crate / "TERMS").unlink()
        with self.assertRaises(ValueError):
            collect(self.metadata)

    def test_escape_and_symlink_rejected(self):
        outside = self.root / "outside"
        outside.write_text("outside")
        self.metadata["packages"][1]["license_file"] = "../outside"
        with self.assertRaises(ValueError):
            collect(self.metadata)
        del self.metadata["packages"][1]["license_file"]
        (self.crate / "LICENSE").symlink_to(outside)
        with self.assertRaises(ValueError):
            collect(self.metadata)

    def supplement_fixture(self):
        root = self.root / "supplements"
        root.mkdir()
        notice = root / "LICENSE-MIT"
        data = b"original upstream notice\r\n"
        notice.write_bytes(data)
        revision = "a" * 40
        checksum = "b" * 64
        manifest = {"schema_version": 1, "packages": [{
            "name": "fixture", "version": "1.0.0", "source": "registry+fixture",
            "crate_sha256": checksum, "repository": "owner/repo", "revision": revision,
            "path_in_vcs": "crate", "files": [{"path": "LICENSE-MIT", "upstream_path": "LICENSE-MIT",
                "sha256": hashlib.sha256(data).hexdigest(),
                "git_blob": hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()}],
        }]}
        (root / "manifest.json").write_text(json.dumps(manifest))
        lock = self.root / "Cargo.lock"
        lock.write_text(f'[[package]]\nname = "fixture"\nversion = "1.0.0"\nsource = "registry+fixture"\nchecksum = "{checksum}"\n')
        (self.crate / ".cargo_vcs_info.json").write_text(json.dumps({"git": {"sha1": revision}, "path_in_vcs": "crate"}))
        return root, lock, manifest, notice, data

    def test_verified_supplement_fills_missing_notice_without_rewriting_bytes(self):
        root, lock, _, _, data = self.supplement_fixture()
        report, notices = collect(self.metadata, load_supplements(root, lock))
        package = report["packages"][0]
        self.assertFalse(package["missing_notice"])
        self.assertIn(data, notices)
        self.assertEqual(package["files"][0]["origin"], "reviewed_upstream")
        self.assertEqual(package["files"][0]["source_url"], "https://github.com/owner/repo/blob/" + "a" * 40 + "/LICENSE-MIT")
        self.assertEqual(collect(self.metadata, load_supplements(root, lock)), (report, notices))

    def test_supplement_rejects_stale_lock_and_modified_notice(self):
        root, lock, _, notice, data = self.supplement_fixture()
        notice.write_bytes(b"modified")
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            load_supplements(root, lock)
        notice.write_bytes(data)
        lock.write_text(lock.read_text().replace("b" * 64, "c" * 64))
        with self.assertRaisesRegex(ValueError, "stale"):
            load_supplements(root, lock)

    def test_supplement_rejects_mismatched_crate_provenance(self):
        root, lock, _, _, _ = self.supplement_fixture()
        supplements = load_supplements(root, lock)
        (self.crate / ".cargo_vcs_info.json").write_text(json.dumps({"git": {"sha1": "c" * 40}, "path_in_vcs": "crate"}))
        with self.assertRaisesRegex(ValueError, "VCS provenance mismatch"):
            collect(self.metadata, supplements)

    def test_supplement_rejects_path_escape(self):
        root, lock, manifest, _, _ = self.supplement_fixture()
        manifest["packages"][0]["files"][0]["path"] = "../outside"
        (root / "manifest.json").write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "invalid supplement notice path"):
            load_supplements(root, lock)

    def test_empty_file_and_unsupported_source(self):
        (self.crate / "LICENSE").write_bytes(b"\n")
        with self.assertRaises(ValueError):
            collect(self.metadata)
        self.metadata["packages"][1]["source"] = None
        with self.assertRaises(ValueError):
            collect(self.metadata)


if __name__ == "__main__":
    unittest.main()
