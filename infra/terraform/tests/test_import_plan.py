"""Plan admission regressions, without provider credentials or real resources."""
import copy
import importlib.util
import json
from pathlib import Path
import unittest

SPEC = importlib.util.spec_from_file_location("check_import_plan", Path(__file__).resolve().parents[1] / "check_import_plan.py")
guard = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard)

ADDRESS = "terraform_data.existing"
PROVIDER = "terraform.io/builtin/terraform"
IDENTITY = "fixture-existing"


def manifest():
    return {"schema": 1, "resources": [
        {"address": ADDRESS, "provider": PROVIDER, "import_id": IDENTITY, "state_id": IDENTITY}
    ]}


def plan():
    value = {"id": IDENTITY, "input": None}
    return {
        "terraform_version": guard.VERSION, "format_version": guard.FORMAT,
        "complete": True, "errored": False, "applyable": True,
        "resource_changes": [{
            "address": ADDRESS, "mode": "managed", "provider_name": PROVIDER,
            "change": {
                "actions": ["no-op"], "before": value.copy(), "after": value.copy(),
                "after_unknown": {}, "importing": {"id": IDENTITY},
            },
        }],
        "planned_values": {"root_module": {"resources": [
            {"address": ADDRESS, "mode": "managed", "provider_name": PROVIDER, "values": value.copy()}
        ]}},
    }


class AdmissionTests(unittest.TestCase):
    def test_import_only_and_post_import_noop(self):
        value = plan()
        self.assertEqual(guard.evaluate(value, manifest(), "import"), {"resources": 1, "imports": 1})
        del value["resource_changes"][0]["change"]["importing"]
        value["applyable"] = False
        self.assertEqual(guard.evaluate(value, manifest(), "verify"), {"resources": 1, "imports": 0})

    def test_invalid_plan_versions_and_incomplete(self):
        for field, value in (("terraform_version", "1.14.0"), ("format_version", "1.0"),
                             ("complete", False), ("errored", True), ("applyable", False)):
            with self.subTest(field=field):
                fixture = plan()
                fixture[field] = value
                with self.assertRaises(guard.Refused):
                    guard.evaluate(fixture, manifest(), "import")

    def test_drift_deferred_actions_outputs_and_failed_checks(self):
        for field in ("resource_drift", "deferred_changes", "action_invocations", "output_changes"):
            with self.subTest(field=field):
                fixture = plan()
                fixture[field] = [{"unexpected": True}]
                with self.assertRaises(guard.Refused):
                    guard.evaluate(fixture, manifest(), "import")
        for status in ("unknown", "fail", "error"):
            fixture = plan()
            fixture["checks"] = [{"status": "pass", "instances": [{"status": status}]}]
            with self.assertRaises(guard.Refused):
                guard.evaluate(fixture, manifest(), "import")

    def test_managed_changes_and_state_identity(self):
        for change in (
            {"actions": ["create"]}, {"actions": ["update"]}, {"actions": ["delete"]},
            {"actions": ["delete", "create"]}, {"actions": ["forget"]},
            {"after_unknown": {"id": True}}, {"after": {"id": "other"}},
            {"importing": {"id": "other"}}, {"importing": {"identity": {"id": IDENTITY}}},
        ):
            with self.subTest(change=change):
                fixture = plan()
                fixture["resource_changes"][0]["change"].update(change)
                with self.assertRaises(guard.Refused):
                    guard.evaluate(fixture, manifest(), "import")

    def test_unapproved_or_duplicate_addresses_and_moves(self):
        for change in (
            {"previous_address": "terraform_data.old"}, {"deposed": "old"},
            {"provider_name": "registry.terraform.io/hashicorp/random"},
            {"mode": "data"}, {"address": "terraform_data.unapproved"},
        ):
            fixture = plan()
            fixture["resource_changes"][0].update(change)
            with self.subTest(change=change), self.assertRaises(guard.Refused):
                guard.evaluate(fixture, manifest(), "import")
        fixture = plan()
        fixture["resource_changes"].append(copy.deepcopy(fixture["resource_changes"][0]))
        with self.assertRaises(guard.Refused):
            guard.evaluate(fixture, manifest(), "import")

    def test_planned_tree_must_match_reviewed_identity(self):
        for change in ({"mode": "data"}, {"values": {"id": "wrong"}},
                       {"provider_name": "registry.terraform.io/hashicorp/random"}):
            fixture = plan()
            fixture["planned_values"]["root_module"]["resources"][0].update(change)
            with self.subTest(change=change), self.assertRaises(guard.Refused):
                guard.evaluate(fixture, manifest(), "import")
        fixture = plan()
        fixture["planned_values"]["root_module"]["child_modules"] = [
            {"resources": fixture["planned_values"]["root_module"]["resources"]}
        ]
        with self.assertRaises(guard.Refused):
            guard.evaluate(fixture, manifest(), "import")

    def test_manifest_and_duplicate_json_fields(self):
        fixture = manifest()
        fixture["resources"].append(dict(fixture["resources"][0], address="terraform_data.second"))
        with self.assertRaises(guard.Refused):
            guard.evaluate(plan(), fixture, "import")
        for raw in ('{"schema":1,"schema":1}', '{"resources":[{"address":"a","address":"b"}]}'):
            with self.assertRaises(guard.Refused):
                guard.object_json(raw)
        for value in (None, [], "", "\nfixture"):
            fixture = manifest()
            fixture["resources"][0]["import_id"] = value
            with self.subTest(value=value), self.assertRaises(guard.Refused):
                guard.evaluate(plan(), fixture, "import")

    def test_verification_never_accepts_import_or_applyable_plan(self):
        fixture = plan()
        with self.assertRaises(guard.Refused):
            guard.evaluate(fixture, manifest(), "verify")
        del fixture["resource_changes"][0]["change"]["importing"]
        with self.assertRaises(guard.Refused):
            guard.evaluate(fixture, manifest(), "verify")


if __name__ == "__main__":
    unittest.main()
