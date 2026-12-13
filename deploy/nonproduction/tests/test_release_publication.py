"""Publication policy regressions; real local Git and synthetic GitHub API state."""
import copy
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import candidate_evidence as ce
import publication_evidence as pe
import publish_release as pr
import release_bundle as rb
from promote_candidate import publication_record
from test_candidate_evidence import candidate, digest, RUN, ATTEMPT, SOURCE


def bundle(directory, subject):
    for name in rb.PAYLOADS:
        (directory / name).write_bytes(("synthetic release fixture " + name).encode())
    (directory / "RELEASE_NOTES.md").write_text("Reviewed release notes\n")
    for name in rb.CHECKSUMS:
        payload = name.removesuffix(".sha256")
        (directory / name).write_text(rb.file_identity(directory / payload)["sha256"][7:]
                                      + "  " + payload + "\n")
    (directory / "SHA256SUMS").write_text("".join(
        rb.file_identity(directory / name)["sha256"][7:] + "  " + name + "\n"
        for name in rb.PAYLOADS))
    return rb.record(directory, subject)


def record_for(subject, manifest_digest, promotion_run=654321, attempt=1):
    return {"schema": 1, "repository": ce.REPO, "candidate": subject,
            "promotion_run_id": promotion_run, "promotion_run_attempt": attempt,
            "promotion_source_sha": "d"*40, "client_artifacts_digest": manifest_digest}


class DraftLookupTests(unittest.TestCase):
    def test_exact_draft_only_and_api_failure(self):
        script = Path(rb.__file__).with_name("read-release-draft.sh")
        with tempfile.TemporaryDirectory() as temp:
            fake = Path(temp) / "gh"
            fake.write_text('#!/bin/sh\nprintf "%s\\n" "$FIXTURE"\nexit "$FIXTURE_STATUS"\n')
            fake.chmod(0o700)
            base = dict(os.environ, PATH=temp + ":" + os.environ["PATH"],
                        GH_TOKEN="synthetic-read-token", GITHUB_REPOSITORY=ce.REPO)
            exact = {"id": 1, "tag_name": "v1.2.3", "draft": True, "prerelease": False, "body": "notes"}
            for payload, status, expected in (
                ([exact], "0", 0), ([], "0", 1), ([dict(exact, draft=False)], "0", 1),
                ([exact, exact], "0", 1), ([exact], "1", 1),
            ):
                with self.subTest(payload=payload, status=status):
                    result = subprocess.run(["bash", str(script), "v1.2.3"],
                                            env=dict(base, FIXTURE=json.dumps(payload), FIXTURE_STATUS=status),
                                            capture_output=True, timeout=5)
                    self.assertEqual(result.returncode == 0, expected == 0, result.stderr)
                    if expected == 0:
                        self.assertEqual(json.loads(result.stdout)["body"], "notes")


class BundleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.subject = candidate()
        self.approved = bundle(self.directory, self.subject)

    def verify(self, subject=None, approved=None):
        return rb.verify(self.directory, subject or self.subject, approved or self.approved)

    def test_exact_bundle(self):
        self.assertEqual(self.verify()["index_digest"], self.subject["index_digest"])
        self.assertEqual(set(self.verify()["files"]), rb.FILES)

    def test_required_notice_files_are_bound_to_approved_manifest(self):
        notices = ("HyperCord-windows-notices.zip", "hypercord-go-LICENSE.txt",
                   "hypercord-go-PATENTS.txt", "hypercord-go-THIRD_PARTY_NOTICES.txt")
        manifest = self.verify()
        for filename in notices:
            with self.subTest(filename=filename):
                path = self.directory / filename
                original = path.read_bytes()
                self.assertIn(filename, manifest["files"])
                path.unlink()
                with self.assertRaises(ce.Invalid):
                    self.verify()
                path.write_bytes(original + b"changed")
                with self.assertRaises(ce.Invalid):
                    self.verify()
                path.write_bytes(original)
                self.verify()

    def test_bundle_binds_oci_build_invocation_and_version(self):
        self.assertEqual(self.verify()["oci_build_invocation"], self.subject["oci_build_invocation"])
        with self.assertRaises(ce.Invalid):
            self.verify(subject=dict(self.subject, schema=1))
        self.assertEqual(self.verify()["workflow_sha"], self.subject["workflow_sha"])
        self.assertEqual(self.verify()["oci_build_workflow_sha"], self.subject["oci_build_workflow_sha"])
        for field in ("workflow_sha", "oci_build_workflow_sha"):
            with self.subTest(field=field), self.assertRaises(ce.Invalid):
                self.verify(subject=dict(self.subject, **{field: "c"*40}))
        other = dict(self.subject, oci_build_invocation="https://github.com/Forexpuk/hypercord/actions/runs/99/attempts/1")
        with self.assertRaises(ce.Invalid):
            self.verify(subject=other)
        path = self.directory / rb.MANIFEST
        legacy = json.loads(path.read_text())
        legacy["schema"] = 1
        legacy.pop("oci_build_invocation")
        path.write_text(json.dumps(legacy))
        with self.assertRaises(ce.Invalid):
            self.verify(approved=rb.file_identity(path)["sha256"])

    def test_wrong_approval_or_attempt(self):
        for subject in (dict(self.subject, run_attempt=3), dict(self.subject, source_sha="0"*40),
                        dict(self.subject, index_digest=digest("9"))):
            with self.subTest(subject=subject), self.assertRaises(ce.Invalid):
                self.verify(subject)
        with self.assertRaises(ce.Invalid):
            self.verify(approved=digest("0"))

    def test_tampering_and_missing_extra_files(self):
        artifact = self.directory / rb.PAYLOADS[0]
        original = artifact.read_bytes()
        artifact.write_bytes(original + b"changed")
        with self.assertRaises(ce.Invalid):
            self.verify()
        artifact.write_bytes(original)
        self.verify()
        artifact.unlink()
        with self.assertRaises(ce.Invalid):
            self.verify()
        artifact.write_bytes(original)
        (self.directory / "unexpected.txt").write_text("unreviewed")
        with self.assertRaises(ce.Invalid):
            self.verify()

    def test_symlink_and_inconsistent_checksum_denied(self):
        artifact = self.directory / rb.PAYLOADS[0]
        data = artifact.read_bytes()
        artifact.unlink()
        with tempfile.TemporaryDirectory() as external:
            path = Path(external) / "same-bytes"
            path.write_bytes(data)
            artifact.symlink_to(path)
            with self.assertRaises(ce.Invalid):
                self.verify()
        artifact.unlink()
        artifact.write_bytes(data)
        (self.directory / "SHA256SUMS").write_text("invalid")
        with self.assertRaises(ce.Invalid):
            self.verify()

    def test_public_record_excludes_private_host_evidence(self):
        receipt = {"client_artifacts_digest": self.approved, "lease_id": "private",
                   "approval_sha256": "private", "promotion_id": "private"}
        record = publication_record(self.subject, receipt, {
            "GITHUB_REPOSITORY": ce.REPO, "GITHUB_REF": "refs/heads/main",
            "GITHUB_SHA": "d"*40, "GITHUB_RUN_ID": "654321", "GITHUB_RUN_ATTEMPT": "1"})
        self.assertEqual(record, record_for(self.subject, self.approved))
        self.assertNotIn("private", json.dumps(record))


class PublicationEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.candidate = candidate()
        self.record = record_for(self.candidate, digest("8"))
        self.promotion_id = self.record["promotion_run_id"]
        repo = {"id": 100, "full_name": ce.REPO}
        self.release = {"id": RUN, "run_number": 10, "run_attempt": ATTEMPT, "repository": repo,
                        "head_repository": dict(repo), "head_sha": SOURCE, "head_branch": "main",
                        "path": ce.WORKFLOW, "event": "workflow_dispatch", "status": "completed",
                        "conclusion": "success"}
        self.promotion = dict(self.release, id=self.promotion_id, run_number=12, run_attempt=1,
                              path=pe.PROMOTION_WORKFLOW, head_sha="d"*40)
        self.listing = [{"id": self.promotion_id, "run_number": 12}]
        self.release_jobs = [
            self.job(self.release, ce.JOB, (
                "Verify trusted provenance and pull exact candidate without build or tag resolution",
                "Run disposable same-host, HTTPS and media acceptance on candidate",
                "Record verified candidate evidence", "Upload immutable candidate evidence")),
            self.job(self.release, pe.BUNDLE_JOB, (
                "Validate source SBOM identity", "Download exact source SBOM", "Verify and retain source SBOM",
                "Generate artifact checksums", "Scan release binaries and packaged files with YARA-X",
                "Record exact release bundle manifest", "Record source binding for client manifest",
                "Attest release artifacts", "Attest source binding for client manifest",
                "Verify client manifest provenance and source binding before custody",
                "Upload immutable candidate publication bundle")),
            self.job(self.release, pe.SBOM_JOB, (
                "Verify exact release checkout", "Generate source SBOM including development dependencies",
                "Record source SBOM identity", "Upload immutable source SBOM")),
        ]
        self.promotion_jobs = [self.job(self.promotion, pe.PROMOTION_JOB, (
            "Reverify candidate and policy after Environment approval",
            "Resolve exact release bundle for retention",
            "Download original client bundle for retention",
            "Verify retained client manifest and provenance",
            "Retain authenticated candidate record",
            "Retain exact client bundle",
            "Confirm retained evidence before production mutation",
            "Promote exact candidate through host-side signed acceptance gate",
            "Verify public production HTTPS endpoint",
            "Upload public build-only promotion evidence"))]
        self.release_artifact, self.release_bytes = self.archive(
            self.release, 101, "release-candidate", "candidate.json", self.candidate)
        self.promotion_artifact, self.promotion_bytes = self.archive(
            self.promotion, 102, "release-promotion", "publication.json", self.record)
        self.bundle_artifact = dict(self.release_artifact, id=103,
                                    name=f"release-bundle-{RUN}-{ATTEMPT}", size_in_bytes=1000000)
        self.retained_candidate, self.retained_bytes = self.archive(
            self.promotion, 104, "retained-candidate", "candidate.json", self.candidate)
        self.retained_bundle = dict(self.retained_candidate, id=105,
                                    name=f"retained-bundle-{self.promotion_id}-1", size_in_bytes=1000000)

    @staticmethod
    def job(run, name, steps):
        return {"name": name, "run_id": run["id"], "run_attempt": run["run_attempt"],
                "head_sha": run["head_sha"], "status": "completed", "conclusion": "success",
                "steps": [{"name": step, "status": "completed", "conclusion": "success"} for step in steps]}

    @staticmethod
    def archive(run, artifact_id, prefix, filename, record):
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w") as archive:
            archive.writestr(filename, json.dumps(record))
        raw = stream.getvalue()
        return ({"name": f"{prefix}-{run['id']}-{run['run_attempt']}", "id": artifact_id,
                 "expired": False, "size_in_bytes": len(raw), "digest": "sha256:"+hashlib.sha256(raw).hexdigest(),
                 "workflow_run": {"id": run["id"], "head_sha": run["head_sha"], "head_branch": "main",
                                  "repository_id": 100, "head_repository_id": 100}}, raw)

    def api(self, path):
        if path.startswith("actions/workflows/production-promotion.yml/runs?"):
            return {"workflow_runs": copy.deepcopy(self.listing)}
        for run, jobs, artifacts in (
            (self.release, self.release_jobs, [self.release_artifact, self.bundle_artifact]),
            (self.promotion, self.promotion_jobs, [self.promotion_artifact, self.retained_candidate, self.retained_bundle]),
        ):
            prefix = f"actions/runs/{run['id']}"
            if path == prefix:
                return copy.deepcopy(run)
            if path == f"{prefix}/attempts/{run['run_attempt']}/jobs?per_page=100":
                return {"total_count": len(jobs), "jobs": copy.deepcopy(jobs)}
            if path == f"{prefix}/artifacts?per_page=100":
                return {"total_count": len(artifacts), "artifacts": copy.deepcopy(artifacts)}
        raise AssertionError(path)

    def download(self, path):
        return {"actions/artifacts/101/zip": self.release_bytes,
                "actions/artifacts/102/zip": self.promotion_bytes,
                "actions/artifacts/104/zip": self.retained_bytes}[path]

    def resolve(self):
        return pe.resolve_publication(self.promotion_id, 1, api=self.api, download=self.download)

    def test_exact_promotion_and_bundle(self):
        self.assertEqual(self.resolve(), self.record)
        self.assertEqual(pe.resolve_bundle(self.record, api=self.api)["id"], 105)
        for step in self.release_jobs[1]["steps"]:
            if step["name"] in ("Record source binding for client manifest",
                                "Attest source binding for client manifest",
                                "Verify client manifest provenance and source binding before custody"):
                with self.subTest(step=step["name"]):
                    step["conclusion"] = "skipped"
                    with self.assertRaises(ce.Invalid):
                        pe.resolve_bundle(self.record, api=self.api)
                    step["conclusion"] = "success"
        self.assertEqual(pe.resolve_bundle(self.record, api=self.api)["id"], 105)

    def test_original_bundle_requires_exact_sbom_producer_and_transfer(self):
        self.assertEqual(pe.resolve_bundle(self.record, api=self.api)["id"], 105)
        for job in self.release_jobs[1:]:
            for step in job["steps"]:
                if "SBOM" not in step["name"] and job["name"] != pe.SBOM_JOB:
                    continue
                with self.subTest(job=job["name"], step=step["name"]):
                    step["conclusion"] = "skipped"
                    with self.assertRaises(ce.Invalid):
                        pe.resolve_bundle(self.record, api=self.api)
                    step["conclusion"] = "success"
        producer = self.release_jobs.pop()
        with self.assertRaises(ce.Invalid):
            pe.resolve_bundle(self.record, api=self.api)
        self.release_jobs.append(producer)
        producer["run_attempt"] -= 1
        with self.assertRaises(ce.Invalid):
            pe.resolve_bundle(self.record, api=self.api)
        producer["run_attempt"] += 1
        self.assertEqual(pe.resolve_bundle(self.record, api=self.api)["id"], 105)

    def test_publication_requires_external_https_probe(self):
        self.promotion_jobs[0]["steps"] = [step for step in self.promotion_jobs[0]["steps"]
                                           if step["name"] != "Verify public production HTTPS endpoint"]
        with self.assertRaises(ce.Invalid):
            self.resolve()

    def test_expired_original_artifacts_do_not_block_retained_publication(self):
        self.release_artifact["expired"] = True
        self.bundle_artifact["expired"] = True
        self.assertEqual(self.resolve(), self.record)
        self.assertEqual(pe.resolve_bundle(self.record, api=self.api)["id"], 105)
        self.retained_candidate["expired"] = True
        with self.assertRaises(ce.Invalid):
            self.resolve()

    def test_retention_readback_requires_exact_ids_and_minimum_window(self):
        from datetime import datetime, timedelta, timezone
        now = datetime.now(timezone.utc)
        self.promotion["status"] = "in_progress"
        for item in (self.retained_candidate, self.retained_bundle):
            item["expires_at"] = (now + timedelta(days=31)).isoformat()
        env = {"GITHUB_RUN_ID": str(self.promotion_id), "GITHUB_RUN_ATTEMPT": "1",
               "GITHUB_SHA": self.promotion["head_sha"]}
        def api(path):
            if path == "actions/artifacts/104":
                return copy.deepcopy(self.retained_candidate)
            if path == "actions/artifacts/105":
                return copy.deepcopy(self.retained_bundle)
            return self.api(path)
        pe.confirm_custody("104", "105", env=env, api=api, now=now)
        pe.confirm_custody("104", "", env=env, api=api, now=now)
        self.retained_bundle["expires_at"] = (now + timedelta(days=31, seconds=-1)).isoformat()
        with self.assertRaisesRegex(ce.Invalid, "retry window"):
            pe.confirm_custody("104", "105", env=env, api=api, now=now)
        self.retained_bundle["expires_at"] = (now + timedelta(days=90)).isoformat()
        self.retained_bundle["workflow_run"] = dict(self.retained_bundle["workflow_run"], id=999)
        with self.assertRaises(ce.Invalid):
            pe.confirm_custody("104", "105", env=env, api=api, now=now)
        with self.assertRaises(ce.Invalid):
            pe.confirm_custody("105", "", env=env, api=api, now=now)

    def test_retained_record_cannot_revive_superseded_source_attempt(self):
        self.release["run_attempt"] += 1
        with self.assertRaises(ce.Invalid):
            self.resolve()
        with self.assertRaises(ce.Invalid):
            pe.resolve_bundle(self.record, api=self.api)

    def test_retained_candidate_identity_and_required_steps(self):
        self.retained_bytes += b"changed"
        with self.assertRaises(ce.Invalid):
            self.resolve()
        self.retained_candidate, self.retained_bytes = self.archive(
            self.promotion, 104, "retained-candidate", "candidate.json", self.candidate)
        self.promotion_jobs[0]["steps"][4]["conclusion"] = "skipped"
        with self.assertRaises(ce.Invalid):
            self.resolve()

    def test_custody_preflight_requires_original_exact_candidate_and_bundle(self):
        self.assertEqual(pe.prepare_custody(self.candidate, api=self.api, download=self.download)["id"], 103)
        self.bundle_artifact["expired"] = True
        with self.assertRaises(ce.Invalid):
            pe.prepare_custody(self.candidate, api=self.api, download=self.download)
        self.release["conclusion"] = "failure"
        self.release_jobs[1]["conclusion"] = "failure"
        self.assertIsNone(pe.prepare_custody(self.candidate, api=self.api, download=self.download))
        self.release_artifact["expired"] = True
        with self.assertRaises(ce.Invalid):
            pe.prepare_custody(self.candidate, api=self.api, download=self.download)

    def test_server_can_pass_without_client_bundle(self):
        self.release["conclusion"] = "failure"
        self.release_jobs[1]["conclusion"] = "failure"
        self.assertEqual(self.resolve(), self.record)
        with self.assertRaises(ce.Invalid):
            pe.resolve_bundle(self.record, api=self.api)

    def test_newer_run_and_failed_or_skipped_promotion_denied(self):
        self.listing.append({"id": 999999, "run_number": 13})
        with self.assertRaises(ce.Invalid):
            self.resolve()
        self.listing.pop()
        self.promotion["conclusion"] = "failure"
        with self.assertRaises(ce.Invalid):
            self.resolve()
        self.promotion["conclusion"] = "success"
        self.promotion_jobs[0]["steps"][1]["conclusion"] = "skipped"
        with self.assertRaises(ce.Invalid):
            self.resolve()

    def test_wrong_record_and_tampered_zip_denied(self):
        changed = copy.deepcopy(self.record)
        changed["candidate"]["index_digest"] = digest("9")
        self.promotion_artifact, self.promotion_bytes = self.archive(
            self.promotion, 102, "release-promotion", "publication.json", changed)
        with self.assertRaises(ce.Invalid):
            self.resolve()
        self.promotion_bytes += b"tampered"
        with self.assertRaises(ce.Invalid):
            self.resolve()

    def test_expired_or_wrong_attempt_bundle_denied(self):
        self.retained_bundle["expired"] = True
        with self.assertRaises(ce.Invalid):
            pe.resolve_bundle(self.record, api=self.api)
        self.retained_bundle["expired"] = False
        self.retained_bundle["name"] = f"retained-bundle-{self.promotion_id}-2"
        with self.assertRaises(ce.Invalid):
            pe.resolve_bundle(self.record, api=self.api)


class RealGitTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.repo = root / "work"
        self.remote = root / "origin.git"
        subprocess.run(["git", "init", "-q", "--bare", str(self.remote)], check=True)
        subprocess.run(["git", "init", "-q", "-b", "main", str(self.repo)], check=True)
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.invalid")
        self.git("remote", "add", "origin", str(self.remote))
        self.old = self.commit("1.2.2")
        self.git("tag", "android-latest")
        self.git("tag", "windows-latest")
        self.target = self.commit("1.2.3")
        self.git("tag", "v1.2.3")
        self.git("push", "origin", "main", "--tags")
        self.refs = pr.GitRefs(self.repo)
        self.subject = dict(candidate(), source_sha=self.target)

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.repo, stderr=subprocess.DEVNULL,
                                       text=True).strip()

    def commit(self, version):
        (self.repo / "VERSION").write_text(version + "\n")
        self.git("add", "VERSION")
        self.git("commit", "-m", version)
        return self.git("rev-parse", "HEAD")

    def test_main_advances_in_another_checkout(self):
        snapshot = self.refs.preflight(self.subject)
        other = self.repo.parent / "other"
        subprocess.run(["git", "clone", "-q", "-b", "main", str(self.remote), str(other)], check=True)
        def git_other(*args):
            return subprocess.check_output(["git", *args], cwd=other, stderr=subprocess.DEVNULL, text=True).strip()
        git_other("config", "user.name", "Fixture")
        git_other("config", "user.email", "fixture@example.invalid")
        (other / "README").write_text("unrelated change\n")
        git_other("add", "README")
        git_other("commit", "-m", "advance main")
        newest = git_other("rev-parse", "HEAD")
        git_other("push", "origin", "main")
        self.assertNotEqual(subprocess.run(["git", "cat-file", "-e", newest], cwd=self.repo,
                                          capture_output=True).returncode, 0)
        self.assertEqual(self.refs.preflight(self.subject)["refs/heads/main"], newest)
        self.refs.move_channels(self.subject, snapshot)
        self.assertEqual(self.refs.preflight(self.subject)["refs/tags/android-latest"], self.target)
        self.assertEqual(self.git("rev-parse", "HEAD"), self.target)

    def test_actual_atomic_rolling_move_and_retry(self):
        old = self.refs.preflight(self.subject)
        self.refs.move_channels(self.subject, old)
        current = self.refs.preflight(self.subject)
        self.assertEqual(current["refs/tags/android-latest"], self.target)
        self.assertEqual(current["refs/tags/linux-latest"], self.target)
        self.refs.move_channels(self.subject, current)
        self.assertEqual(self.refs.preflight(self.subject), current)

    def test_concurrent_ref_change_refused_and_newer_channel_not_rewound(self):
        snapshot = self.refs.preflight(self.subject)
        self.git("push", "origin", f"{self.target}:refs/tags/linux-latest")
        with self.assertRaises(ce.Invalid):
            self.refs.move_channels(self.subject, snapshot)
        self.assertEqual(self.refs.refs(["refs/tags/android-latest"])["refs/tags/android-latest"], self.old)
        newer = self.commit("1.2.4")
        self.git("push", "origin", "main")
        self.git("push", "--force", "origin", f"{newer}:refs/tags/windows-latest")
        with self.assertRaises(ce.Invalid):
            self.refs.preflight(self.subject)


class FakeReleases:
    """A stateful API double; no GitHub write is performed."""
    def __init__(self):
        self.items = {1: {"id": 1, "tag_name": "v1.2.3", "draft": True, "prerelease": False,
                          "immutable": False, "name": "v1.2.3", "body": "Reviewed release notes"}}
        self.files = {1: {}}
        self.latest_id = None
        self.writes = []
        self.fail_upload = None

    def releases(self):
        return copy.deepcopy(list(self.items.values()))

    def release(self, release_id):
        return copy.deepcopy(self.items[release_id])

    def latest(self):
        return self.release(self.latest_id)

    def assets(self, release_id):
        return copy.deepcopy(list(self.files[release_id].values()))

    def upload(self, tag, path, *, replace=False):
        item = next(item for item in self.items.values() if item["tag_name"] == tag)
        if path.name == self.fail_upload:
            raise OSError("Synthetic interrupted upload")
        files = self.files[item["id"]]
        assert item["draft"] or tag in pr.CHANNELS
        assert path.name not in files or replace
        assert not replace or tag in pr.CHANNELS
        identity = rb.file_identity(path)
        files[path.name] = {"name": path.name, "state": "uploaded",
                            "size": identity["size"], "digest": identity["sha256"]}
        self.writes.append(("upload", tag, path.name, replace))

    def delete_asset(self, asset_id):
        for release_id, assets in self.files.items():
            for name, asset in list(assets.items()):
                if asset.get("id") == asset_id:
                    assert asset["state"] == "starter" and asset["size"] == 0
                    del assets[name]
                    self.writes.append(("delete-starter", release_id, name))
                    return
        raise AssertionError("Unknown asset")

    def update(self, release_id, values):
        assert self.items[release_id]["draft"] or self.items[release_id]["tag_name"] in pr.CHANNELS
        self.items[release_id].update({k: v for k, v in values.items() if k != "make_latest"})
        if values.get("make_latest") == "true":
            self.latest_id = release_id
        self.writes.append(("update", release_id))
        return self.release(release_id)

    def create(self, values):
        release_id = max(self.items) + 1
        self.items[release_id] = dict(values, id=release_id, immutable=False)
        self.files[release_id] = {}
        self.writes.append(("create", release_id))
        return self.release(release_id)


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.candidate = candidate()
        self.manifest_digest = bundle(self.directory, self.candidate)
        self.record = record_for(self.candidate, self.manifest_digest)
        self.api = FakeReleases()
        self.moves = []
        self.refs = self
        self.snapshot = {"refs/tags/v1.2.3": SOURCE}

    def preflight(self, subject):
        assert subject == self.candidate
        return self.snapshot.copy()

    def move_channels(self, subject, snapshot):
        assert snapshot == self.snapshot
        self.moves.append(subject)

    def publish(self):
        return pr.publish(self.api, self.refs, self.directory, self.record)

    def test_partial_draft_resume_without_clobber_and_idempotent_publish(self):
        self.api.fail_upload = "HyperCord-win-x64.exe"
        with self.assertRaises(OSError):
            self.publish()
        self.assertTrue(self.api.items[1]["draft"])
        self.assertFalse(self.moves)
        self.assertTrue(self.api.files[1])
        self.api.fail_upload = None
        self.publish()
        self.assertFalse(self.api.items[1]["draft"])
        self.assertEqual(self.api.latest_id, 1)
        self.assertEqual(set(self.api.files[1]), (rb.FILES - {"RELEASE_NOTES.md"}) | {rb.MANIFEST})
        self.assertEqual(len(self.api.items), 4)
        writes = list(self.api.writes)
        self.publish()
        self.assertEqual(self.api.writes, writes)

    def test_retry_empty_starter_in_draft_and_rolling_release(self):
        name = "HyperCord-win-x64.exe"
        self.api.fail_upload = name
        with self.assertRaises(OSError):
            self.publish()
        original = copy.deepcopy(self.api.files[1])
        self.api.files[1][name] = {"id": 71, "name": name, "state": "starter",
                                   "size": 0, "digest": None}
        alias = "android-latest"
        filename = pr.CHANNELS[alias][1]
        self.api.items[2] = dict(self.api.items[1], id=2, tag_name=alias, draft=False)
        self.api.files[2] = {filename: {"id": 72, "name": filename, "state": "starter",
                                        "size": 0, "digest": None}}
        self.api.fail_upload = None
        self.publish()
        self.assertEqual([x for x in self.api.writes if x[0] == "delete-starter"],
                         [("delete-starter", 1, name), ("delete-starter", 2, filename)])
        self.assertEqual({key: self.api.files[1][key] for key in original}, original)
        self.assertFalse(self.api.items[1]["draft"])
        writes = list(self.api.writes)
        self.publish()
        self.assertEqual(self.api.writes, writes)

    def test_starter_changed_on_readback_is_not_deleted(self):
        from unittest.mock import patch
        name = "HyperCord-win-x64.exe"
        self.api.files[1][name] = {"id": 71, "name": name, "state": "starter",
                                   "size": 0, "digest": None}
        original_assets = self.api.assets
        count = 0

        def changed(release_id):
            nonlocal count
            count += 1
            if release_id == 1 and count == 2:
                identity = rb.file_identity(self.directory / name)
                self.api.files[1][name].update(state="uploaded", size=identity["size"],
                                               digest=identity["sha256"])
            return original_assets(release_id)

        with patch.object(self.api, "assets", side_effect=changed), self.assertRaisesRegex(
                ce.Invalid, "placeholder changed"):
            self.publish()
        self.assertFalse(self.api.writes)
        self.assertEqual(self.api.files[1][name]["state"], "uploaded")
        self.publish()
        self.assertFalse(any(x[0] == "delete-starter" for x in self.api.writes))

    def test_delete_asset_accepts_empty_response_only(self):
        from unittest.mock import patch
        api = pr.GitHubReleases()
        with patch.object(pr, "execute", return_value=b"") as execute:
            api.delete_asset(71)
        self.assertIn("DELETE", execute.call_args.args[0])
        self.assertEqual(execute.call_args.args[0][-1], f"repos/{ce.REPO}/releases/assets/71")
        with patch.object(pr, "execute", return_value=b"unexpected"), self.assertRaises(ce.Invalid):
            api.delete_asset(71)

    def test_invalid_starter_and_completed_stable_release_never_deleted(self):
        name = "HyperCord-win-x64.exe"
        starter = {"id": 71, "name": name, "state": "starter", "size": 0, "digest": None}
        for fields in ({"id": True}, {"size": 1}, {"digest": digest("a")}, {"state": "unknown"}):
            with self.subTest(fields=fields):
                self.api.files[1][name] = dict(starter, **fields)
                with self.assertRaises(ce.Invalid):
                    self.publish()
                self.assertFalse(self.api.writes)
        self.api.files[1][name] = starter
        self.api.items[1].update(draft=False, name=pr.stable_title("v1.2.3"))
        with self.assertRaises(ce.Invalid):
            self.publish()
        self.assertFalse(self.api.writes)

    def test_conflicting_stable_asset_and_newer_release_deny_without_writes(self):
        self.api.files[1]["HyperCord-win-x64.exe"] = {
            "name": "HyperCord-win-x64.exe", "state": "uploaded", "size": 1, "digest": digest("0")}
        with self.assertRaises(ce.Invalid):
            self.publish()
        self.assertFalse(self.api.writes)
        self.api.files[1].clear()
        self.api.items[2] = dict(self.api.items[1], id=2, tag_name="v1.2.4", draft=False)
        with self.assertRaises(ce.Invalid):
            self.publish()
        self.assertFalse(self.api.writes)

    def test_existing_rolling_assets_are_updated_only_after_stable_publish(self):
        alias = "android-latest"
        filename = pr.CHANNELS[alias][1]
        self.api.items[2] = {"id": 2, "tag_name": alias, "draft": False,
                             "prerelease": False, "immutable": False,
                             "name": "Older Android", "body": "Older release"}
        self.api.files[2] = {name: {"name": name, "state": "uploaded", "size": 1,
                                    "digest": digest("0")}
                             for name in (filename, filename + ".sha256")}
        self.publish()
        updates = self.api.writes
        stable_publish = updates.index(("update", 1))
        replacements = [i for i, item in enumerate(updates) if item[0] == "upload" and item[-1]]
        self.assertEqual(len(replacements), 2)
        self.assertTrue(all(i > stable_publish and updates[i][1] == alias for i in replacements))
        self.assertEqual(self.api.latest_id, 1)
        self.assertEqual(set(self.api.files[2]), {filename, filename + ".sha256"})

    def test_windows_rolling_alias_preserves_required_notices(self):
        alias = "windows-latest"
        files = {"HyperCord-win-x64.exe", "HyperCord-win-x64.exe.sha256",
                 "HyperCord-windows-notices.zip", "HyperCord-windows-notices.zip.sha256"}
        self.api.items[2] = {"id": 2, "tag_name": alias, "draft": False,
                             "prerelease": False, "immutable": False,
                             "name": "Older Windows", "body": "Older release"}
        self.api.files[2] = {name: {"name": name, "state": "uploaded", "size": 1,
                                    "digest": digest("0")} for name in files}
        self.publish()
        self.assertEqual(set(self.api.files[2]), files)
        for name in files:
            self.assertEqual(self.api.files[2][name]["digest"], rb.file_identity(self.directory / name)["sha256"])
        self.assertEqual(self.api.latest_id, 1)

    def test_immutable_or_unexpected_rolling_assets_fail_before_mutation(self):
        alias = "android-latest"
        self.api.items[2] = {"id": 2, "tag_name": alias, "draft": False,
                             "prerelease": False, "immutable": True,
                             "name": "Older Android", "body": "Older release"}
        self.api.files[2] = {}
        with self.assertRaises(ce.Invalid):
            self.publish()
        self.assertFalse(self.api.writes)
        self.api.items[2]["immutable"] = False
        self.api.files[2]["unexpected.zip"] = {"name": "unexpected.zip", "state": "uploaded",
                                               "size": 1, "digest": digest("0")}
        with self.assertRaises(ce.Invalid):
            self.publish()
        self.assertFalse(self.api.writes)

    def test_tampered_bundle_and_changed_notes_deny_without_writes(self):
        self.api.items[1]["body"] = "Different release notes"
        with self.assertRaises(ce.Invalid):
            self.publish()
        self.assertFalse(self.api.writes)
        self.api.items[1]["body"] = "Reviewed release notes"
        (self.directory / "HyperCord-android.apk").write_text("Unreviewed client")
        with self.assertRaises(ce.Invalid):
            self.publish()
        self.assertFalse(self.api.writes)


if __name__ == "__main__":
    unittest.main()
