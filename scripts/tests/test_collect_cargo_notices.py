import tempfile
import unittest
from pathlib import Path
from scripts.collect_cargo_notices import collect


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

    def test_empty_file_and_unsupported_source(self):
        (self.crate / "LICENSE").write_bytes(b"\n")
        with self.assertRaises(ValueError):
            collect(self.metadata)
        self.metadata["packages"][1]["source"] = None
        with self.assertRaises(ValueError):
            collect(self.metadata)


if __name__ == "__main__":
    unittest.main()
