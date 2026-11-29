import unittest
from collections import Counter

from scripts.publish_release_statuses import (
    REQUIRED_CHECKS,
    publish_release_statuses,
    validate_workflow_run,
)

REPO = "nexxrt/safkjkgfasgfkdjalkaffa"
SHA = "e50a88157573696b49acf1509ac8631c05edbbdc"
BRANCH = "release-please--branches--main"
MANAGEMENT_URL = f"https://github.com/{REPO}/actions/runs/46309609839"


def workflow_run(workflow: str, job: str, **overrides):
    value = {
        "event": "workflow_dispatch",
        "workflowName": workflow,
        "headBranch": BRANCH,
        "headSha": SHA,
        "status": "completed",
        "conclusion": "success",
        "jobs": [{"name": job, "status": "completed", "conclusion": "success"}],
    }
    value.update(overrides)
    return value


class ReleaseStatusValidationTests(unittest.TestCase):
    def test_accepts_successful_exact_sha_dispatch_and_aggregate_job(self):
        validate_workflow_run(
            workflow_run("CI", "CI / quality-gate"),
            expected_workflow="CI",
            expected_job="CI / quality-gate",
            expected_branch=BRANCH,
            expected_sha=SHA,
        )

    def test_rejects_wrong_event_sha_branch_workflow_or_run_conclusion(self):
        cases = (
            {"event": "pull_request"},
            {"headSha": "a" * 40},
            {"headBranch": "main"},
            {"workflowName": "Nightly"},
            {"status": "in_progress"},
        )
        for overrides in cases:
            with self.subTest(overrides=overrides):
                with self.assertRaises(ValueError):
                    validate_workflow_run(
                        workflow_run("CI", "CI / quality-gate", **overrides),
                        expected_workflow="CI",
                        expected_job="CI / quality-gate",
                        expected_branch=BRANCH,
                        expected_sha=SHA,
                    )

    def test_non_successful_run_or_aggregate_job_is_not_marked_success(self):
        cases = (
            workflow_run("CI", "CI / quality-gate", conclusion="failure"),
            workflow_run(
                "CI",
                "CI / quality-gate",
                jobs=[{"name": "CI / quality-gate", "status": "completed", "conclusion": "failure"}],
            ),
        )
        for run in cases:
            with self.subTest(run=run):
                self.assertFalse(
                    validate_workflow_run(
                        run,
                        expected_workflow="CI",
                        expected_job="CI / quality-gate",
                        expected_branch=BRANCH,
                        expected_sha=SHA,
                    )
                )

    def test_rejects_missing_failed_or_ambiguous_aggregate_job(self):
        cases = (
            [],
            [{"name": "CI / quality-gate", "status": "completed", "conclusion": "failure"}],
            [
                {"name": "CI / quality-gate", "status": "completed", "conclusion": "success"},
                {"name": "CI / quality-gate", "status": "completed", "conclusion": "success"},
            ],
        )
        for jobs in cases:
            with self.subTest(jobs=jobs):
                self.assertFalse(
                    validate_workflow_run(
                        workflow_run("CI", "CI / quality-gate", jobs=jobs),
                        expected_workflow="CI",
                        expected_job="CI / quality-gate",
                        expected_branch=BRANCH,
                        expected_sha=SHA,
                    )
                )

    def test_rejects_noncanonical_release_identity(self):
        with self.assertRaisesRegex(ValueError, "owner/repository"):
            publish_release_statuses(
                repo="https://github.com/nexxrt/safkjkgfasgfkdjalkaffa",
                sha=SHA,
                branch=BRANCH,
                pr_number=25,
                state="pending",
                management_run_url=MANAGEMENT_URL,
                gh_json=lambda _: {},
            )

        with self.assertRaisesRegex(ValueError, "head SHA"):
            publish_release_statuses(
                repo=REPO,
                sha="not-a-sha",
                branch=BRANCH,
                pr_number=25,
                state="pending",
                management_run_url=MANAGEMENT_URL,
                gh_json=lambda _: {},
            )

    def test_pending_statuses_are_published_for_exact_required_contexts(self):
        calls = []

        def fake_gh(args):
            calls.append(args)
            context = next(value.split("=", 1)[1] for value in args if value.startswith("context="))
            state = next(value.split("=", 1)[1] for value in args if value.startswith("state="))
            target_url = next(value.split("=", 1)[1] for value in args if value.startswith("target_url="))
            return {"context": context, "state": state, "target_url": target_url, "creator": {"login": "github-actions[bot]", "type": "Bot"}}

        publish_release_statuses(
            repo=REPO,
            sha=SHA,
            branch=BRANCH,
            pr_number=25,
            state="pending",
            management_run_url=MANAGEMENT_URL,
            gh_json=fake_gh,
        )

        self.assertEqual(len(calls), 2)
        self.assertTrue(all(call[0] == "api" for call in calls))
        self.assertEqual(
            [next(value.split("=", 1)[1] for value in call if value.startswith("context=")) for call in calls],
            [check["context"] for check in REQUIRED_CHECKS],
        )
        self.assertTrue(all("state=pending" in call for call in calls))
        self.assertTrue(all(f"target_url={MANAGEMENT_URL}" in call for call in calls))

    def test_failure_statuses_are_published_per_workflow_and_block_the_release(self):
        calls = []

        def fake_gh(args):
            calls.append(args)
            if args[:2] == ["run", "view"]:
                return (
                    workflow_run("CI", "CI / quality-gate")
                    if args[2] == "101"
                    else workflow_run("Security", "Security / security-gate", conclusion="failure")
                )
            context = next(value.split("=", 1)[1] for value in args if value.startswith("context="))
            state = next(value.split("=", 1)[1] for value in args if value.startswith("state="))
            target_url = next(value.split("=", 1)[1] for value in args if value.startswith("target_url="))
            return {"context": context, "state": state, "target_url": target_url, "creator": {"login": "github-actions[bot]", "type": "Bot"}}

        all_passed = publish_release_statuses(
            repo=REPO,
            sha=SHA,
            branch=BRANCH,
            pr_number=25,
            state="finalize",
            management_run_url=MANAGEMENT_URL,
            ci_run_id="101",
            security_run_id="102",
            gh_json=fake_gh,
        )

        self.assertFalse(all_passed)
        self.assertEqual(len(calls), 4)
        self.assertIn("state=success", calls[2])
        self.assertIn("state=failure", calls[3])

    def test_no_status_is_published_until_both_run_identities_are_valid(self):
        calls = []

        def fake_gh(args):
            calls.append(args)
            if args[:2] == ["run", "view"]:
                run_id = args[2]
                if run_id == "101":
                    return workflow_run("CI", "CI / quality-gate")
                return workflow_run("Security", "Security / security-gate", headSha="b" * 40)
            context = next(value.split("=", 1)[1] for value in args if value.startswith("context="))
            state = next(value.split("=", 1)[1] for value in args if value.startswith("state="))
            target_url = next(value.split("=", 1)[1] for value in args if value.startswith("target_url="))
            return {"context": context, "state": state, "target_url": target_url, "creator": {"login": "github-actions[bot]", "type": "Bot"}}

        with self.assertRaisesRegex(ValueError, "headSha"):
            publish_release_statuses(
                repo=REPO,
                sha=SHA,
                branch=BRANCH,
                pr_number=25,
                state="finalize",
                management_run_url=MANAGEMENT_URL,
                ci_run_id="101",
                security_run_id="102",
                gh_json=fake_gh,
            )

        self.assertEqual(len(calls), 2)
        self.assertTrue(all(call[:2] == ["run", "view"] for call in calls))

    def test_success_statuses_link_to_the_verified_ci_and_security_runs(self):
        calls = []

        def fake_gh(args):
            calls.append(args)
            if args[:2] == ["run", "view"]:
                return (
                    workflow_run("CI", "CI / quality-gate")
                    if args[2] == "101"
                    else workflow_run("Security", "Security / security-gate")
                )
            context = next(value.split("=", 1)[1] for value in args if value.startswith("context="))
            state = next(value.split("=", 1)[1] for value in args if value.startswith("state="))
            target_url = next(value.split("=", 1)[1] for value in args if value.startswith("target_url="))
            return {"context": context, "state": state, "target_url": target_url, "creator": {"login": "github-actions[bot]", "type": "Bot"}}

        all_passed = publish_release_statuses(
            repo=REPO,
            sha=SHA,
            branch=BRANCH,
            pr_number=25,
            state="finalize",
            management_run_url=MANAGEMENT_URL,
            ci_run_id="101",
            security_run_id="102",
            gh_json=fake_gh,
        )

        self.assertTrue(all_passed)
        self.assertEqual([call[:2] for call in calls], [["run", "view"], ["run", "view"], ["api", "--method"], ["api", "--method"]])
        self.assertEqual(Counter(call[2] for call in calls[:2]), Counter({"101": 1, "102": 1}))
        self.assertTrue(all("state=success" in call for call in calls[2:]))
        self.assertIn(f"target_url=https://github.com/{REPO}/actions/runs/101", calls[2])
        self.assertIn(f"target_url=https://github.com/{REPO}/actions/runs/102", calls[3])

    def test_rejects_status_api_response_for_wrong_context_or_creator(self):
        responses = (
            {"context": "unexpected", "creator": {"login": "github-actions[bot]", "type": "Bot"}},
            {"context": "CI / quality-gate", "creator": {"login": "nexxrt", "type": "User"}},
        )
        for response in responses:
            with self.subTest(response=response):
                def fake_gh(args):
                    context = next(value.split("=", 1)[1] for value in args if value.startswith("context="))
                    state = next(value.split("=", 1)[1] for value in args if value.startswith("state="))
                    target_url = next(value.split("=", 1)[1] for value in args if value.startswith("target_url="))
                    return {"state": state, "target_url": target_url, **response}

                with self.assertRaisesRegex(ValueError, "GitHub did not confirm"):
                    publish_release_statuses(
                        repo=REPO,
                        sha=SHA,
                        branch=BRANCH,
                        pr_number=25,
                        state="pending",
                        management_run_url=MANAGEMENT_URL,
                        gh_json=fake_gh,
                    )


if __name__ == "__main__":
    unittest.main()
