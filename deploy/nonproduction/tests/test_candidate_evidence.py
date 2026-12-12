import copy
import hashlib
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import candidate_evidence as evidence
import deploy_candidate as client

SOURCE = "a" * 40
RUN = 123456
ATTEMPT = 2
BUILD = "https://github.com/Forexpuk/hypercord/actions/runs/123455/attempts/1"


def digest(char):
    return "sha256:" + char * 64


def candidate():
    return {
        "schema": 3, "repository": evidence.REPO, "run_id": RUN, "run_attempt": ATTEMPT,
        "oci_build_invocation": BUILD, "workflow_sha": SOURCE, "oci_build_workflow_sha": SOURCE,
        "source_sha": SOURCE, "release_tag": "v1.2.3", "index_digest": digest("b"),
        "runtime_tested_platform": "amd64",
        "platforms": {"amd64": {"manifest": digest("c"), "image": digest("d")},
                      "arm64": {"manifest": digest("e"), "image": digest("f")}},
    }


class CandidateEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.record = candidate()
        repo = {"full_name": evidence.REPO, "id": 100}
        self.run = {"id": RUN, "run_attempt": ATTEMPT, "repository": repo,
                    "head_repository": dict(repo), "head_branch": "main",
                    "head_sha": SOURCE, "path": evidence.WORKFLOW,
                    "event": "workflow_dispatch", "status": "completed", "conclusion": "success"}
        self.job = {
            "name": evidence.JOB, "run_id": RUN, "run_attempt": ATTEMPT,
            "head_sha": SOURCE, "status": "completed", "conclusion": "success",
            "steps": [{"name": name, "status": "completed", "conclusion": "success"} for name in (
                "Verify trusted provenance and pull exact candidate without build or tag resolution",
                "Run disposable same-host, HTTPS and media acceptance on candidate",
                "Record verified candidate evidence", "Upload immutable candidate evidence")],
        }
        self.update_archive()
        self.path = f"actions/runs/{RUN}"

    def update_archive(self, name="candidate.json", raw=None):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr(name, json.dumps(self.record) if raw is None else raw)
        self.archive = stream.getvalue()
        self.artifact = {"name": f"release-candidate-{RUN}-{ATTEMPT}", "id": 101,
                         "expired": False, "size_in_bytes": len(self.archive),
                         "digest": "sha256:" + hashlib.sha256(self.archive).hexdigest(),
                         "workflow_run": {"id": RUN, "head_sha": SOURCE, "head_branch": "main",
                                          "repository_id": 100, "head_repository_id": 100}}

    def api(self, path):
        if path == self.path:
            return copy.deepcopy(self.run)
        if path == f"{self.path}/attempts/{ATTEMPT}/jobs?per_page=100":
            return {"total_count": 1, "jobs": [copy.deepcopy(self.job)]}
        if path == f"{self.path}/artifacts?per_page=100":
            return {"total_count": 1, "artifacts": [copy.deepcopy(self.artifact)]}
        raise AssertionError(path)

    def download(self, path):
        self.assertEqual(path, "actions/artifacts/101/zip")
        return self.archive

    def verify(self):
        return evidence.resolve(RUN, ATTEMPT, self.api, self.download)

    def test_exact_record(self):
        self.assertEqual(self.verify(), self.record)

    def test_client_failure_does_not_invalidate_successful_runtime_candidate(self):
        self.run["conclusion"] = "failure"
        self.assertEqual(self.verify(), self.record)

    def test_release_identity_changes_denied(self):
        for key, value in {
            "id": 1, "run_attempt": 3, "head_branch": "feature/test",
            "path": ".github/workflows/ci.yml", "event": "pull_request",
            "status": "in_progress", "conclusion": "cancelled",
            "head_repository": {"full_name": "other/repo", "id": 2},
        }.items():
            with self.subTest(key=key):
                original = self.run[key]
                self.run[key] = value
                with self.assertRaises(evidence.Invalid):
                    self.verify()
                self.run[key] = original

    def test_job_failure_skip_and_wrong_attempt(self):
        for key, value in {"conclusion": "skipped", "run_attempt": 1, "head_sha": "0"*40}.items():
            with self.subTest(key=key):
                original = self.job[key]
                self.job[key] = value
                with self.assertRaises(evidence.Invalid):
                    self.verify()
                self.job[key] = original
        self.job["steps"][1]["conclusion"] = "skipped"
        with self.assertRaises(evidence.Invalid):
            self.verify()

    def test_artifact_metadata_and_bytes(self):
        for key, value in {"expired": True, "size_in_bytes": 1000000,
                           "digest": digest("0"), "name": "other"}.items():
            original = self.artifact[key]
            self.artifact[key] = value
            with self.subTest(key=key), self.assertRaises(evidence.Invalid):
                self.verify()
            self.artifact[key] = original
        self.archive = self.archive[:-1] + bytes([self.archive[-1] ^ 1])
        with self.assertRaises(evidence.Invalid):
            self.verify()

    def test_archive_shape_and_candidate_subject(self):
        self.update_archive("../candidate.json")
        with self.assertRaises(evidence.Invalid):
            self.verify()
        self.update_archive(raw='{"schema":1,"schema":1}')
        with self.assertRaises(evidence.Invalid):
            self.verify()
        for key, value in {"source_sha": "0"*40, "run_attempt": 1,
                           "runtime_tested_platform": "arm64", "index_digest": "latest"}.items():
            original = self.record[key]
            self.record[key] = value
            self.update_archive()
            with self.subTest(key=key), self.assertRaises(evidence.Invalid):
                self.verify()
            self.record[key] = original

    def test_versioned_candidate_requires_verified_build_identity(self):
        self.assertEqual(self.verify()["oci_build_invocation"], BUILD)
        for value in (None, 123, "", "--resolve-invocation", BUILD + "\n", BUILD + "/",
                      BUILD.replace("Forexpuk", "Other"), BUILD.replace("/attempts/1", "/attempts/01")):
            with self.subTest(value=value):
                self.record["oci_build_invocation"] = value
                self.update_archive()
                with self.assertRaises(evidence.Invalid):
                    self.verify()
        self.record.pop("oci_build_invocation")
        self.record["schema"] = 1
        self.update_archive()
        with self.assertRaises(evidence.Invalid):
            self.verify()
        self.record["oci_build_invocation"] = BUILD
        self.update_archive()
        with self.assertRaises(evidence.Invalid):
            self.verify()
        self.record["schema"] = 3
        self.update_archive()
        self.assertEqual(self.verify()["oci_build_invocation"], BUILD)

    def test_explicit_workflow_identities_are_mandatory_and_historical_admission_remains_closed(self):
        expected = dict(self.record, schema=3, workflow_sha=SOURCE, oci_build_workflow_sha=SOURCE)
        self.record = expected.copy()
        self.update_archive()
        self.assertEqual(self.verify(), expected)
        for field in ('workflow_sha', 'oci_build_workflow_sha'):
            for value in (None, '', 'b'*40, SOURCE+'\n', 1):
                with self.subTest(field=field, value=value):
                    self.record = dict(expected, **{field:value})
                    self.update_archive()
                    with self.assertRaises(evidence.Invalid):
                        self.verify()
            self.record = expected.copy()
            self.record.pop(field)
            self.update_archive()
            with self.assertRaises(evidence.Invalid):
                self.verify()
        self.record = dict(expected, source_sha='b'*40)
        self.update_archive()
        with self.assertRaises(evidence.Invalid):
            self.verify()
        self.record = dict(expected, schema=2)
        self.update_archive()
        with self.assertRaises(evidence.Invalid):
            self.verify()

    def test_replaced_attempt_during_verification(self):
        reads = 0

        def api(path):
            nonlocal reads
            result = self.api(path)
            if path == self.path:
                reads += 1
                if reads == 2:
                    result["run_attempt"] += 1
            return result
        with self.assertRaises(evidence.Invalid):
            evidence.resolve(RUN, ATTEMPT, api, self.download)

    def test_environment_branch_and_reviewer_policy(self):
        info = {"name": "development", "deployment_branch_policy": {
            "protected_branches": False, "custom_branch_policies": True},
            "can_admins_bypass": False,
            "protection_rules": [{"type": "required_reviewers", "prevent_self_review": True,
                                  "reviewers": [{"type": "User", "reviewer": {"id": 10}}]}]}
        policies = {"total_count": 1, "branch_policies": [{"name": "main", "type": "branch"}]}
        evidence.validate_environment("development", info, policies)
        for key, value in (("name", "*"), ("type", "tag")):
            original = policies["branch_policies"][0][key]
            policies["branch_policies"][0][key] = value
            with self.assertRaises(evidence.Invalid):
                evidence.validate_environment("development", info, policies)
            policies["branch_policies"][0][key] = original
        info["protection_rules"][0]["prevent_self_review"] = False
        with self.assertRaises(evidence.Invalid):
            evidence.validate_environment("development", info, policies)
        info["protection_rules"][0]["prevent_self_review"] = True
        info["protection_rules"][0]["reviewers"] = []
        with self.assertRaises(evidence.Invalid):
            evidence.validate_environment("development", info, policies)

    def test_environment_admin_bypass_enforcement(self):
        # Base valid environment info
        base_info = {"name": "development", "deployment_branch_policy": {
            "protected_branches": False, "custom_branch_policies": True},
            "protection_rules": [{"type": "required_reviewers", "prevent_self_review": True,
                                  "reviewers": [{"type": "User", "reviewer": {"id": 10}}]}]}
        policies = {"total_count": 1, "branch_policies": [{"name": "main", "type": "branch"}]}

        # Explicit false should pass
        info = dict(base_info, can_admins_bypass=False)
        evidence.validate_environment("development", info, policies)

        # True must reject
        info = dict(base_info, can_admins_bypass=True)
        with self.assertRaises(evidence.Invalid):
            evidence.validate_environment("development", info, policies)

        # Missing field must reject (fail-closed)
        info = dict(base_info)
        info.pop("can_admins_bypass", None)
        with self.assertRaises(evidence.Invalid):
            evidence.validate_environment("development", info, policies)

    def test_manifest_emitter_checks_tested_image(self):
        env = {
            "GITHUB_REPOSITORY": evidence.REPO, "GITHUB_REF": "refs/heads/main",
            "GITHUB_SHA": SOURCE, "GITHUB_WORKFLOW_SHA": SOURCE, "RELEASE_SHA": SOURCE, "GITHUB_RUN_ID": str(RUN),
            "GITHUB_RUN_ATTEMPT": str(ATTEMPT), "RELEASE_TAG": "v1.2.3",
            "INDEX_DIGEST": digest("b"), "OCI_BUILD_INVOCATION": BUILD, "OCI_BUILD_WORKFLOW_SHA": SOURCE, "AMD64_MANIFEST": digest("c"),
            "AMD64_IMAGE": digest("d"), "ARM64_MANIFEST": digest("e"),
            "ARM64_IMAGE": digest("f"), "TESTED_IMAGE": digest("d"),
        }
        with patch.dict("os.environ", env, clear=True):
            self.assertEqual(evidence.record_from_env(), self.record)
        with patch.dict("os.environ", dict(env, TESTED_IMAGE=digest("f")), clear=True):
            with self.assertRaises(evidence.Invalid):
                evidence.record_from_env()
        for field in ("GITHUB_WORKFLOW_SHA", "OCI_BUILD_WORKFLOW_SHA"):
            with self.subTest(field=field), patch.dict("os.environ", dict(env, **{field: "b"*40}), clear=True):
                with self.assertRaises(evidence.Invalid):
                    evidence.record_from_env()
            missing = dict(env)
            missing.pop(field)
            with self.subTest(missing=field), patch.dict("os.environ", missing, clear=True):
                with self.assertRaises(KeyError):
                    evidence.record_from_env()


class DeploymentReceiptTests(unittest.TestCase):
    def setUp(self):
        self.candidate = candidate()
        self.request = client.make_request("dev", self.candidate, "a"*32, "none")
        self.receipt = {"phase": "ready", "environment": "dev", "project": "hypercord-dev",
                        "digest": digest("b"), "source_sha": SOURCE, "image_id": digest("d"),
                        "approval_id": "a"*32, "deployment_id": "1"*32,
                        "container_id": "2"*64, "network_id": "3"*64,
                        "started_at": "2026-12-11T00:00:00.123456789Z"}

    def test_exact_running_candidate(self):
        client.verify_receipt(self.receipt, self.request, self.candidate)
        # ARM64 identity is allowed; its metadata is verified, not runtime-tested by CI.
        client.verify_receipt(dict(self.receipt, image_id=digest("f")), self.request, self.candidate)

    def test_wrong_receipt_subject(self):
        for key, value in {"phase": "pending", "environment": "stage", "project": "deploy",
                           "digest": digest("0"), "image_id": digest("0"), "source_sha": "0"*40,
                           "approval_id": "0"*32, "started_at": "", "container_id": ""}.items():
            with self.subTest(key=key), self.assertRaises(evidence.Invalid):
                client.verify_receipt(dict(self.receipt, **{key: value}), self.request, self.candidate)

    def test_fixed_ssh_command_and_pinned_key(self):
        command = client.ssh_command("example.invalid", "stage", "/tmp/key", "/tmp/known_hosts")
        self.assertEqual(command[-2:], ["hypercord-stage-deploy@example.invalid", "deploy"])
        self.assertIn("StrictHostKeyChecking=yes", command)
        self.assertIn("UserKnownHostsFile=/tmp/known_hosts", command)
        self.assertIn("GlobalKnownHostsFile=/dev/null", command)
        for host in ("-oProxyCommand=bad", "user@example.invalid", "example.invalid:22", "a\nb"):
            with self.assertRaises(evidence.Invalid):
                client.ssh_command(host, "stage", "/tmp/key", "/tmp/known_hosts")


if __name__ == "__main__":
    unittest.main()
