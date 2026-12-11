"""CLI integration tests using real disposable Git histories, no network."""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "upstream_admission.py"
UPSTREAM_REF = "refs/remotes/upstream/main"


class UpstreamAdmissionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Test Contributor")
        self.git("config", "user.email", "test@example.invalid")
        self.git("remote", "add", "upstream", "https://github.com/nexxrt/safkjkgfasgfkdjalkaffa")
        self.write("FOUNDERS_AGREEMENT.md", "Synthetic agreement fixture\n")
        self.write("feature file.txt", "base\n")
        self.write("fork-only.txt", "base\n")
        self.write("remove.txt", "obsolete\n")
        self.base = self.commit("base")
        self.write("feature file.txt", "feature\n")
        self.write("fork-only.txt", "private change\n")
        self.write("new.txt", "addition\n")
        (self.repo / "remove.txt").unlink()
        self.source = self.commit("fork feature")
        self.git("checkout", "-q", "--detach", self.base)
        self.write("feature file.txt", "feature\n")
        self.write("new.txt", "addition\n")
        (self.repo / "remove.txt").unlink()
        self.write("upstream-only.txt", "unrelated\n")
        self.head = self.commit("upstream integration")
        self.git("update-ref", UPSTREAM_REF, self.head)

    def git(self, *args: str) -> str:
        return subprocess.check_output(["git", *args], cwd=self.repo, text=True).strip()

    def write(self, name: str, data: str) -> None:
        (self.repo / name).write_text(data, encoding="utf-8")

    def commit(self, message: str) -> str:
        self.git("add", "-A")
        self.git("commit", "-qm", message)
        return self.git("rev-parse", "HEAD")

    def run_cli(self, *args: str, ok: bool = True):
        result = subprocess.run([sys.executable, str(SCRIPT), *args], cwd=self.repo,
                                text=True, capture_output=True)
        if ok:
            self.assertEqual(result.returncode, 0, result.stderr)
            return json.loads(result.stdout)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertEqual(result.stdout, "")
        self.assertIn("Admission evidence rejected", result.stderr)
        return result

    def prepare(self, paths=("feature file.txt",), *, base=None, head=None, ok=True):
        args = ["prepare", "--source-base", base or self.base,
                "--source-head", head or self.source,
                "--agreement-revision", self.base, "--holder", "author-a", "--holder", "author-b"]
        for path in paths:
            args += ["--path", path]
        return self.run_cli(*args, ok=ok)

    def consents(self, candidate):
        return [
            {"holder": h, "evidence": f"synthetic-evidence-{h}",
             "candidate_sha256": candidate["candidate_sha256"], "authorised": True}
            for h in candidate["declared_rights_holders"]
        ]

    def record(self, candidate, consents=None, *, head=None, base=None, ref=UPSTREAM_REF, ok=True):
        cpath = self.root / "candidate.json"
        epath = self.root / "consents.json"
        cpath.write_text(json.dumps(candidate), encoding="utf-8")
        epath.write_text(json.dumps(self.consents(candidate) if consents is None else consents), encoding="utf-8")
        return self.run_cli("record", "--candidate", str(cpath), "--consents", str(epath),
                            "--upstream-base", base or self.base, "--upstream-head", head or self.head,
                            "--upstream-main-ref", ref, ok=ok)

    def test_partial_transfer_records_exact_scope_without_grant(self):
        candidate = self.prepare(("feature file.txt", "new.txt", "remove.txt"))
        self.assertEqual(candidate["status"], "candidate_not_admitted")
        self.assertEqual(set(candidate["changes"]), {"feature file.txt", "new.txt", "remove.txt"})
        self.assertNotIn("fork-only.txt", candidate["changes"])
        self.assertEqual(candidate, self.prepare(("remove.txt", "new.txt", "feature file.txt")))
        self.assertEqual(candidate["changes"]["remove.txt"]["new_mode"], "000000")
        record = self.record(candidate)
        self.assertEqual(record["status"], "pending_evidence_review")
        self.assertIsNone(record["effective_at"])
        self.assertEqual(record["upstream_head"], self.head)
        self.assertEqual(record["other_upstream_changed_paths_not_admitted"], ["upstream-only.txt"])
        self.assertEqual(record["candidate"], candidate)
        self.assertNotEqual(self.source, self.head)

    def test_unintegrated_fork_change_is_rejected(self):
        self.record(self.prepare(("fork-only.txt",)), ok=False)

    def test_changed_blob_rejected_even_when_path_matches(self):
        self.write("feature file.txt", "different\n")
        head = self.commit("different integration")
        self.git("update-ref", UPSTREAM_REF, head)
        self.record(self.prepare(), head=head, ok=False)

    def test_unmerged_and_wrong_upstream_rejected(self):
        candidate = self.prepare()
        self.record(candidate, head=self.source, ok=False)
        self.record(candidate, ref="refs/heads/main", ok=False)
        self.git("remote", "set-url", "upstream", "https://github.com/Forexpuk/hypercord")
        self.record(candidate, ok=False)

    def test_missing_or_mismatched_consent_rejected(self):
        candidate = self.prepare()
        consent = self.consents(candidate)
        self.record(candidate, consent[:1], ok=False)
        self.record(candidate, consent + [consent[0]], ok=False)
        self.record(candidate, [{**consent[0], "authorised": False}, consent[1]], ok=False)
        self.record(candidate, [{**consent[0], "candidate_sha256": "0"*64}, consent[1]], ok=False)
        self.record(candidate, [{**consent[0], "evidence": ""}, consent[1]], ok=False)

    def test_tampered_candidate_rejected(self):
        candidate = self.prepare()
        consent = self.consents(candidate)
        candidate["changes"]["feature file.txt"]["new_blob"] = "0"*40
        self.record(candidate, consent, ok=False)

    def test_invalid_source_range_and_scope_rejected(self):
        self.prepare(("not-changed.txt",), ok=False)
        self.prepare(("feature file.txt", "feature file.txt"), ok=False)
        self.prepare(base=self.source, head=self.base, ok=False)
        self.prepare(base="HEAD", ok=False)

    def test_side_branch_commit_is_not_the_main_integration(self):
        candidate = self.prepare(("feature file.txt",))
        self.git("merge", "--no-ff", "-s", "ours", "-qm", "record history without importing private work", self.source)
        tip = self.git("rev-parse", "HEAD")
        self.git("update-ref", UPSTREAM_REF, tip)
        self.record(candidate, head=self.source, ok=False)
        self.record(self.prepare(("fork-only.txt",)), head=self.source, ok=False)
        # The real integration on main remains valid.
        self.record(candidate)
        # A side-branch commit cannot be used as the main baseline either.
        self.record(candidate, base=self.source, head=tip, ok=False)

    def test_real_two_parent_merge_can_supply_mainline_evidence(self):
        candidate = self.prepare(("feature file.txt", "fork-only.txt"))
        self.git("checkout", "-q", "--detach", self.base)
        self.git("merge", "--no-ff", "-qm", "agreed upstream merge", self.source)
        merged = self.git("rev-parse", "HEAD")
        self.git("update-ref", UPSTREAM_REF, merged)
        record = self.record(candidate, head=merged)
        self.assertEqual(record["upstream_head"], merged)
        self.assertIsNone(record["effective_at"])

    def test_later_main_commits_do_not_change_integration_evidence(self):
        self.write("unrelated-later.txt", "later\n")
        tip = self.commit("later upstream work")
        self.git("update-ref", UPSTREAM_REF, tip)
        record = self.record(self.prepare())
        self.assertEqual(record["observed_local_upstream_main"], tip)
        self.assertEqual(record["upstream_head"], self.head)
        self.assertIsNone(record["effective_at"])


if __name__ == "__main__":
    unittest.main()
