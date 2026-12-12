import copy
import unittest
from scripts.alpine_source_inventory import inventory, installed_records

IMAGE = "sha256:" + "a" * 64
COMMIT = "b" * 40
DB = f"P:busybox\nV:1.37.0-r32\nA:x86_64\no:busybox\nL:GPL-2.0-only\nc:{COMMIT}\n"
REPORT = {"ArtifactName": "hypercord:ci", "Metadata": {"ImageID": IMAGE, "ImageConfig": {"architecture": "amd64"}}, "Results": [{"Type": "alpine", "Class": "os-pkgs", "Packages": [{"Name": "busybox", "Version": "1.37.0-r32", "Arch": "x86_64", "SrcName": "busybox", "SrcVersion": "1.37.0-r32", "Licenses": ["GPL-2.0-only"]}]}]}


class InventoryTests(unittest.TestCase):
    def test_exact_package_and_commit(self):
        data = inventory(REPORT, DB, "amd64", IMAGE)
        self.assertEqual(data["status"], "inventory_only_not_corresponding_source")
        package = data["packages"][0]
        self.assertEqual(package["aports_commit"], COMMIT)
        self.assertEqual(package["declared_license_expression"], "GPL-2.0-only")
        self.assertTrue(package["source_review_required"])

    def test_missing_commit_is_not_invented(self):
        data = inventory(REPORT, DB.replace(f"c:{COMMIT}\n", ""), "amd64", IMAGE)
        self.assertIsNone(data["packages"][0]["aports_commit_url"])

    def test_wrong_image_and_architecture_rejected(self):
        for arch, image in (("arm64", IMAGE), ("amd64", "sha256:" + "c" * 64)):
            with self.subTest(arch=arch, image=image), self.assertRaises(ValueError):
                inventory(REPORT, DB, arch, image)

    def test_unmatched_and_duplicate_packages_rejected(self):
        for db in (DB.replace("V:1.37.0-r32", "V:1.0"), DB + "\n" + DB, DB + "\nP:other\nV:1\nA:x86_64\n"):
            with self.subTest(db=db), self.assertRaises(ValueError):
                inventory(REPORT, db, "amd64", IMAGE)
        report = copy.deepcopy(REPORT)
        report["Results"][0]["Packages"] *= 2
        with self.assertRaises(ValueError):
            inventory(report, DB, "amd64", IMAGE)

    def test_raw_license_expression_preserved(self):
        data = inventory(REPORT, DB.replace("L:GPL-2.0-only", "L:MIT AND (BSD-2-Clause OR GPL-2.0-only)"), "amd64", IMAGE)
        self.assertEqual(data["packages"][0]["declared_license_expression"], "MIT AND (BSD-2-Clause OR GPL-2.0-only)")

    def test_bad_origin_and_incomplete_record_rejected(self):
        with self.assertRaises(ValueError):
            inventory(REPORT, DB.replace("o:busybox", "o:other"), "amd64", IMAGE)
        with self.assertRaises(ValueError):
            installed_records("P:busybox\nV:1\n")


if __name__ == "__main__":
    unittest.main()
