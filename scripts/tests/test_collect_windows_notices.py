import base64
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
import zipfile
from scripts.collect_windows_notices import INVENTORY, REQUIRED_PACKS, SDK, collect, write_bundle


class WindowsNoticesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.version = "1.0.1"
        key = SDK + "/" + self.version
        relative = SDK.lower() + "/" + self.version
        self.sdk = self.root / relative
        self.sdk.mkdir(parents=True)
        self.nupkg = self.sdk / f"{SDK.lower()}.{self.version}.nupkg"
        with zipfile.ZipFile(self.nupkg, "w") as archive:
            archive.writestr(".signature.p7s", b"synthetic signature marker")
        raw_hash = base64.b64encode(hashlib.sha512(self.nupkg.read_bytes()).digest()).decode()
        checksum = base64.b64encode(hashlib.sha512(b"fixture unsigned content").digest()).decode()
        self.assertNotEqual(raw_hash, checksum)
        self.nupkg.with_suffix(".nupkg.sha512").write_text(raw_hash)
        (self.sdk / ".nupkg.metadata").write_text(json.dumps({"contentHash": checksum}))
        self.assets = {"targets": {"net10.0-windows/win-x64": {key: {}}},
                       "libraries": {key: {"path": relative, "sha512": checksum}},
                       "packageFolders": {str(self.root): {}}}
        self.lock = {"dependencies": {"net10.0-windows/win-x64": {SDK: {"resolved": self.version, "contentHash": checksum}}}}
        self.runtime = []
        runtime_names = sorted(REQUIRED_PACKS | {"microsoft.aspnetcore.app.runtime.win-x64"})
        for name in runtime_names:
            path = self.root / name / "10.0.1"
            path.mkdir(parents=True)
            (path / "LICENSE.TXT").write_bytes(b"original runtime\r\n")
            self.runtime.append(str(path))

    def test_exact_notices_and_bundle(self):
        (self.sdk / "sdk.nuspec").write_text('<package><metadata><license type="file">terms.rtf</license></metadata></package>')
        (self.sdk / "terms.rtf").write_bytes(b"original SDK")
        report, contents = collect(self.assets, self.lock, self.runtime)
        self.assertEqual(len(report["packages"]), 5)
        self.assertIn("microsoft.aspnetcore.app.runtime.win-x64", {p["package"] for p in report["packages"]})
        self.assertEqual(collect(self.assets, self.lock, list(reversed(self.runtime))), (report, contents))
        self.assertIn(b"original SDK", contents.values())
        self.assertIn(b"original runtime\r\n", contents.values())
        path = self.root / "notices.zip"
        write_bundle(path, contents)
        first = path.read_bytes()
        write_bundle(path, contents)
        self.assertEqual(path.read_bytes(), first)
        with zipfile.ZipFile(path) as archive:
            self.assertIn(INVENTORY, archive.namelist())

    def test_missing_notice_flag(self):
        report, _ = collect(self.assets, self.lock, self.runtime)
        sdk = next(p for p in report["packages"] if p["package"] == SDK)
        self.assertTrue(sdk["missing_notice"])

    def test_tampered_package_rejected(self):
        self.nupkg.write_bytes(b"tampered")
        with self.assertRaises(ValueError):
            collect(self.assets, self.lock, self.runtime)

    def test_cache_content_hash_mismatch_rejected(self):
        (self.sdk / ".nupkg.metadata").write_text(json.dumps({"contentHash": "wrong"}))
        with self.assertRaises(ValueError):
            collect(self.assets, self.lock, self.runtime)

    def test_missing_runtime_pack_rejected(self):
        with self.assertRaises(ValueError):
            collect(self.assets, self.lock, self.runtime[:-1])

    def test_unknown_runtime_pack_name_rejected(self):
        path = self.root / "not-a-microsoft-runtime" / "10.0.1"
        path.mkdir(parents=True)
        with self.assertRaises(ValueError):
            collect(self.assets, self.lock, self.runtime + [str(path)])

    def test_path_escape_rejected(self):
        (self.sdk / "sdk.nuspec").write_text('<package><metadata><license type="file">../outside.txt</license></metadata></package>')
        (self.sdk.parent / "outside.txt").write_text("outside")
        with self.assertRaises(ValueError):
            collect(self.assets, self.lock, self.runtime)

    def test_declared_license_missing_rejected(self):
        (self.sdk / "sdk.nuspec").write_text('<package><metadata><license type="file">missing.txt</license></metadata></package>')
        with self.assertRaises(ValueError):
            collect(self.assets, self.lock, self.runtime)


if __name__ == "__main__":
    unittest.main()
