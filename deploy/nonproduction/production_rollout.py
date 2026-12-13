#!/usr/bin/env python3
"""Root-operator, STAGE-gated production upgrade; no bootstrap or live setup."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import hashlib
import os
from pathlib import Path
import platform
import re
import stat
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import uuid

from candidate_evidence import Invalid
from rollout import (BACKUP_IMAGE, DIGEST, IMAGE, Refusal, DockerLaunchRefused, backup, docker, inspect, load_target,
                     owned, private_record, private_record_snapshot, require, retain_deployment_record, save, stage_lease, target_lock,
                     PROMOTION_WORK_SECONDS, PROMOTION_RECOVERY_SECONDS, command_deadline,
                     bounded_timeout, check_deadline, verify_public_health, require_config_digest_store)
from stage_acceptance import PRINCIPAL, sha256_file, verify_review_locked

NAMESPACE = "hypercord-production-promotion"
CUTOVER = b"stage-gated-v1\n"


def generation(path, *, private=False):
    if private:
        owned(path)
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and st.st_uid == os.geteuid()
            and not st.st_mode & 0o022, "Untrusted production configuration file")
    return [st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns]


def trusted_directory(path):
    st = path.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid()
            and not st.st_mode & 0o022, "Untrusted production directory")


def write_image_env(path, reference):
    fd, name = tempfile.mkstemp(prefix=".image-env-", dir=path.parent)
    try:
        with os.fdopen(fd, "w") as out:
            out.write("HYPERCORD_IMAGE=" + reference + "\n")
            out.flush()
            os.fsync(out.fileno())
        os.replace(name, path)
        fd = os.open(path.parent, os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        if os.path.exists(name):
            os.unlink(name)


@dataclass(frozen=True)
class Production:
    control: Path
    directory: Path
    project: str
    network_id: str
    configuration_digest: str
    lab: bool = False

    @property
    def deploy_dir(self):
        return self.directory / "deploy"

    @property
    def volume(self):
        return self.project + "_app_data"

    @property
    def image_env(self):
        return self.deploy_dir / "image.env"

    @property
    def state_path(self):
        return self.control / "promotion.json"

    def reference(self, digest):
        require(DIGEST.fullmatch(digest), "Invalid immutable production digest")
        return digest if self.lab else IMAGE + "@" + digest

    def validate(self):
        require_config_digest_store()
        require(re.fullmatch(r"[a-z0-9][a-z0-9_-]*", self.project)
                and not self.project.startswith(("hypercord-dev", "hypercord-stage")),
                "Invalid production project")
        if self.lab:
            require(re.fullmatch(r"hypercord-prod-lab-[0-9a-f]{16}", self.project),
                    "Invalid disposable production project")
        else:
            require(os.geteuid() == 0 and not self.project.startswith("hypercord-prod-lab-"),
                    "Root production operator required")
            for path in self.directory.parents:
                trusted_directory(path)
        require(self.directory.is_absolute() and self.directory == self.directory.resolve()
                and DIGEST.fullmatch(self.configuration_digest)
                and re.fullmatch(r"[0-9a-f]{64}", self.network_id), "Invalid production target")
        owned(self.control, directory=True)
        for directory in (self.directory, self.deploy_dir, self.deploy_dir / "coturn"):
            trusted_directory(directory)
        marker = self.deploy_dir / "promotion-only"
        generation(marker, private=True)
        require(marker.read_bytes() == CUTOVER, "Production cutover has not been authorized")
        legacy_fence = self.deploy_dir / "recovery-required"
        require(not legacy_fence.exists() and not legacy_fence.is_symlink(),
                "Unresolved legacy production recovery")
        self.policy_generation()
        if not self.lab:
            # Older installed forced commands must not remain a parallel
            # mutating path, even if a caller dispatches a historical workflow.
            legacy = Path("/usr/local/sbin/hypercord-deploy")
            for path in legacy.parents:
                trusted_directory(path)
            packaged = Path(__file__).resolve().with_name("legacy-probe-only.sh")
            generation(legacy)
            generation(packaged)
            require(legacy.read_bytes() == packaged.read_bytes(),
                    "Installed legacy command is not the reviewed probe-only command")
            owned(self.control / "registry", directory=True)
            owned(self.control / "registry" / "config.json")
            for path, group in ((self.directory / "firebase-sa.json", 10001),
                                (self.deploy_dir / "coturn" / "turnserver.conf", 65533)):
                st = path.lstat()
                require(not st.st_mode & 0o007
                        and (not st.st_mode & 0o070 or st.st_gid == group),
                        "Production secret file permissions are too broad")
        network = inspect("network", self.project + "_default")
        require(network["Id"] == self.network_id and network["Driver"] == "bridge",
                "Production network identity changed")

    def policy_generation(self):
        # No secret values or hashes of secret-bearing files are persisted.
        files = {
            "runtime": self.directory / ".env",
            "firebase": self.directory / "firebase-sa.json",
            "compose": self.deploy_dir / "docker-compose.yml",
            "caddy": self.deploy_dir / "Caddyfile",
            "turn": self.deploy_dir / "coturn" / "turnserver.conf",
            "cutover": self.deploy_dir / "promotion-only",
            "target": self.control / "target.json",
            "signers": self.control / "reviewer-allowed-signers",
        }
        if not self.lab:
            files["legacy_command"] = Path("/usr/local/sbin/hypercord-deploy")
            files["legacy_packaged"] = Path(__file__).resolve().with_name("legacy-probe-only.sh")
        return {key: generation(path, private=key in ("runtime", "cutover", "target", "signers"))
                for key, path in files.items()}

    def compose(self, *args, timeout=120):
        return docker("compose", "--project-name", self.project,
                      "--project-directory", str(self.deploy_dir),
                      "--env-file", str(self.directory / ".env"),
                      "--env-file", str(self.image_env),
                      "--file", str(self.deploy_dir / "docker-compose.yml"),
                      *args, timeout=timeout)

    def container(self):
        ids = self.compose("ps", "--all", "-q", "server").splitlines()
        require(len(ids) == 1, "Missing or ambiguous existing production server")
        return inspect("container", ids[0])

    def image_digest(self):
        generation(self.image_env, private=True)
        value = self.image_env.read_text()
        match = re.fullmatch(r"HYPERCORD_IMAGE=(.+)\n", value)
        require(match is not None, "Invalid production image.env")
        reference = match[1]
        prefix = "" if self.lab else IMAGE + "@"
        require(reference.startswith(prefix) and DIGEST.fullmatch(reference[len(prefix):]),
                "Production predecessor must be an immutable registry digest")
        return reference[len(prefix):]

    def observe(self, digest, *, healthy, expected_image=None):
        require(self.image_digest() == digest, "PROD predecessor or active image reference changed")
        reference = self.reference(digest)
        image_id = inspect("image", reference)["Id"]
        require(DIGEST.fullmatch(image_id) and (expected_image is None or image_id == expected_image),
                "Production local image identity mismatch")
        app = self.container()
        config, host = app["Config"], app["HostConfig"]
        labels = config.get("Labels") or {}
        networks = app["NetworkSettings"]["Networks"]
        require(labels.get("com.docker.compose.project") == self.project
                and labels.get("com.docker.compose.service") == "server"
                and app["Image"] == image_id and config["Image"] == reference
                and set(networks) == {self.project + "_default"}
                and networks[self.project + "_default"]["NetworkID"] == self.network_id
                and config["User"] == "10001:10001" and host["ReadonlyRootfs"]
                and not host["Privileged"] and not host.get("CapAdd")
                and {str(cap).upper() for cap in host.get("CapDrop") or []} == {"ALL"}
                and any(option in ("no-new-privileges", "no-new-privileges:true")
                        for option in host.get("SecurityOpt") or []),
                "Production container identity or isolation mismatch")
        mounts = app["Mounts"]
        data = [mount for mount in mounts if mount["Destination"] == "/data"]
        require(len(data) == 1 and data[0]["Type"] == "volume"
                and data[0]["Name"] == self.volume and data[0]["RW"],
                "Unexpected production data mount")
        binds = {mount["Destination"]: mount for mount in mounts if mount["Type"] == "bind"}
        require(len(mounts) == 3 and set(binds) == {"/app/firebase-sa.json", "/host-log"}
                and not any(mount["RW"] for mount in binds.values())
                and binds["/app/firebase-sa.json"]["Source"] == str(self.directory / "firebase-sa.json")
                and Path(binds["/host-log"]["Source"]).is_absolute(),
                "Unexpected production bind mounts")
        volume = inspect("volume", self.volume)
        volume_labels = volume.get("Labels") or {}
        require(volume["Driver"] == "local" and not volume.get("Options")
                and volume_labels.get("com.docker.compose.project") == self.project
                and volume_labels.get("com.docker.compose.volume") == "app_data",
                "Unexpected production volume identity")
        require(docker("ps", "-aq", "--no-trunc", "--filter", f"volume={self.volume}").splitlines()
                == [app["Id"]], "Production volume is also attached to another container")
        if healthy:
            require(app["State"]["Running"] and app["State"].get("Health", {}).get("Status") == "healthy",
                    "Production server is not healthy")
            docker("exec", app["Id"], "wget", "-q", "-O", "/dev/null",
                   "http://127.0.0.1:8080/healthz", timeout=10)
        else:
            require(not app["State"]["Running"], "Production predecessor has not stopped")
        shape = {
            "mounts": sorted([{key: mount.get(key) for key in
                               ("Type", "Name", "Source", "Destination", "RW")}
                              for mount in mounts], key=lambda mount: mount["Destination"]),
            "host": {key: host.get(key) for key in ("PortBindings", "CapAdd", "CapDrop",
                     "SecurityOpt", "ReadonlyRootfs", "Privileged", "GroupAdd", "RestartPolicy",
                     "NanoCpus", "Memory", "PidsLimit", "Tmpfs", "ExtraHosts", "NetworkMode")},
        }
        return {"digest": digest, "image_id": image_id, "project": self.project,
                "volume": self.volume, "network_id": self.network_id,
                "container_id": app["Id"], "started_at": app["State"]["StartedAt"],
                "runtime_shape": shape, "policy_generation": self.policy_generation(),
                "image_env_generation": generation(self.image_env, private=True)}

    def verify_public_health(self, expected_image):
        # Disposable internal-network fixtures have no public ingress. The
        # separate real HTTPS probe fixture exercises the shared verifier.
        if self.lab:
            return
        image = inspect("image", expected_image)
        require(image["Id"] == expected_image, "Production public probe image identity changed")
        verify_public_health(image_version(image)[0])

    def ensure_available(self, observed):
        path = self.state_path
        if path.exists() or path.is_symlink():
            state = private_record(path)
            require(state.get("phase") in ("ready", "aborted", "maintenance-ready"), "Unresolved production promotion")
            require(state.get("observed") == observed,
                    "Production changed since recorded promotion; reconcile manually")


def load_production():
    require(os.geteuid() == 0, "Root production operator required")
    base = Path("/etc/hypercord")
    for path in (Path("/etc"), base):
        trusted_directory(path)
    control = base / "production"
    owned(control, directory=True)
    config = private_record(control / "target.json")
    require(set(config) == {"app_dir", "project", "network_id", "configuration_digest"},
            "Invalid production target configuration")
    return Production(control, Path(config["app_dir"]), config["project"],
                      config["network_id"], config["configuration_digest"])


def accepted_subject(stage, prod, lease_id, predecessor):
    review = verify_review_locked(stage, lease_id, predecessor)
    lease = stage_lease(stage)
    require(lease["policy"]["configuration_digest"] == prod.configuration_digest,
            "Approved STAGE/PROD configuration policy differs")
    arch = {"x86_64": "amd64", "aarch64": "arm64"}.get(platform.machine())
    require(arch is not None and arch == lease["platform"],
            "Production platform differs from actually accepted STAGE platform")
    candidate = lease["candidate"]
    require(candidate["index_digest"] != predecessor, "Candidate already equals predecessor")
    return {"schema": 1, "stage": review, "source_sha": candidate["source_sha"],
            "candidate_digest": candidate["index_digest"],
            "candidate_run_id": candidate["run_id"], "candidate_run_attempt": candidate["run_attempt"],
            "candidate_platform": arch, "candidate_manifest": candidate["platforms"][arch]["manifest"],
            "candidate_image": candidate["platforms"][arch]["image"],
            "configuration_digest": prod.configuration_digest,
            "client_artifacts_digest": lease["policy"]["client_artifacts_digest"],
            "stage_issuer": lease["policy"]["issuer"]}


def full_subject(stage, prod, lease_id, predecessor, *, healthy=True):
    subject = accepted_subject(stage, prod, lease_id, predecessor)
    subject["production"] = prod.observe(predecessor, healthy=healthy)
    return subject


def preflight_backup(prod):
    """Verify backup storage and the pinned utility before production downtime."""
    backup_dir = prod.directory / "backups"
    if backup_dir.exists() or backup_dir.is_symlink():
        st = backup_dir.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid == os.geteuid()
                and not st.st_mode & 0o077, "Untrusted production backup directory")
        storage = backup_dir
    else:
        storage = prod.directory

    if prod.lab:
        min_free_mib = 1
    else:
        from operations_readiness import operations_directory
        from periodic_backup import validate_policy
        policy_path = operations_directory() / "backup-policy.json"
        policy = validate_policy(private_record(policy_path))
        min_free_mib = policy["contours"]["production"]["min_free_mib"]

    def require_backup_space():
        fs = os.statvfs(storage)
        require(fs.f_bavail * fs.f_frsize // 1024**2 >= min_free_mib,
                "Insufficient approved production backup free space")

    require_backup_space()
    # Pull the digest-pinned utility while the current production server is
    # still healthy. Never discover a missing backup image after stopping it.
    if not prod.lab:
        docker("pull", BACKUP_IMAGE, timeout=300)
    inspect("image", BACKUP_IMAGE)
    require_backup_space()


def require_separate_signing_key(signature, other_policy):
    # OpenSSH finds the key embedded in the signature even when the other
    # allowed-signers entry uses a different principal or signature namespace.
    result = subprocess.run(
        ["/usr/bin/ssh-keygen", "-Y", "find-principals", "-f", str(other_policy),
         "-s", str(signature)], capture_output=True, timeout=bounded_timeout(10), check=False,
        env={"PATH": "/usr/bin:/bin", "HOME": "/root", "LC_ALL": "C"})
    require(result.returncode != 0 and not result.stdout
            and result.stderr.strip() == b"No principal matched.",
            "Reviewer signing key overlaps the other approval policy or cannot be verified")


def require_approval_time(approval, subject):
    issued = datetime.fromisoformat(approval["issued_at"])
    expires = datetime.fromisoformat(approval["expires_at"])
    now = datetime.now(timezone.utc)
    require(issued.tzinfo is not None and expires.tzinfo is not None
            and issued <= now < expires <= issued + timedelta(hours=24)
            and expires <= datetime.fromisoformat(subject["stage"]["expires_at"]),
            "Production approval expired or invalid")


def require_current_approval(prod, subject, expected_digest):
    # The caller already authenticated these exact bytes under both target
    # locks. Recheck the bounded current record and clock after image.env
    # persistence; do not extend the approval or re-sign anything.
    approval, raw = private_record_snapshot(prod.control / "approval.json")
    require("sha256:" + hashlib.sha256(raw).hexdigest() == expected_digest,
            "Production approval changed")
    require_approval_time(approval, subject)


def signed_approval(stage, prod, subject):
    path = prod.control / "approval.json"
    signature = prod.control / "approval.json.sig"
    approval, raw = private_record_snapshot(path)
    digest = "sha256:" + hashlib.sha256(raw).hexdigest()
    require(set(approval) == {"schema", "subject", "reviewer", "issued_at", "expires_at"}
            and type(approval["schema"]) is int and approval["schema"] == 1
            and approval["subject"] == subject and PRINCIPAL.fullmatch(approval["reviewer"])
            and approval["reviewer"] not in (subject["stage"]["reviewer"], subject["stage_issuer"]),
            "Production approval subject or independent reviewer mismatch")
    require_approval_time(approval, subject)
    sha256_file(signature, 65536)
    signers = prod.control / "reviewer-allowed-signers"
    sha256_file(signers, 65536)
    result = subprocess.run(
        ["/usr/bin/ssh-keygen", "-Y", "verify", "-f", str(signers),
         "-I", approval["reviewer"], "-n", NAMESPACE, "-s", str(signature)],
        input=raw, capture_output=True, timeout=bounded_timeout(10), check=False,
        env={"PATH": "/usr/bin:/bin", "HOME": "/root", "LC_ALL": "C"})
    require(result.returncode == 0, "Production reviewer signature not trusted")
    require_separate_signing_key(signature, stage.directory / "reviewer-allowed-signers")
    stage_signature = (stage.directory / "acceptance-evidence" /
                       subject["stage"]["lease_id"] / "review.json.sig")
    require_separate_signing_key(stage_signature, signers)
    require_current_approval(prod, subject, digest)
    return digest


def require_no_publication_hold(prod):
    # Presence alone fences mutations, including a malformed or dangling file.
    # Only the root operator may reconcile and remove the hold under the lock.
    path = prod.control / "publication-hold.json"
    require(not path.exists() and not path.is_symlink(),
            "Production publication hold requires operator reconciliation")


def prepare(stage, prod, lease_id, predecessor):
    stage.validate()
    prod.validate()
    with target_lock(stage), target_lock(SimpleNamespace(directory=prod.deploy_dir)):
        require_no_publication_hold(prod)
        subject = full_subject(stage, prod, lease_id, predecessor)
        prod.ensure_available(subject["production"])
        return subject


def image_version(image):
    value = (image.get("Config", {}).get("Labels") or {}).get("org.opencontainers.image.version")
    require(isinstance(value, str) and re.fullmatch(r"(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})\.(?:0|[1-9][0-9]{0,8})", value),
            "Missing or invalid production image version")
    return value, tuple(map(int, value.split(".")))


def require_forward_version(stage, previous, image):
    # Use immutable image identities observed under the target locks, not
    # an untrusted public health response. Recovery of the old instance does
    # not pass through this new-promotion admission gate.
    old_image = inspect("image", previous["image_id"])
    require(old_image["Id"] == previous["image_id"], "Production predecessor image identity changed")
    _, old_version = image_version(old_image)
    new_label, new_version = image_version(image)
    lease = stage_lease(stage)
    require(lease is not None and lease["candidate"]["release_tag"] == "v" + new_label,
            "Production candidate image version differs from release tag")
    require(new_version >= old_version, "Production version downgrade refused")


def require_retained_manifest(subject, request):
    if "retained_manifest" in request:
        require(request["retained_manifest"] == subject["client_artifacts_digest"],
                "Retained client manifest differs from the approved production subject")


def retry_ready_receipt(stage, prod, lease_id, predecessor, request):
    """Return a receipt only for the exact still-running completed transaction.

    A runner may lose its response or artifact upload after the host commits.
    Reissuing the same authorized receipt must not redeploy or touch the volume.
    """
    path = prod.state_path
    if not path.exists() and not path.is_symlink():
        return None
    record = private_record(path)
    if record.get("phase") != "ready":
        return None
    subject = record["subject"]
    if (subject["production"]["digest"] != predecessor
            or subject["stage"]["lease_id"] != lease_id
            or subject["candidate_digest"] != request["candidate"]["index_digest"]
            or record["approval_sha256"] != request["approval_sha256"]):
        return None
    require(request["lease_id"] == lease_id and request["expected_previous"] == predecessor,
            "Requested receipt subject differs")
    require(request["candidate"] == stage_lease(stage)["candidate"],
            "Requested release candidate differs")
    expected = {key: value for key, value in subject.items() if key != "production"}
    require(accepted_subject(stage, prod, lease_id, predecessor) == expected,
            "STAGE acceptance changed since production promotion")
    require(signed_approval(stage, prod, subject) == record["approval_sha256"],
            "Production approval changed")
    require_retained_manifest(subject, request)
    observed = prod.observe(subject["candidate_digest"], healthy=True,
                            expected_image=subject["candidate_image"])
    require(observed == record["observed"], "Production instance changed since promotion")
    prod.verify_public_health(subject["candidate_image"])
    require(prod.observe(subject["candidate_digest"], healthy=True,
                         expected_image=subject["candidate_image"]) == observed,
            "Production instance changed during public health check")
    require(signed_approval(stage, prod, subject) == record["approval_sha256"], "Production approval changed")
    return record


def promote(stage, prod, lease_id, predecessor, *, wait=180, expected_request=None):
    work_deadline = time.monotonic() + PROMOTION_WORK_SECONDS
    with command_deadline(work_deadline):
        return _promote(stage, prod, lease_id, predecessor, wait=wait,
                        expected_request=expected_request,
                        recovery_deadline=work_deadline + PROMOTION_RECOVERY_SECONDS)


def _promote(stage, prod, lease_id, predecessor, *, wait, expected_request, recovery_deadline):
    stage.validate()
    prod.validate()
    # Fixed order on every path: STAGE then PROD. Never release STAGE during
    # downtime, backup or execution. No old printed receipt is trusted.
    with target_lock(stage), target_lock(SimpleNamespace(directory=prod.deploy_dir)):
        require_no_publication_hold(prod)
        if expected_request is not None:
            receipt = retry_ready_receipt(stage, prod, lease_id, predecessor, expected_request)
            if receipt is not None:
                return receipt
        subject = full_subject(stage, prod, lease_id, predecessor)
        previous = subject["production"]
        prod.ensure_available(previous)
        approval_digest = signed_approval(stage, prod, subject)
        if expected_request is not None:
            require(expected_request["candidate"] == stage_lease(stage)["candidate"]
                    and expected_request["lease_id"] == lease_id
                    and expected_request["expected_previous"] == predecessor
                    and expected_request["approval_sha256"] == approval_digest,
                    "Requested release candidate or production approval differs")
            require_retained_manifest(subject, expected_request)
        candidate = subject["candidate_digest"]
        reference = prod.reference(candidate)
        if not prod.lab:
            docker("pull", reference, timeout=300,
                   env={"DOCKER_CONFIG": str(prod.control / "registry")})
        image = inspect("image", reference)
        require(image["Id"] == subject["candidate_image"], "Pulled production platform differs from STAGE")
        if not prod.lab:
            require((image["Config"].get("Labels") or {}).get("org.opencontainers.image.revision")
                    == subject["source_sha"], "Production candidate source mismatch")
        require_forward_version(stage, previous, image)
        if not prod.lab:
            require(Path("/usr/bin/curl").is_file() and os.access("/usr/bin/curl", os.X_OK),
                    "Production HTTPS probe executable unavailable")

        def fresh(*, healthy):
            prod.validate()
            observed = full_subject(stage, prod, lease_id, predecessor, healthy=healthy)
            require(observed == subject, "Production or STAGE subject changed")
            require(signed_approval(stage, prod, subject) == approval_digest, "Production approval changed")

        prod.compose("config", "--quiet")
        fresh(healthy=True)
        preflight_backup(prod)
        # The pinned utility pull may take time; recheck STAGE, PROD and the
        # independent approval immediately before fencing the deployment.
        fresh(healthy=True)
        record = {"schema": 1, "phase": "pending", "promotion_id": uuid.uuid4().hex,
                  "subject": subject, "approval_sha256": approval_digest, "backup": None}
        if prod.state_path.exists() or prod.state_path.is_symlink():
            record["prior_record_id"] = retain_deployment_record(prod.control, private_record(prod.state_path))
        check_deadline()
        save(prod.state_path, record)
        candidate_started = False
        stop_unconfirmed = False
        try:
            check_deadline()
            stop_unconfirmed = True
            try:
                prod.compose("stop", "server")
            except DockerLaunchRefused:
                # Only a refusal before subprocess creation proves that no
                # stop was submitted. All other failures remain uncertain.
                stop_unconfirmed = False
                raise
            stop_unconfirmed = False
            fresh(healthy=False)
            record["backup"] = backup(prod, pull_policy="never")
            save(prod.state_path, record)
            fresh(healthy=False)
            check_deadline()
            write_image_env(prod.image_env, reference)
            check_deadline()
            require_current_approval(prod, subject, approval_digest)
            candidate_started = True
            try:
                prod.compose("up", "-d", "--no-deps", "--pull", "never", "--wait",
                             "--wait-timeout", str(wait), "server", timeout=wait + 30)
            except DockerLaunchRefused:
                # No Compose subprocess was submitted. Only this specific
                # admission refusal can safely use exact-predecessor recovery.
                candidate_started = False
                raise
            observed = prod.observe(candidate, healthy=True, expected_image=subject["candidate_image"])
            require(observed["runtime_shape"] == previous["runtime_shape"]
                    and observed["policy_generation"] == previous["policy_generation"],
                    "Production runtime policy changed")
            prod.verify_public_health(subject["candidate_image"])
            require(prod.observe(candidate, healthy=True, expected_image=subject["candidate_image"]) == observed,
                    "Production instance changed during public health check")
            # Verify fresh STAGE and approval even after candidate health passes.
            require(accepted_subject(stage, prod, lease_id, predecessor) ==
                    {key: value for key, value in subject.items() if key != "production"},
                    "STAGE acceptance changed during production promotion")
            require(signed_approval(stage, prod, subject) == approval_digest, "Production approval changed")
            check_deadline()
            record.update(phase="ready", observed=observed)
            save(prod.state_path, record)
            return record
        except BaseException:
            # Recovery gets its own bounded window even if normal work
            # consumed the full budget. Never asynchronously interrupt state saves.
            with command_deadline(min(recovery_deadline, time.monotonic() + PROMOTION_RECOVERY_SECONDS)):
                record["phase"] = "recovery-required"
                if stop_unconfirmed:
                    # The daemon may still be stopping the predecessor after
                    # the client exits. Neither Running nor a healthy response
                    # establishes completion of the outstanding operation.
                    # Leave the reference untouched and require reconciliation.
                    record["recovery_reason"] = "predecessor-stop-unconfirmed"
                    save(prod.state_path, record)
                elif candidate_started:
                    # A candidate may have migrated data. Keep the candidate ref
                    # and archive; no previous-binary restart or data restore.
                    try:
                        prod.compose("stop", "server")
                    finally:
                        save(prod.state_path, record)
                else:
                    try:
                        if prod.image_digest() != predecessor:
                            write_image_env(prod.image_env, prod.reference(predecessor))
                        current = prod.container()
                        require(current["Id"] == previous["container_id"] and current["Image"] == previous["image_id"]
                                and prod.policy_generation() == previous["policy_generation"],
                                "Previous container or policy changed")
                        if not current["State"]["Running"]:
                            # A failed backup must not leave a foreign attachment
                            # when the previous writer resumes.
                            prod.observe(predecessor, healthy=False, expected_image=previous["image_id"])
                            docker("start", current["Id"])
                        # Poll the exact existing container; never recreate it.
                        deadline = time.monotonic() + wait
                        while True:
                            try:
                                observed = prod.observe(predecessor, healthy=True,
                                                        expected_image=previous["image_id"])
                                break
                            except Refusal:
                                check_deadline()
                                if time.monotonic() >= deadline:
                                    raise
                                time.sleep(bounded_timeout(0.5))
                        require(observed["container_id"] == previous["container_id"]
                                and observed["runtime_shape"] == previous["runtime_shape"]
                                and observed["policy_generation"] == previous["policy_generation"],
                                "Previous runtime identity changed")
                        record.update(phase="aborted", observed=observed)
                    finally:
                        save(prod.state_path, record)
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "promote"))
    parser.add_argument("lease_id")
    parser.add_argument("expected_previous")
    args = parser.parse_args()
    require(os.geteuid() == 0, "Root production operator required")
    require(re.fullmatch(r"[0-9a-f]{32}", args.lease_id)
            and DIGEST.fullmatch(args.expected_previous), "Invalid promotion subject")
    prod = load_production()
    stage = load_target("stage")
    if args.action == "prepare":
        # Private root-owned operator custody only.
        save(prod.control / "approval-subject.json",
             prepare(stage, prod, args.lease_id, args.expected_previous))
        print("Private production approval subject prepared")
    else:
        result = promote(stage, prod, args.lease_id, args.expected_previous)
        print("Production candidate healthy; promotion ID " + result["promotion_id"])


if __name__ == "__main__":
    try:
        main()
    except (Invalid, Refusal, OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        print(f"Production promotion refused: {exc if isinstance(exc, (Invalid, Refusal)) else type(exc).__name__}",
              file=sys.stderr)
        sys.exit(1)
