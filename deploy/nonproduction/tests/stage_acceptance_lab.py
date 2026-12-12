"""Synthetic reviewer signatures against a real disposable STAGE instance."""
from datetime import datetime, timedelta, timezone
import subprocess

from rollout import Refusal, docker, private_record, rollout, save, target_lock
from stage_acceptance import (CHECKS, NAMESPACE, acquire, revoke, sha256_file, verify_review)


def digest(ch):
    return "sha256:" + ch * 64


def rejected(fn, message):
    try:
        fn()
    except Refusal as exc:
        assert message in str(exc), str(exc)
    else:
        raise AssertionError("Unexpected successful STAGE operation")


def create_key(path):
    subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(path)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def write_review(directory, lease_path, key, *, reviewer="reviewer", changes=None):
    review = {"schema": 1, "lease_sha256": sha256_file(lease_path), "reviewer": reviewer,
              "reviewed_at": datetime.now(timezone.utc).isoformat(),
              "checks": {name: {"outcome": "pass", "evidence_sha256": sha256_file(directory / (name + ".json"))}
                         for name in sorted(CHECKS)}}
    if changes:
        changes(review)
    path = directory / "review.json"
    save(path, review)
    sig = directory / "review.json.sig"
    sig.unlink(missing_ok=True)
    subprocess.run(["ssh-keygen", "-Y", "sign", "-f", str(key), "-n", NAMESPACE, str(path)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    sig.chmod(0o600)


def write_evidence(directory, lease_path, lease):
    for name in sorted(CHECKS):
        artifact = directory / (name + ".report")
        artifact.write_text("Synthetic acceptance fixture: " + name + "\n")
        artifact.chmod(0o600)
        runs = ["github:1:1"] if name in ("ci", "security") else ["synthetic:" + name]
        save(directory / (name + ".json"), {
            "schema": 1, "check": name, "lease_sha256": sha256_file(lease_path),
            "suite_sha": lease["policy"]["suite_sha"], "outcome": "pass",
            "run_ids": runs, "report_sha256": sha256_file(artifact),
        })


def exercise(target, original, updated, updated_source):
    directory = target.directory
    state = private_record(directory / "deployment.json")
    source = state["source_sha"]
    # Lab-only local image IDs stand in for the registry index/config identities.
    # Registry evidence itself is independently exercised in release-image-promotion.
    def candidate(image, sha):
        return {"schema": 3, "repository": "Forexpuk/hypercord", "run_id": 1,
                "oci_build_invocation": "https://github.com/Forexpuk/hypercord/actions/runs/1/attempts/1",
                "run_attempt": 1, "source_sha": sha, "workflow_sha": sha, "oci_build_workflow_sha": sha, "release_tag": "v1.0.0",
                "index_digest": image, "runtime_tested_platform": "amd64",
                "platforms": {"amd64": {"manifest": digest("a"), "image": image},
                              "arm64": {"manifest": digest("b"), "image": digest("c")}}}
    save(directory / "candidate.json", candidate(original, source))
    policy = {"schema": 1, "issuer": "operator", "suite_sha": "a" * 40,
              "configuration_digest": digest("d"), "dependencies_digest": digest("e"),
              "client_artifacts_digest": digest("f")}
    save(directory / "stage-policy.json", policy)
    key = directory / "synthetic-reviewer-key"
    wrong_key = directory / "synthetic-wrong-key"
    create_key(key)
    create_key(wrong_key)
    signers = directory / "reviewer-allowed-signers"
    signers.write_text("reviewer " + key.with_suffix(".pub").read_text())
    signers.chmod(0o600)
    predecessor = digest("1")
    deployment_id = state["deployment_id"]
    lease_path = directory / "acceptance-lease.json"
    with target_lock(target):
        rejected(lambda: acquire(target, deployment_id, predecessor, 1), "holds the target lock")
    lease = acquire(target, deployment_id, predecessor, 1)
    lease_id = lease["lease_id"]
    assert private_record(lease_path) == lease
    rejected(lambda: acquire(target, deployment_id, predecessor, 1), "lease is active")
    rejected(lambda: rollout(target, updated, updated_source, original, lab=True), "lease is active")
    rejected(lambda: rollout(target, original, source, original, lab=True), "lease is active")
    assert target.container(original)["Id"] == state["container_id"]

    evidence_root = directory / "acceptance-evidence"
    evidence_root.mkdir(mode=0o700)
    evidence = evidence_root / lease_id
    evidence.mkdir(mode=0o700)
    # These are intentionally synthetic records testing custody, not proof that
    # full real-world STAGE acceptance was executed.
    write_evidence(evidence, lease_path, lease)
    def verify():
        return verify_review(target, lease_id, predecessor)
    try:
        verify()
    except FileNotFoundError:
        pass
    else:
        raise AssertionError("Unsigned acceptance unexpectedly passed")
    write_review(evidence, lease_path, wrong_key)
    rejected(verify, "Reviewer signature not trusted")
    write_review(evidence, lease_path, key, reviewer="operator")
    rejected(verify, "independent reviewer")
    write_review(evidence, lease_path, key, changes=lambda r: r["checks"].pop("media"))
    rejected(verify, "Missing or unexpected")
    write_review(evidence, lease_path, key,
                 changes=lambda r: r["checks"]["migration"].update(outcome="skipped"))
    rejected(verify, "Mandatory acceptance check did not pass")
    write_review(evidence, lease_path, key)
    assert verify()["digest"] == original
    rejected(lambda: verify_review(target, lease_id, digest("2")), "PROD predecessor changed")
    media = private_record(evidence / "media.json")
    save(evidence / "media.json", dict(media, run_ids=["changed"]))
    rejected(verify, "evidence bytes changed")
    save(evidence / "media.json", media)
    report = evidence / "media.report"
    original_report = report.read_bytes()
    report.write_text("Changed report")
    rejected(verify, "Acceptance report bytes changed")
    report.write_bytes(original_report)
    ci = private_record(evidence / "ci.json")
    save(evidence / "ci.json", dict(ci, run_ids=["github:9:1"]))
    write_review(evidence, lease_path, key)
    rejected(verify, "does not bind the candidate release run")
    save(evidence / "ci.json", ci)
    write_review(evidence, lease_path, key)
    assert verify()["lease_id"] == lease_id
    save(directory / "stage-policy.json", dict(policy, suite_sha="b"*40))
    rejected(verify, "Reviewed STAGE policy changed")
    save(directory / "stage-policy.json", policy)
    rejected(verify, "custody files were replaced or edited")
    revoke(target, lease_id)
    expired_or_revoked_id = lease_id
    revoked_lease_bytes = lease_path.read_bytes()
    lease = acquire(target, deployment_id, predecessor, 1)
    history_path = directory / "acceptance-lease-history" / (expired_or_revoked_id + ".json")
    assert history_path.is_file() and not history_path.is_symlink()
    assert history_path.read_bytes() == revoked_lease_bytes
    assert history_path.stat().st_mode & 0o777 == 0o600
    assert history_path.parent.stat().st_mode & 0o777 == 0o700
    assert private_record(history_path)["phase"] == "revoked"
    lease_id = lease["lease_id"]
    rejected(lambda: verify_review(target, expired_or_revoked_id, predecessor), "superseded")
    evidence = evidence_root / lease_id
    evidence.mkdir(mode=0o700)
    write_evidence(evidence, lease_path, lease)
    write_review(evidence, lease_path, key)
    assert verify()["lease_id"] == lease_id
    future = datetime.fromisoformat(lease["expires_at"]) + timedelta(seconds=1)
    rejected(lambda: verify_review(target, lease_id, predecessor, now=future), "expired")
    # Real instance restart invalidates the signed acceptance, even though
    # the configured image and data volume are unchanged.
    docker("restart", state["container_id"])
    target.compose(original, "up", "-d", "--wait", "--wait-timeout", "90")
    rejected(verify, "STAGE instance changed")
    rejected(lambda: rollout(target, updated, updated_source, original, lab=True), "lease is active")
    revoke(target, lease_id)
    rejected(verify, "revoked")
    replacement = rollout(target, updated, updated_source, original, lab=True)
    assert replacement["deployment_id"] != deployment_id
    save(directory / "candidate.json", candidate(updated, updated_source))
    new = acquire(target, replacement["deployment_id"], predecessor, 1)
    assert new["lease_id"] != lease_id
    rejected(verify, "superseded")
    # Changes to the private runtime file are detected without storing secrets
    # or secret-value hashes. App continues running with the old configuration.
    with (directory / "runtime.env").open("a") as out:
        out.write("# changed configuration fixture\n")
    rejected(lambda: verify_review(target, new["lease_id"], predecessor), "application policy changed")
    revoke(target, new["lease_id"])
    rejected(lambda: rollout(target, updated, updated_source, updated, lab=True), "Application policy changed")
    assert docker("exec", target.container(updated)["Id"], "cat", "/data/rollout-marker") == "stage"
    print("PASS: real STAGE lease lock, signed review, required evidence, stale/revoked/expired review denial, actual restart and configuration drift invalidation, authorized replacement")
