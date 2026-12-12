#!/usr/bin/env python3
"""Real disposable Compose rollout, backup, isolated restore and failure fencing."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
import tarfile
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rollout import BACKUP_IMAGE, DIGEST, Refusal, Target, docker, inspect, rollout
from stage_acceptance_lab import exercise as exercise_stage_acceptance
from backup_lifecycle_lab import exercise_backup_lifecycle


def rejected(fn, message):
    try:
        fn()
    except Refusal as exc:
        assert message in str(exc), str(exc)
    else:
        raise AssertionError("Unexpected successful deployment")


def exercise_prestart_recovery(target, previous, candidate):
    """Real Docker fixture: retain the old instance when a new runtime file exists."""
    before = target.container(previous)
    runtime = target.directory / "runtime.env"
    with runtime.open("a") as out:
        out.write("MAX_USERS=19\n")
    backups = target.directory / "backups"
    # The caller supplies an empty backup directory or an absent one.
    if backups.exists():
        raise AssertionError("Expected a fresh backup fixture")
    backups.write_text("synthetic backup obstruction")
    try:
        rejected(lambda: rollout(target, candidate, "f" * 40, previous, lab=True),
                 "Previous application policy changed")
    finally:
        backups.unlink()
    after = target.container(previous)
    assert after["Id"] == before["Id"], "Pre-start recovery recreated the previous container"
    assert after["Image"] == before["Image"]
    assert after["Config"]["Env"] == before["Config"]["Env"], "Previous runtime settings changed"
    assert after["State"]["Running"] and after["State"]["Health"]["Status"] == "healthy"
    state = json.loads((target.directory / "deployment.json").read_text())
    assert state["phase"] == "recovery-required"
    rejected(lambda: rollout(target, candidate, "f" * 40, previous, lab=True), "Unresolved deployment")
    print("PASS: pre-start backup failure preserves exact old container and runtime settings; policy drift fenced")


def main():
    image = sys.argv[1]
    assert DIGEST.fullmatch(image)
    suffix = secrets.token_hex(8)
    source = "a" * 40
    candidate_source = "b" * 40
    created = []
    derived = []
    targets = []
    restore_volume = f"hypercord-rollout-restore-{suffix}"
    restore_created = False
    with tempfile.TemporaryDirectory(prefix="hc-rollout-") as tmp:
        root = Path(tmp)
        try:
            for environment in ("dev", "stage"):
                project = f"hypercord-{environment}-lab-{suffix}"
                directory = root / environment
                directory.mkdir(mode=0o700)
                runtime = directory / "runtime.env"
                runtime.write_text(f"SETUP_TOKEN={secrets.token_hex(32)}\nMCP_ENABLED=false\n")
                runtime.chmod(0o600)
                network_id = docker("network", "create", "--internal", project + "_edge")
                target = Target(environment, directory, project, network_id, "0.5", "256m")
                targets.append(target)
                # Never adopt an unrecorded volume, even with matching Compose labels.
                if environment == "stage":
                    docker("volume", "create", "--label", f"com.docker.compose.project={project}",
                           "--label", "com.docker.compose.volume=app_data", target.volume)
                    rejected(lambda: rollout(target, image, source, "none", lab=True),
                             "Existing unrecorded")
                    docker("volume", "rm", target.volume)
                calls = []
                def revoked():
                    calls.append(True)
                    if len(calls) == 2:
                        raise Refusal("Approval revoked")
                rejected(lambda: rollout(target, image, source, "none", lab=True,
                                         authorize=revoked), "Approval revoked")
                assert not (directory / "deployment.json").exists()
                assert not target.volume_exists() and target.container(image) is None
                result = rollout(target, image, source, "none", lab=True)
                assert result["phase"] == "ready" and result["digest"] == image
                app = target.container(image)
                assert result["container_id"] == app["Id"]
                assert result["started_at"] == app["State"]["StartedAt"]
                assert len(result["deployment_id"]) == 32
                docker("exec", app["Id"], "sh", "-ec",
                       f"printf %s {environment} > /data/rollout-marker")
                assert rollout(target, image, source, image, lab=True) == result
            dev, stage = targets
            stage_id = stage.container(image)["Id"]
            # Use two distinct local config IDs derived from the exact tested app.
            # No real data is in the source container; image commits omit volumes.
            for name, changes in (("next", ["LABEL test.rollout=next"]),
                                  ("bad", ['CMD ["/bin/false"]'])):
                container = docker("create", "--name", f"hc-rollout-{name}-{suffix}", image)
                created.append(container)
                args = ["commit"]
                for change in changes:
                    args.extend(["--change", change])
                derived.append(docker(*args, container))
            updated, bad = derived
            assert len({image, updated, bad}) == 3
            # Rejected stale predecessor and held lock do not replace the container.
            original = json.loads((dev.directory / "deployment.json").read_text())
            docker("restart", dev.container(image)["Id"])
            dev.compose(image, "up", "-d", "--wait", "--wait-timeout", "90")
            rejected(lambda: rollout(dev, image, source, image, lab=True),
                     "Running instance changed")
            assert json.loads((dev.directory / "deployment.json").read_text()) == original
            old_id = dev.container(image)["Id"]
            rejected(lambda: rollout(dev, updated, candidate_source, "none", lab=True),
                     "Expected predecessor changed")
            with (dev.directory / ".deploy.lock").open("r+") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                rejected(lambda: rollout(dev, updated, candidate_source, image, lab=True),
                         "holds the target lock")
            assert dev.container(image)["Id"] == old_id
            rejected(lambda: rollout(Target("dev", dev.directory, dev.project,
                                            stage.network_id, "0.5", "256m"),
                                     updated, candidate_source, image, lab=True),
                     "Unexpected edge network")
            # Even a stopped foreign container must not share the data volume.
            attached = docker("create", "--name", f"hc-rollout-attachment-{suffix}",
                              "--mount", f"type=volume,src={dev.volume},dst=/data,readonly",
                              BACKUP_IMAGE)
            created.append(attached)
            rejected(lambda: rollout(dev, updated, candidate_source, image, lab=True),
                     "also attached")
            docker("rm", "-v", attached)
            created.remove(attached)
            assert dev.container(image)["Id"] == old_id

            # An offline backup failure must not start the new image.
            backups = dev.directory / "backups"
            backups.write_text("synthetic obstruction")
            try:
                rollout(dev, updated, candidate_source, image, lab=True)
            except OSError:
                pass
            else:
                raise AssertionError("Backup failure did not reject deployment")
            finally:
                backups.unlink()
            assert json.loads((dev.directory / "deployment.json").read_text())["digest"] == image
            assert dev.container(image)["Image"] == image
            assert dev.container(image)["Id"] == old_id
            assert dev.container(image)["State"]["Health"]["Status"] == "healthy"
            old_id = dev.container(image)["Id"]
            result = rollout(dev, updated, candidate_source, image, lab=True)
            assert result["phase"] == "ready" and result["digest"] == updated
            assert result["previous"]["digest"] == image
            assert result["deployment_id"] != original["deployment_id"]
            backup = dev.directory / result["backup"]["file"]
            with backup.open("rb") as stream:
                assert hashlib.file_digest(stream, "sha256").hexdigest() == result["backup"]["sha256"]
            current = dev.container(updated)
            assert current["Id"] != old_id and current["Image"] == updated
            assert docker("exec", current["Id"], "cat", "/data/rollout-marker") == "dev"
            assert stage.container(image)["Id"] == stage_id
            assert docker("exec", stage_id, "cat", "/data/rollout-marker") == "stage"
            # Restore the actual archive into a third disposable Docker volume.
            docker("volume", "create", restore_volume)
            restore_created = True
            with backup.open("rb") as stream:
                subprocess.run(["docker", "--host", "unix:///var/run/docker.sock",
                                "run", "--rm", "-i", "--network", "none",
                                "--mount", f"type=volume,src={restore_volume},dst=/data",
                                BACKUP_IMAGE, "tar", "-xzf", "-", "-C", "/data"],
                               stdin=stream, check=True, timeout=60)
            assert docker("run", "--rm", "--network", "none", "--mount",
                          f"type=volume,src={restore_volume},dst=/data,readonly",
                          BACKUP_IMAGE, "cat", "/data/rollout-marker") == "dev"
            # Read the recovered SQLite files from the actual restored Docker volume.
            with tarfile.open(backup, "r:gz") as archive:
                dbs = [m for m in archive if m.isfile() and m.name.endswith(".db")]
                assert dbs, "No SQLite DB in real application backup"
                for member in dbs:
                    relative = Path(member.name)
                    assert not relative.is_absolute() and ".." not in relative.parts
                    path = root / "restored.db"
                    with path.open("wb") as out:
                        docker("run", "--rm", "--network", "none", "--mount",
                               f"type=volume,src={restore_volume},dst=/data,readonly",
                               BACKUP_IMAGE, "cat", f"/data/{relative}", stdout=out)
                    with archive.extractfile(member) as original:
                        assert hashlib.sha256(original.read()).digest() == hashlib.sha256(path.read_bytes()).digest()
                    with sqlite3.connect(path) as db:
                        assert db.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
                        assert db.execute("PRAGMA foreign_key_check").fetchall() == []
                    path.unlink()
            # Boot the previous application on the restored synthetic state with
            # no network, published ports, production secrets or original volume.
            restored = docker("create", "--name", f"hc-rollout-restored-{suffix}",
                              "--network", "none", "--read-only", "--cap-drop", "ALL",
                              "--security-opt", "no-new-privileges", "--user", "10001:10001",
                              "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=128m",
                              "--mount", f"type=volume,src={restore_volume},dst=/data",
                              "--env", "MCP_ENABLED=false",
                              "--env", "SFU_NAT_1TO1_IP=off",
                              "--env", "SFU_UDP_PORT=0", "--env", "SFU_TCP_PORT=0", image)
            created.append(restored)
            docker("start", restored)
            deadline = time.monotonic() + 30
            while True:
                try:
                    docker("exec", restored, "wget", "-q", "-O", "/dev/null",
                           "http://127.0.0.1:8080/healthz", timeout=5)
                    break
                except Refusal:
                    assert time.monotonic() < deadline, "Restored application never became healthy"
                    time.sleep(0.5)
            assert docker("exec", restored, "cat", "/data/rollout-marker") == "dev"
            docker("rm", "-fv", restored)
            created.remove(restored)
            print("PASS: initial deployment, retry, revoked approval and changed instance denial, stale/locked/wrong-network/foreign-volume denial, backup failure recovery, exact update, independent data and real isolated backup restore")
            # Failed new application must not restart the old binary on migrated data.
            rejected(lambda: rollout(dev, bad, "c" * 40, updated, lab=True, wait=10),
                     "Docker operation failed")
            state = json.loads((dev.directory / "deployment.json").read_text())
            assert state["phase"] == "recovery-required" and state["digest"] == bad
            assert state["previous"]["digest"] == updated and state["backup"]
            failed = dev.container(bad)
            assert failed is not None and not failed["State"]["Running"]
            assert stage.container(image)["Id"] == stage_id
            rejected(lambda: rollout(dev, updated, candidate_source, updated, lab=True),
                     "Unresolved deployment")
            print("PASS: failed application fenced, recovery record and backup retained, other contour unchanged")
            exercise_stage_acceptance(stage, image, updated, candidate_source)
            project = f"hypercord-dev-lab-{secrets.token_hex(8)}"
            directory = root / "prestart-recovery"
            directory.mkdir(mode=0o700)
            runtime = directory / "runtime.env"
            runtime.write_text(f"SETUP_TOKEN={secrets.token_hex(32)}\nMCP_ENABLED=false\n")
            runtime.chmod(0o600)
            network_id = docker("network", "create", "--internal", project + "_edge")
            recovery = Target("dev", directory, project, network_id, "0.5", "256m")
            targets.append(recovery)
            rollout(recovery, image, source, "none", lab=True)
            exercise_prestart_recovery(recovery, image, updated)
            exercise_backup_lifecycle()
        finally:
            # Only resources created by this disposable test are removed.
            for target in targets:
                target.compose(image, "down", "--volumes")
                docker("network", "rm", target.project + "_edge")
            for container in created:
                docker("rm", "-fv", container)
            if restore_created:
                docker("volume", "rm", restore_volume)
            for derived_image in derived:
                docker("image", "rm", derived_image)


if __name__ == "__main__":
    main()
