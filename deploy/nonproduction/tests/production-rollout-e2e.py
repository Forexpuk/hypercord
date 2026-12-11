#!/usr/bin/env python3
"""Real isolated three-contour production transaction with synthetic signed evidence."""
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import secrets
import sqlite3
import tarfile
import subprocess
import sys
import tempfile
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rollout import BACKUP_IMAGE, DIGEST, Refusal, Target, docker, inspect, private_record, rollout, save, target_lock
from stage_acceptance import acquire, revoke, sha256_file
import production_rollout as transaction
from stage_acceptance_lab import create_key, digest, rejected, write_evidence, write_review
from production_rollout import CUTOVER, NAMESPACE, Production, prepare, promote, write_image_env
from promote_candidate import make_request
from operations_readiness import contour_sample, snapshot

ROOT = Path(__file__).resolve().parents[2]


def private_text(path, value):
    path.write_text(value)
    path.chmod(0o600)


def sign_approval(prod, subject, key, *, reviewer="production-reviewer", expires=None):
    now = datetime.now(timezone.utc)
    expiry = expires or (now + timedelta(minutes=30))
    path = prod.control / "approval.json"
    save(path, {"schema": 1, "subject": subject, "reviewer": reviewer,
                "issued_at": (now - timedelta(seconds=1)).isoformat(), "expires_at": expiry.isoformat()})
    signature = path.with_suffix(".json.sig")
    signature.unlink(missing_ok=True)
    subprocess.run(["ssh-keygen", "-Y", "sign", "-f", str(key), "-n", NAMESPACE, str(path)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    signature.chmod(0o600)


def stage_accept(stage, image, source, predecessor, signer):
    state = private_record(stage.directory / "deployment.json")
    save(stage.directory / "candidate.json", {
        "schema": 1, "repository": "Forexpuk/hypercord", "run_id": 1, "run_attempt": 1,
        "source_sha": source, "release_tag": "v1.0.0", "index_digest": image,
        "runtime_tested_platform": "amd64",
        "platforms": {"amd64": {"manifest": digest("a"), "image": image},
                      "arm64": {"manifest": digest("b"), "image": digest("c")}},
    })
    lease = acquire(stage, state["deployment_id"], predecessor, 1)
    directory = stage.directory / "acceptance-evidence" / lease["lease_id"]
    directory.mkdir(mode=0o700)
    path = stage.directory / "acceptance-lease.json"
    write_evidence(directory, path, lease)
    write_review(directory, path, signer)
    return lease["lease_id"]


def main():
    image = sys.argv[1]
    assert DIGEST.fullmatch(image)
    suffix = secrets.token_hex(8)
    source = "a"*40
    good_source = "b"*40
    bad_source = "c"*40
    config_digest = digest("d")
    targets, created, derived = [], [], []
    prod = None
    restored_volume = None
    with tempfile.TemporaryDirectory(prefix="hc-prod-promotion-") as temp:
        root = Path(temp)
        try:
            # A healthy candidate and a synthetic candidate that migrates then
            # fails ONLY on the disposable PROD volume. STAGE remains healthy.
            for name, change in (
                ("good", "LABEL test.production=good"),
                ("bad", 'CMD ["sh","-ec","if test -f /data/production-fail-marker; then printf migrated > /data/migration-simulated; exit 1; fi; exec /app/hypercord-server"]'),
            ):
                container = docker("create", "--name", f"hc-prod-{name}-{suffix}", image)
                created.append(container)
                derived.append(docker("commit", "--change", change, container))
            good, bad = derived
            for environment, initial, sha in (("dev", image, source), ("stage", good, good_source)):
                directory = root / environment
                directory.mkdir(mode=0o700)
                private_text(directory / "runtime.env",
                             f"SETUP_TOKEN={secrets.token_hex(32)}\nMCP_ENABLED=false\n")
                project = f"hypercord-{environment}-lab-{suffix}"
                network_id = docker("network", "create", "--internal", project + "_edge")
                target = Target(environment, directory, project, network_id, "0.5", "256m")
                targets.append(target)
                rollout(target, initial, sha, "none", lab=True)
                docker("exec", target.container(initial)["Id"], "sh", "-ec",
                       f"printf %s {environment} > /data/promotion-marker")
            dev, stage = targets
            dev_id = dev.container(image)["Id"]
            stage_id = stage.container(good)["Id"]
            stage_key = root / "synthetic-stage-reviewer"
            prod_key = root / "synthetic-prod-reviewer"
            create_key(stage_key)
            create_key(prod_key)
            private_text(stage.directory / "reviewer-allowed-signers", "reviewer " + stage_key.with_suffix(".pub").read_text())
            save(stage.directory / "stage-policy.json", {
                "schema": 1, "issuer": "operator", "suite_sha": source,
                "configuration_digest": config_digest, "dependencies_digest": digest("e"),
                "client_artifacts_digest": digest("f"),
            })
            (stage.directory / "acceptance-evidence").mkdir(mode=0o700)
            lease_id = stage_accept(stage, good, good_source, image, stage_key)

            # Use the product production Compose server definition. The lab
            # removes published SFU ports, supplies synthetic bind mounts and
            # uses an internal network; it never starts Caddy or coturn.
            control, app = root / "production-control", root / "production"
            control.mkdir(mode=0o700)
            app.mkdir(mode=0o700)
            (app / "deploy").mkdir(mode=0o700)
            (app / "deploy" / "coturn").mkdir(mode=0o700)
            (app / "host-log").mkdir(mode=0o755)
            compose = (ROOT / "docker-compose.yml").read_text()
            ports = '    ports:\n      - "${SFU_UDP_PORT:-50000}:${SFU_UDP_PORT:-50000}/udp"\n      - "${SFU_TCP_PORT:-50000}:${SFU_TCP_PORT:-50000}/tcp"\n'
            assert compose.count(ports) == 1
            compose = compose.replace(ports, "") + "\nnetworks:\n  default:\n    internal: true\n"
            private_text(app / "deploy" / "docker-compose.yml", compose)
            private_text(app / "deploy" / "Caddyfile", "# Synthetic lab only\n")
            private_text(app / "deploy" / "coturn" / "turnserver.conf", "# Synthetic lab only\n")
            private_text(app / "firebase-sa.json", "{}\n")
            (app / "firebase-sa.json").chmod(0o644)
            private_text(app / ".env",
                         f"SETUP_TOKEN={secrets.token_hex(32)}\nMCP_ENABLED=false\nDOMAIN=example.invalid\n"
                         f"SSH_HOST_LOG_DIR={app / 'host-log'}\nSFU_UDP_PORT=0\nSFU_TCP_PORT=0\nSFU_NAT_1TO1_IP=off\n")
            private_text(app / "deploy" / "promotion-only", CUTOVER.decode())
            private_text(control / "reviewer-allowed-signers", "production-reviewer " + prod_key.with_suffix(".pub").read_text())
            project = "hypercord-prod-lab-" + suffix
            prod = Production(control, app, project, "0"*64, config_digest, lab=True)
            write_image_env(prod.image_env, image)
            prod.compose("up", "-d", "--no-deps", "--pull", "never", "--wait", "--wait-timeout", "90", "server")
            network_id = inspect("network", project + "_default")["Id"]
            prod = Production(control, app, project, network_id, config_digest, lab=True)
            save(control / "target.json", {"app_dir": str(app), "project": project,
                                           "network_id": network_id, "configuration_digest": config_digest})
            original = prod.observe(image, healthy=True)
            docker("exec", original["container_id"], "sh", "-ec",
                   "printf prod > /data/promotion-marker; printf fail > /data/production-fail-marker")
            subject = prepare(stage, prod, lease_id, image)
            try:
                promote(stage, prod, lease_id, image)
            except FileNotFoundError:
                pass
            else:
                raise AssertionError("Missing approval accepted")
            sign_approval(prod, subject, stage_key)
            rejected(lambda: promote(stage, prod, lease_id, image), "signature not trusted")
            sign_approval(prod, subject, prod_key, reviewer="reviewer")
            rejected(lambda: promote(stage, prod, lease_id, image), "independent reviewer mismatch")
            sign_approval(prod, subject, prod_key, expires=datetime.now(timezone.utc) - timedelta(seconds=1))
            rejected(lambda: promote(stage, prod, lease_id, image), "expired")
            # Different principal strings must not conceal the same signing key.
            signers = control / "reviewer-allowed-signers"
            original_signers = signers.read_text()
            private_text(signers, 'production-reviewer namespaces="hypercord-production-promotion" ' +
                         stage_key.with_suffix(".pub").read_text())
            subject = prepare(stage, prod, lease_id, image)
            sign_approval(prod, subject, stage_key)
            rejected(lambda: promote(stage, prod, lease_id, image), "signing key overlaps")
            private_text(signers, original_signers)
            subject = prepare(stage, prod, lease_id, image)
            original = prod.observe(image, healthy=True)
            sign_approval(prod, subject, prod_key)
            request = make_request(private_record(stage.directory / "candidate.json"), lease_id, image,
                                   sha256_file(control / "approval.json"))
            rejected(lambda: promote(stage, prod, lease_id, image,
                                     expected_request=dict(request, approval_sha256=digest("9"))),
                     "Requested release candidate or production approval differs")
            with target_lock(SimpleNamespace(directory=prod.deploy_dir)):
                rejected(lambda: promote(stage, prod, lease_id, image), "holds the target lock")
            with target_lock(stage):
                rejected(lambda: promote(stage, prod, lease_id, image), "holds the target lock")
            assert not prod.state_path.exists()
            assert prod.observe(image, healthy=True) == original

            # Pre-execution backup failure restores only the same container.
            backups = app / "backups"
            backups.write_text("synthetic obstruction")
            try:
                promote(stage, prod, lease_id, image)
            except OSError:
                pass
            else:
                raise AssertionError("Backup failure accepted")
            finally:
                backups.unlink()
            record = private_record(prod.state_path)
            assert record["phase"] == "aborted"
            observed = prod.observe(image, healthy=True)
            assert observed["container_id"] == original["container_id"]
            rejected(lambda: promote(stage, prod, lease_id, image), "approval subject")
            # A new reviewer approval is required after the prior instance restart.
            subject = prepare(stage, prod, lease_id, image)
            sign_approval(prod, subject, prod_key)

            # Exercise the real offline backup while trying both locks from
            # independent file descriptors; revoke the approval before start.
            real_backup = transaction.backup
            def backup_and_revoke(target):
                result = real_backup(target)
                for lock_target in (stage, SimpleNamespace(directory=prod.deploy_dir)):
                    try:
                        with target_lock(lock_target):
                            raise AssertionError("Transaction released a required lock")
                    except Refusal as exc:
                        assert "holds the target lock" in str(exc)
                (control / "approval.json").unlink()
                return result
            with patch.object(transaction, "backup", side_effect=backup_and_revoke):
                try:
                    promote(stage, prod, lease_id, image)
                except FileNotFoundError:
                    pass
                else:
                    raise AssertionError("Revoked approval accepted after backup")
            aborted = private_record(prod.state_path)
            assert aborted["phase"] == "aborted" and aborted["backup"]
            assert prod.observe(image, healthy=True)["container_id"] == original["container_id"]

            subject = prepare(stage, prod, lease_id, image)
            sign_approval(prod, subject, prod_key)
            request = make_request(private_record(stage.directory / "candidate.json"), lease_id, image,
                                   sha256_file(control / "approval.json"))
            record = promote(stage, prod, lease_id, image, expected_request=request)
            assert record["phase"] == "ready" and record["observed"]["image_id"] == good
            # Lost runner response/failed artifact upload is recoverable without
            # running the candidate twice, provided the exact approvals remain valid.
            before_retry = prod.state_path.read_bytes()
            assert promote(stage, prod, lease_id, image, expected_request=request) == record
            assert prod.state_path.read_bytes() == before_retry
            assert prod.observe(good, healthy=True) == record["observed"]
            assert record["observed"]["container_id"] != original["container_id"]
            archive = app / record["backup"]["file"]
            with archive.open("rb") as stream:
                assert hashlib.file_digest(stream, "sha256").hexdigest() == record["backup"]["sha256"]
            assert docker("exec", record["observed"]["container_id"], "cat", "/data/promotion-marker") == "prod"
            assert dev.container(image)["Id"] == dev_id and stage.container(good)["Id"] == stage_id
            assert docker("exec", stage_id, "cat", "/data/promotion-marker") == "stage"

            # The observer reads the actual deployment and backup, not a
            # synthetic Docker response. The lab has no external acceptance.
            policy = {"schema": 1, "min_memory_available_mib": 1, "min_disk_free_mib": 1,
                      "min_disk_free_percent": 1, "min_inode_free_percent": 1,
                      "max_backup_age_seconds": {name: 3600 for name in
                                                 ("development", "staging", "production")},
                      "require_initialized": {name: False for name in ("development", "staging", "production")}}
            targets_by_name = {"development": dev, "staging": stage, "production": prod}
            observed_report = snapshot(targets_by_name, policy, verify_hash=True)
            assert all(value["service"] == "pass" for value in observed_report["contours"].values()), observed_report
            assert observed_report["contours"]["production"]["backup"]["integrity"] == "verified"
            assert observed_report["contours"]["development"]["backup"]["status"] == "missing"
            assert observed_report["contours"]["production"]["database_query"] == "pass"
            assert observed_report["contours"]["production"]["initialized"] is False
            strict = dict(policy, require_initialized=dict(policy["require_initialized"], production=True))
            assert contour_sample("production", prod, strict)["service"] == "not_initialized"
            assert observed_report["status"] == "attention"
            with target_lock(stage):
                assert contour_sample("staging", stage, policy)["service"] == "busy"
            # Verify real archive corruption is detected before restoring bytes.
            original_archive = archive.read_bytes()
            with archive.open("ab") as stream:
                stream.write(b"synthetic-corruption")
            assert contour_sample("production", prod, policy, verify_hash=True)["backup"]["status"] == "integrity_failed"
            archive.write_bytes(original_archive)
            assert contour_sample("production", prod, policy, verify_hash=True)["backup"]["integrity"] == "verified"
            assert private_record(prod.state_path) == record

            # Restore the actual production archive, not a separately made
            # fixture archive, into a disposable volume. Check DB contents
            # independently from the live volume.
            restored_volume = "hc-prod-promotion-restore-" + suffix
            docker("volume", "create", restored_volume)
            with archive.open("rb") as stream:
                subprocess.run(["docker", "--host", "unix:///var/run/docker.sock",
                                "run", "--rm", "-i", "--network", "none",
                                "--mount", f"type=volume,src={restored_volume},dst=/data",
                                BACKUP_IMAGE, "tar", "-xzf", "-", "-C", "/data"],
                               stdin=stream, check=True, timeout=60)
            assert docker("run", "--rm", "--network", "none", "--mount",
                          f"type=volume,src={restored_volume},dst=/data,readonly",
                          BACKUP_IMAGE, "cat", "/data/promotion-marker") == "prod"
            with tarfile.open(archive, "r:gz") as zipped:
                databases = [member for member in zipped if member.isfile() and member.name.endswith(".db")]
                assert databases, "Missing database in actual production backup"
                for member in databases:
                    relative = Path(member.name)
                    assert not relative.is_absolute() and ".." not in relative.parts
                    path = root / "restored.db"
                    with path.open("wb") as stream:
                        docker("run", "--rm", "--network", "none", "--mount",
                               f"type=volume,src={restored_volume},dst=/data,readonly",
                               BACKUP_IMAGE, "cat", f"/data/{relative}", stdout=stream)
                    with zipped.extractfile(member) as original_db:
                        assert hashlib.sha256(original_db.read()).digest() == hashlib.sha256(path.read_bytes()).digest()
                    with sqlite3.connect(path) as db:
                        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
                        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
                    path.unlink()
            rejected(lambda: promote(stage, prod, lease_id, image), "predecessor")
            print("PASS: actual PROD upgrade with signed STAGE and distinct PROD review, lock, stale/missing/invalid approval denial, backup failure and mid-backup revocation recovery, isolated archive restore and immutable running image")

            # A candidate that succeeds on STAGE but fails after mutating PROD
            # data must not start the previous binary or permit another attempt.
            revoke(stage, lease_id)
            rollout(stage, bad, bad_source, good, lab=True)
            lease_id = stage_accept(stage, bad, bad_source, good, stage_key)
            subject = prepare(stage, prod, lease_id, good)
            sign_approval(prod, subject, prod_key)
            rejected(lambda: promote(stage, prod, lease_id, good, wait=12), "Docker operation failed")
            record = private_record(prod.state_path)
            assert record["phase"] == "recovery-required" and record["backup"]
            failed = prod.container()
            assert failed["Image"] == bad and not failed["State"]["Running"]
            assert prod.image_digest() == bad
            assert docker("run", "--rm", "--network", "none", "--mount",
                          f"type=volume,src={prod.volume},dst=/data,readonly",
                          BACKUP_IMAGE, "cat", "/data/migration-simulated") == "migrated"
            assert dev.container(image)["Id"] == dev_id
            assert stage.container(bad)["State"]["Health"]["Status"] == "healthy"
            try:
                promote(stage, prod, lease_id, good)
            except Refusal:
                pass
            else:
                raise AssertionError("Unresolved failed promotion accepted retry")
            assert prod.container()["Id"] == failed["Id"] and not prod.container()["State"]["Running"]
            failure_report = snapshot(targets_by_name, policy, verify_hash=True)
            assert failure_report["status"] == "attention"
            assert failure_report["contours"]["production"]["deployment"] == "recovery-required"
            assert failure_report["contours"]["production"]["service"] != "pass"
            assert failure_report["contours"]["production"]["backup"]["integrity"] == "verified"
            assert failure_report["contours"]["development"]["service"] == "pass"
            assert failure_report["contours"]["staging"]["service"] == "pass"
            print("PASS: actual three-contour observation, healthy/missing-backup/busy/integrity-failed/recovery-required states and independent service health")
            print("PASS: real post-mutation candidate failure fenced, candidate ref and backups retained, no previous-binary restart, other contours healthy")
        finally:
            if prod is not None:
                prod.compose("down", "--volumes")
            if restored_volume is not None:
                docker("volume", "rm", restored_volume)
            for target in targets:
                target.compose(image, "down", "--volumes")
                docker("network", "rm", target.project + "_edge")
            for container in created:
                docker("rm", "-fv", container)
            for derived_image in derived:
                docker("image", "rm", derived_image)


if __name__ == "__main__":
    main()
