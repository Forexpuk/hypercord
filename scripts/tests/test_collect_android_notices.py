import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
import zipfile
from scripts.collect_android_notices import APACHE_SHA256, APACHE_URL, FILES, collect, load_supplements, maven_url, verify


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

    def supplement_fixture(self):
        make_zip(self.aar, [("AndroidManifest.xml", b"manifest")])
        directory = self.root / "supplements"
        directory.mkdir()
        original = Path(__file__).resolve().parents[2] / "android/third-party-notices/LICENSE-Apache-2.0.txt"
        (directory / "LICENSE-Apache-2.0.txt").write_bytes(original.read_bytes())
        artifact_sha = hashlib.sha256(self.aar.read_bytes()).hexdigest()
        pom = ('<project><groupId>g</groupId><artifactId>library</artifactId><version>1</version>'
               '<licenses><license><name>Apache-2.0</name><url>' + APACHE_URL + '</url></license></licenses></project>')
        pom_sha = hashlib.sha256(pom.encode()).hexdigest()
        bom_pom = '<project><groupId>g</groupId><artifactId>bom</artifactId><version>1</version><packaging>pom</packaging></project>'
        records = [{"coordinate": "g:library:1", "pom_xml": pom, "pom_sha256": pom_sha,
                    "pom_url": maven_url("g:library:1", ".pom"), "packaging": "jar", "scm_url": None,
                    "licenses": [{"name": "Apache-2.0", "url": APACHE_URL}],
                    "artifacts": [{"name": self.aar.name, "sha256": artifact_sha}]},
                   {"coordinate": "g:bom:1", "pom_xml": bom_pom,
                    "pom_sha256": hashlib.sha256(bom_pom.encode()).hexdigest(),
                    "pom_url": maven_url("g:bom:1", ".pom"), "packaging": "pom", "scm_url": None,
                    "licenses": [], "artifacts": []}]
        manifest = {"schema_version": 1, "canonical_apache_license": {"file": original.name,
                    "sha256": APACHE_SHA256, "url": APACHE_URL}, "packages": records}
        (directory / "manifest.json").write_text(json.dumps(manifest))
        verification = self.root / "verification.xml"
        verification.write_text(f'<verification-metadata><components><component group="g" name="library" version="1">'
                                f'<artifact name="{self.aar.name}"><sha256 value="{artifact_sha}"/></artifact>'
                                f'<artifact name="library-1.pom"><sha256 value="{pom_sha}"/></artifact>'
                                '</component></components></verification-metadata>')
        return directory, verification, manifest

    def test_verified_supplement_preserves_missing_original_notice_and_classifies_bom(self):
        directory, verification, _ = self.supplement_fixture()
        supplements = load_supplements(directory, verification, self.lock)
        self.manifest["artifacts"] *= 2  # Gradle can return identical artifacts more than once.
        report, text = collect(self.manifest, self.lock, supplements)
        library = next(p for p in report["packages"] if p["coordinate"] == "g:library:1")
        bom = next(p for p in report["packages"] if p["coordinate"] == "g:bom:1")
        self.assertTrue(library["notice_text_missing"])
        self.assertEqual(library["supplemental_license_text"]["spdx"], "Apache-2.0")
        self.assertTrue(library["pom_evidence"]["pom_hash_pinned_by_gradle"])
        self.assertEqual(bom["artifact_status"], "no_resolved_artifact")
        self.assertNotIn("supplemental_license_text", bom)
        self.assertEqual(text.count(b"===== Canonical Apache-2.0 licence"), 1)
        self.assertIn((directory / "LICENSE-Apache-2.0.txt").read_bytes(), text)
        self.assertEqual(collect(self.manifest, self.lock, supplements), (report, text))

    def test_changed_artifact_never_receives_supplementary_licence(self):
        directory, verification, _ = self.supplement_fixture()
        supplements = load_supplements(directory, verification, self.lock)
        make_zip(self.aar, [("AndroidManifest.xml", b"different bytes")])
        report, text = collect(self.manifest, self.lock, supplements)
        library = next(p for p in report["packages"] if p["coordinate"] == "g:library:1")
        self.assertEqual(library["supplement_status"], "artifact_fingerprint_mismatch_review_required")
        self.assertNotIn("supplemental_license_text", library)
        self.assertNotIn(b"===== Canonical Apache-2.0 licence", text)

    def test_supplement_rejects_modified_pom_and_stale_lock(self):
        directory, verification, manifest = self.supplement_fixture()
        with self.assertRaisesRegex(ValueError, "stale"):
            load_supplements(directory, verification, self.lock.replace("g:library:1", "g:library:2"))
        manifest["packages"][0]["pom_xml"] += " "
        (directory / "manifest.json").write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "POM evidence mismatch"):
            load_supplements(directory, verification, self.lock)

    def test_supplement_rejects_unpinned_artifact_and_modified_licence_text(self):
        directory, verification, manifest = self.supplement_fixture()
        manifest["packages"][0]["artifacts"][0]["sha256"] = "a" * 64
        (directory / "manifest.json").write_text(json.dumps(manifest))
        with self.assertRaisesRegex(ValueError, "unverified artifact fingerprint"):
            load_supplements(directory, verification, self.lock)
        (directory / "LICENSE-Apache-2.0.txt").write_bytes(b"not the canonical text")
        with self.assertRaisesRegex(ValueError, "checksum mismatch"):
            load_supplements(directory, verification, self.lock)

    def test_checked_in_supplement_matches_project_lock_and_verification(self):
        root = Path(__file__).resolve().parents[2]
        supplements, _ = load_supplements(root / "android/third-party-notices", root / "android/gradle/verification-metadata.xml", (root / "android/app/gradle.lockfile").read_text())
        guava = supplements["com.google.guava:listenablefuture:1.0"]
        self.assertEqual(guava[1]["canonical_license"]["spdx"], "Apache-2.0")
        self.assertIn(b"Copyright (C) 2007 The Guava Authors", guava[2])
        protobuf = supplements["androidx.datastore:datastore-preferences-external-protobuf:1.1.7"]
        self.assertNotIn("canonical_license", protobuf[1])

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
