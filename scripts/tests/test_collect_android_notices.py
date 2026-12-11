import io
from pathlib import Path
import tempfile
import unittest
import zipfile
from scripts.collect_android_notices import FILES, collect, verify


def make_zip(file, entries):
    with zipfile.ZipFile(file, "w") as z:
        for name, data in entries:
            z.writestr(name, data)


class AndroidNoticesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.aar = self.root / "library.aar"
        self.lock = "g:library:1=releaseRuntimeClasspath\ng:bom:1=releaseRuntimeClasspath\ng:build:1=androidLintTool\n"
        self.manifest = {"configuration": "releaseRuntimeClasspath", "components": ["g:library:1", "g:bom:1"], "artifacts": [{"coordinate": "g:library:1", "path": str(self.aar)}]}

    def test_nested_original_notices_and_bom(self):
        jar = io.BytesIO()
        make_zip(jar, [("META-INF/LICENSE.txt", b"original\r\n")])
        make_zip(self.aar, [("classes.jar", jar.getvalue()), ("META-INF/NOTICE", b"notice")])
        report, text = collect(self.manifest, self.lock)
        self.assertIn(b"original\r\n", text)
        self.assertIn(b"classes.jar!/META-INF/LICENSE.txt", text)
        self.assertEqual(len(report["packages"]), 2)
        self.assertTrue(report["packages"][0]["missing_notice"])
        self.assertFalse(report["packages"][1]["missing_notice"])
        self.assertEqual(collect(self.manifest, self.lock), (report, text))

    def test_missing_notice_flag(self):
        make_zip(self.aar, [("AndroidManifest.xml", b"manifest")])
        self.assertTrue(collect(self.manifest, self.lock)[0]["packages"][1]["missing_notice"])

    def test_unlocked_artifact_rejected(self):
        self.manifest["artifacts"][0]["coordinate"] = "g:library:2"
        with self.assertRaises(ValueError):
            collect(self.manifest, self.lock)

    def test_unsafe_and_duplicate_entries_rejected(self):
        for entries in [[("../LICENSE", b"bad")], [("LICENSE", b"a"), ("LICENSE", b"b")]]:
            with self.subTest(entries=entries):
                make_zip(self.aar, entries)
                with self.assertRaises(ValueError):
                    collect(self.manifest, self.lock)

    def test_empty_notice_is_preserved_and_flagged(self):
        make_zip(self.aar, [("META-INF/third_party_licenses.txt", b"")])
        report, notices = collect(self.manifest, self.lock)
        package = next(p for p in report["packages"] if p["coordinate"] == "g:library:1")
        self.assertEqual(package["empty_notice_file_count"], 1)
        self.assertTrue(package["notice_text_missing"])
        self.assertIn(b"third_party_licenses.txt", notices)

    def test_apk_exact_contents(self):
        apk = self.root / "app.apk"
        for name in FILES:
            (self.root / name).write_bytes(name.encode())
        entries = [("assets/hypercord-licenses/" + name, name.encode()) for name in FILES]
        make_zip(apk, entries)
        verify(apk, self.root)
        make_zip(apk, entries[:-1])
        with self.assertRaises(ValueError):
            verify(apk, self.root)
        make_zip(apk, entries[:-1] + [(entries[-1][0], b"modified")])
        with self.assertRaises(ValueError):
            verify(apk, self.root)


if __name__ == "__main__":
    unittest.main()
