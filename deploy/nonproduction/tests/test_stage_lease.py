from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
import tempfile
import unittest
import unittest.mock
import os
import json
import hashlib

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from rollout import Refusal, Target, lease_active, private_record, require_stage_unleased, save
import rollout
import stage_acceptance


class StageLeaseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.now = datetime.now(timezone.utc)
        self.record = {
            "schema": 1, "phase": "active", "lease_id": "a" * 32,
            "issued_at": (self.now - timedelta(minutes=1)).isoformat(),
            "expires_at": (self.now + timedelta(hours=1)).isoformat(),
        }

    def target(self, environment):
        return Target(environment, self.directory, "hypercord-" + environment,
                      "a" * 64, "0.5", "256m")

    def test_expiry_boundary_and_revocation(self):
        self.assertTrue(lease_active(self.record, self.now))
        self.assertFalse(lease_active(self.record, datetime.fromisoformat(self.record["expires_at"])))
        self.assertFalse(lease_active(dict(self.record, phase="revoked"), self.now))

    def test_invalid_leases_fail_closed(self):
        for changes in ({"schema": True}, {"phase": "unknown"}, {"lease_id": "bad"},
                        {"issued_at": (self.now + timedelta(seconds=1)).isoformat()},
                        {"expires_at": (self.now + timedelta(hours=49)).isoformat()},
                        {"expires_at": (self.now - timedelta(hours=1)).isoformat()}):
            with self.subTest(changes=changes), self.assertRaises(Refusal):
                lease_active(dict(self.record, **changes), self.now)

    def test_active_stage_lease_does_not_block_dev(self):
        path = self.directory / "acceptance-lease.json"
        save(path, self.record)
        require_stage_unleased(self.target("dev"))
        with self.assertRaisesRegex(Refusal, "lease is active"):
            require_stage_unleased(self.target("stage"))
        save(path, dict(self.record, phase="revoked"))
        require_stage_unleased(self.target("stage"))

    def test_expired_lease_allows_new_rollout(self):
        save(self.directory / "acceptance-lease.json",
             dict(self.record, issued_at=(self.now - timedelta(hours=2)).isoformat(),
                  expires_at=(self.now - timedelta(hours=1)).isoformat()))
        require_stage_unleased(self.target("stage"))

    def test_duplicate_or_untrusted_lease_record_rejected(self):
        path = self.directory / "acceptance-lease.json"
        path.write_text('{"schema":1,"schema":1}')
        path.chmod(0o600)
        with self.assertRaisesRegex(Refusal, "Duplicate"):
            private_record(path)
        path.chmod(0o644)
        with self.assertRaisesRegex(Refusal, "Expected private"):
            private_record(path)


    def test_private_record_snapshot_size_and_type_checks(self):
        path = self.directory / "record.json"
        raw = b"{}" + b" " * (65536 - 2)
        path.write_bytes(raw)
        path.chmod(0o600)
        self.assertEqual(rollout.private_record_snapshot(path), ({}, raw))
        path.write_bytes(raw + b" ")
        with self.assertRaisesRegex(Refusal, "too large"):
            rollout.private_record_snapshot(path)
        path.write_bytes(b'{"schema":1,"schema":1}')
        with self.assertRaisesRegex(Refusal, "Duplicate"):
            rollout.private_record_snapshot(path)
        path.write_bytes(b"{}")
        path.chmod(0o644)
        with self.assertRaisesRegex(Refusal, "Expected private"):
            rollout.private_record_snapshot(path)
        path.chmod(0o600)
        link = self.directory / "link.json"
        link.symlink_to(path)
        with self.assertRaisesRegex(Refusal, "Expected private"):
            rollout.private_record_snapshot(link)


class StageLeaseHistoryTests(unittest.TestCase):
    """Regression tests for STAGE acceptance lease history archival and evidence orphan detection."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.now = datetime.now(timezone.utc)
        self.base_record = {
            "schema": 1, "phase": "active", "lease_id": "a" * 32,
            "issued_at": (self.now - timedelta(minutes=1)).isoformat(),
            "expires_at": (self.now + timedelta(hours=1)).isoformat(),
            "candidate": {"index_digest": "sha256:" + "b" * 64, "source_sha": "c" * 40},
            "platform": "amd64",
            "deployment": {"deployment_id": "d" * 32},
            "expected_prod_predecessor": "sha256:" + "e" * 64,
            "policy": {"schema": 1, "issuer": "test", "suite_sha": "f" * 40},
            "policy_digest": "sha256:" + "8" * 64,
            "reviewer_signers_digest": "sha256:" + "9" * 64,
            "custody_generation": {},
        }

        def _docker_side_effect(*args, **kwargs):
            if args[0] == "info":
                return json.dumps({"driver": "overlay2", "status": [["Backing Filesystem", "extfs"],
                                                                  ["Supports d_type", "true"]]})
            self.assertEqual(args, ("network", "inspect", "hypercord-stage_edge"))
            target = self.target("stage")
            network_id = target.network_id
            return json.dumps([{"Id": network_id, "Internal": True, "Driver": "bridge"}])

        docker_patcher = unittest.mock.patch.object(rollout, "docker", side_effect=_docker_side_effect)
        docker_patcher.start()
        self.addCleanup(docker_patcher.stop)

        def _observe_side_effect(target):
            state = private_record(target.directory / "deployment.json")
            return {key: state[key] for key in ("project", "network_id", "digest", "image_id",
                                                 "source_sha", "deployment_id", "container_id",
                                                 "started_at", "application_policy")}

        observe_patcher = unittest.mock.patch.object(stage_acceptance, "observe", side_effect=_observe_side_effect)
        observe_patcher.start()
        self.addCleanup(observe_patcher.stop)

    def target(self, environment):
        return Target(environment, self.directory, "hypercord-" + environment,
                      "a" * 64, "0.5", "256m")

    def _setup_minimal_stage(self, lease_record=None):
        """Set up minimal STAGE target directory structure for acquire()."""
        target_dir = self.directory
        target_dir.mkdir(parents=True, exist_ok=True)
        (target_dir / "runtime.env").write_text("TEST=1\n")
        (target_dir / "runtime.env").chmod(0o600)
        (target_dir / "candidate.json").write_text('{"schema":3,"repository":"Forexpuk/hypercord","run_id":1,"run_attempt":1,"oci_build_invocation":"https://github.com/Forexpuk/hypercord/actions/runs/1/attempts/1","source_sha":"' + "c" * 40 + '","workflow_sha":"' + "c" * 40 + '","oci_build_workflow_sha":"' + "c" * 40 + '","release_tag":"v1.0.0","index_digest":"sha256:' + "b" * 64 + '","runtime_tested_platform":"amd64","platforms":{"amd64":{"manifest":"sha256:' + "1" * 64 + '","image":"sha256:' + "2" * 64 + '"},"arm64":{"manifest":"sha256:' + "3" * 64 + '","image":"sha256:' + "4" * 64 + '"}}}')
        (target_dir / "candidate.json").chmod(0o600)
        (target_dir / "stage-policy.json").write_text('{"schema":1,"issuer":"test","suite_sha":"' + "f" * 40 + '","configuration_digest":"sha256:' + "5" * 64 + '","dependencies_digest":"sha256:' + "6" * 64 + '","client_artifacts_digest":"sha256:' + "7" * 64 + '"}')
        (target_dir / "stage-policy.json").chmod(0o600)
        (target_dir / "reviewer-allowed-signers").write_text("test ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIIN7+test\n")
        (target_dir / "reviewer-allowed-signers").chmod(0o600)
        (target_dir / "deployment.json").write_text('{"phase":"ready","environment":"stage","project":"hypercord-stage","network_id":"' + "a" * 64 + '","digest":"sha256:' + "b" * 64 + '","image_id":"sha256:' + "2" * 64 + '","source_sha":"' + "c" * 40 + '","deployment_id":"' + "d" * 32 + '","container_id":"container123","started_at":"2024-01-01T00:00:00Z","application_policy":{}}')
        (target_dir / "deployment.json").chmod(0o600)
        if lease_record:
            save(target_dir / "acceptance-lease.json", lease_record)

    def test_signed_review_and_evidence_use_single_file_snapshots(self):
        import io
        from collections import Counter
        from stage_acceptance_lab import create_key, write_evidence, write_review

        self._setup_minimal_stage()
        target = self.target("stage")
        key = self.directory / "fixture-reviewer"
        create_key(key)
        signers = self.directory / "reviewer-allowed-signers"
        signers.write_text("reviewer " + key.with_suffix(".pub").read_text())
        predecessor = "sha256:" + "e" * 64
        lease = stage_acceptance.acquire(target, "d" * 32, predecessor, 1)
        lease_path = self.directory / "acceptance-lease.json"
        evidence = self.directory / "acceptance-evidence" / lease["lease_id"]
        evidence.parent.mkdir(mode=0o700)
        evidence.mkdir(mode=0o700)
        write_evidence(evidence, lease_path, lease)
        write_review(evidence, lease_path, key)
        expected = {evidence / (name + ".json") for name in stage_acceptance.CHECKS | {"review"}}
        reads = Counter()
        def track(opener):
            def opened(path, *args, **kwargs):
                if isinstance(path, (str, Path)) and Path(path) in expected:
                    reads[Path(path)] += 1
                return opener(path, *args, **kwargs)
            return opened
        with unittest.mock.patch.object(io, "open", side_effect=track(io.open)), \
                unittest.mock.patch.object(os, "open", side_effect=track(os.open)):
            verified = stage_acceptance.verify_review(target, lease["lease_id"], predecessor)
        self.assertEqual(verified["review_sha256"], stage_acceptance.sha256_file(evidence / "review.json"))
        self.assertEqual(reads, Counter({path: 1 for path in expected}))

    def test_review_checks_expiration_at_completion(self):
        from stage_acceptance_lab import create_key, write_evidence, write_review
        self._setup_minimal_stage()
        target = self.target("stage")
        key = self.directory / "fixture-reviewer"
        create_key(key)
        signers = self.directory / "reviewer-allowed-signers"
        signers.write_text("reviewer " + key.with_suffix(".pub").read_text())
        predecessor = "sha256:" + "e" * 64
        lease = stage_acceptance.acquire(target, "d" * 32, predecessor, 1)
        lease_path = self.directory / "acceptance-lease.json"
        evidence = self.directory / "acceptance-evidence" / lease["lease_id"]
        evidence.parent.mkdir(mode=0o700)
        evidence.mkdir(mode=0o700)
        write_evidence(evidence, lease_path, lease)
        write_review(evidence, lease_path, key)
        expiry = datetime.fromisoformat(lease["expires_at"])
        valid = expiry - timedelta(microseconds=1)
        for completion, allowed in ((valid, True), (expiry, False),
                                    (expiry + timedelta(seconds=1), False)):
            with self.subTest(completion=completion):
                times = iter((valid, valid, completion))
                class Clock(datetime):
                    @classmethod
                    def now(cls, tz=None):
                        return next(times)
                with unittest.mock.patch.object(stage_acceptance, "datetime", Clock):
                    if allowed:
                        result = stage_acceptance.verify_review(target, lease["lease_id"], predecessor)
                        self.assertEqual(result["lease_id"], lease["lease_id"])
                    else:
                        with self.assertRaisesRegex(Refusal, "expired"):
                            stage_acceptance.verify_review(target, lease["lease_id"], predecessor)

    def test_refused_replacement_does_not_archive_current_lease(self):
        expired = dict(self.base_record,
                       issued_at=(self.now - timedelta(hours=2)).isoformat(),
                       expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired)
        path = self.directory / "acceptance-lease.json"
        original = path.read_bytes()
        with self.assertRaisesRegex(Refusal, "STAGE deployment changed"):
            stage_acceptance.acquire(self.target("stage"), "0" * 32,
                                     "sha256:" + "e" * 64, 1, now=self.now)
        self.assertFalse((self.directory / "acceptance-lease-history").exists())
        self.assertEqual(path.read_bytes(), original)
        stage_acceptance.revoke(self.target("stage"), expired["lease_id"])
        self.assertEqual(private_record(path)["phase"], "revoked")
        stage_acceptance.acquire(self.target("stage"), "d" * 32,
                                 "sha256:" + "e" * 64, 1, now=self.now)

    def test_failed_replacement_preserves_archived_expired_lease(self):
        expired = dict(self.base_record,
                       issued_at=(self.now - timedelta(hours=2)).isoformat(),
                       expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired)
        target = self.target("stage")
        path = self.directory / "acceptance-lease.json"
        original = path.read_bytes()
        archive = self.directory / "acceptance-lease-history" / (expired["lease_id"] + ".json")
        with unittest.mock.patch.object(stage_acceptance, "save", side_effect=OSError("save failed")):
            with self.assertRaisesRegex(OSError, "save failed"):
                stage_acceptance.acquire(target, "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)
        self.assertEqual(archive.read_bytes(), original)
        inode = archive.stat().st_ino
        self.assertIs(stage_acceptance.revoke(target, expired["lease_id"]), False)
        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(archive.read_bytes(), original)
        replacement = stage_acceptance.acquire(target, "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)
        self.assertNotEqual(replacement["lease_id"], expired["lease_id"])
        self.assertEqual(archive.stat().st_ino, inode)
        self.assertEqual(archive.read_bytes(), original)
        stage_acceptance.revoke(target, replacement["lease_id"])
        self.assertEqual(private_record(path)["phase"], "revoked")

    def test_acquisition_receipt_digest_uses_precomputed_bytes_under_target_lock(self):
        self._setup_minimal_stage()
        target = self.target("stage")
        path = self.directory / "acceptance-lease.json"
        original_save = stage_acceptance.save
        original_hash = stage_acceptance.sha256_file
        saved_digests = []

        def save_while_locked(file, record):
            digest = original_save(file, record)
            if file == path:
                with self.assertRaisesRegex(Refusal, "holds the target lock"):
                    with rollout.target_lock(target):
                        self.fail("lease serialization/write is outside the target lock")
                saved_digests.append(digest)
            return digest

        def forbid_post_install_lease_read(file, maximum=stage_acceptance.MAX_EVIDENCE_BYTES):
            if file == path:
                self.fail("acquisition receipt must not read the lease back after installation")
            return original_hash(file, maximum)

        with unittest.mock.patch.object(stage_acceptance, "save", side_effect=save_while_locked), \
                unittest.mock.patch.object(stage_acceptance, "sha256_file", side_effect=forbid_post_install_lease_read):
            receipt = stage_acceptance.acquire(target, "d" * 32, "sha256:" + "e" * 64,
                                               1, now=self.now, return_receipt=True)
        self.assertEqual(len(saved_digests), 1)
        self.assertEqual(receipt["lease_sha256"], saved_digests[0])
        self.assertEqual(receipt["lease_sha256"], "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(receipt["lease_id"], private_record(path)["lease_id"])
        stage_acceptance.revoke(target, receipt["lease_id"])
        self.assertNotEqual(receipt["lease_sha256"], original_hash(path, 65536))

    def test_save_returns_digest_of_exact_serialized_json(self):
        path = self.directory / "serialized.json"
        record = {"unicode": "✓", "z": 1, "a": [True, None]}
        digest = rollout.save(path, record)
        expected = (json.dumps(record, sort_keys=True) + "\n").encode("utf-8")
        self.assertEqual(path.read_bytes(), expected)
        self.assertEqual(digest, "sha256:" + hashlib.sha256(expected).hexdigest())

    def test_expired_lease_archival_exact_bytes_and_id_addressed(self):
        """Expired lease is archived with exact bytes to ID-addressed path."""
        expired_record = dict(self.base_record,
                              issued_at=(self.now - timedelta(hours=2)).isoformat(),
                              expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired_record)

        # Capture original bytes
        original_path = self.directory / "acceptance-lease.json"
        original_bytes = original_path.read_bytes()

        # Acquire new lease (should archive the expired one)
        new_lease = stage_acceptance.acquire(
            self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # Verify history file exists at ID-addressed path
        history_path = self.directory / "acceptance-lease-history" / ("a" * 32 + ".json")
        self.assertTrue(history_path.exists())
        self.assertFalse(history_path.is_symlink())

        # Verify exact byte-for-byte match
        archived_bytes = history_path.read_bytes()
        self.assertEqual(archived_bytes, original_bytes)

        # Verify history directory mode 0700
        history_dir = self.directory / "acceptance-lease-history"
        self.assertEqual(history_dir.stat().st_mode & 0o777, 0o700)

        # Verify history file mode 0600
        self.assertEqual(history_path.stat().st_mode & 0o777, 0o600)

        # Verify new lease is active and different
        self.assertNotEqual(new_lease["lease_id"], "a" * 32)
        self.assertEqual(new_lease["phase"], "active")

    def test_revoked_lease_archival_exact_bytes(self):
        """Revoked lease is archived with exact bytes."""
        revoked_record = dict(self.base_record, phase="revoked",
                              revoked_at=(self.now - timedelta(minutes=5)).isoformat())
        self._setup_minimal_stage(revoked_record)

        original_bytes = (self.directory / "acceptance-lease.json").read_bytes()

        new_lease = stage_acceptance.acquire(
            self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        history_path = self.directory / "acceptance-lease-history" / ("a" * 32 + ".json")
        self.assertTrue(history_path.exists())
        self.assertEqual(history_path.read_bytes(), original_bytes)

    def test_history_directory_creation_retry_preserves_previous_lease(self):
        expired_record = dict(self.base_record,
                              issued_at=(self.now - timedelta(hours=2)).isoformat(),
                              expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired_record)
        target = self.target("stage")
        lease_path = self.directory / "acceptance-lease.json"
        history = self.directory / "acceptance-lease-history"
        original = lease_path.read_bytes()
        inode = lease_path.stat().st_ino
        parent_inode = self.directory.stat().st_ino
        real_fsync = os.fsync

        def fail_parent(fd):
            if os.fstat(fd).st_ino == parent_inode:
                raise OSError("injected history parent sync failure")
            return real_fsync(fd)

        for _ in range(2):
            with unittest.mock.patch.object(os, "fsync", side_effect=fail_parent):
                with self.assertRaisesRegex(OSError, "history parent sync failure"):
                    stage_acceptance.acquire(target, "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)
            self.assertTrue(history.is_dir())
            self.assertEqual(list(history.iterdir()), [])
            self.assertEqual(lease_path.read_bytes(), original)
            self.assertEqual(lease_path.stat().st_ino, inode)
        new_lease = stage_acceptance.acquire(target, "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)
        self.assertNotEqual(new_lease["lease_id"], expired_record["lease_id"])
        self.assertEqual((history / (expired_record["lease_id"] + ".json")).read_bytes(), original)
        self.assertEqual(private_record(lease_path), new_lease)

    def test_exact_history_retry_syncs_directory(self):
        history = self.directory / "history"
        history.mkdir(mode=0o700)
        lease_id = "a" * 32
        raw = b'{"test":true}'
        real_fsync = os.fsync
        def fail_directory(fd):
            import stat
            if stat.S_ISDIR(os.fstat(fd).st_mode):
                raise OSError("injected directory sync failure")
            real_fsync(fd)
        with unittest.mock.patch.object(os, "fsync", side_effect=fail_directory):
            with self.assertRaisesRegex(OSError, "injected directory sync failure"):
                stage_acceptance._atomic_write_history(history, lease_id, raw)
        path = history / (lease_id + ".json")
        self.assertEqual(path.read_bytes(), raw)
        inode = path.stat().st_ino
        with unittest.mock.patch.object(os, "fsync", side_effect=fail_directory):
            with self.assertRaisesRegex(OSError, "injected directory sync failure"):
                stage_acceptance._atomic_write_history(history, lease_id, raw)
        stage_acceptance._atomic_write_history(history, lease_id, raw)
        self.assertEqual(path.stat().st_ino, inode)
        self.assertEqual(path.read_bytes(), raw)

    def test_preexisting_exact_history_record_idempotent_not_overwritten(self):
        """Pre-existing exact history record is idempotent and not replaced."""
        expired_record = dict(self.base_record,
                              issued_at=(self.now - timedelta(hours=2)).isoformat(),
                              expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired_record)

        # Pre-create history directory and file with exact same content
        history_dir = self.directory / "acceptance-lease-history"
        history_dir.mkdir(mode=0o700)
        original_bytes = (self.directory / "acceptance-lease.json").read_bytes()
        history_path = history_dir / ("a" * 32 + ".json")
        history_path.write_bytes(original_bytes)
        history_path.chmod(0o600)
        original_inode = history_path.stat().st_ino

        # Acquire new lease
        new_lease = stage_acceptance.acquire(
            self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # Verify history file unchanged (same inode = not replaced)
        self.assertEqual(history_path.stat().st_ino, original_inode)
        self.assertEqual(history_path.read_bytes(), original_bytes)

    def test_same_id_history_content_mismatch_fails_closed(self):
        """Same-ID history content mismatch fails closed, current lease unchanged."""
        expired_record = dict(self.base_record,
                              issued_at=(self.now - timedelta(hours=2)).isoformat(),
                              expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired_record)

        # Pre-create history directory with DIFFERENT content for same lease_id
        history_dir = self.directory / "acceptance-lease-history"
        history_dir.mkdir(mode=0o700)
        history_path = history_dir / ("a" * 32 + ".json")
        history_path.write_bytes(b'{"different": "content"}')
        history_path.chmod(0o600)

        original_lease_bytes = (self.directory / "acceptance-lease.json").read_bytes()

        # Malformed history must fail before attempting to archive.
        with self.assertRaisesRegex(Refusal, "History record lease_id mismatch"):
            stage_acceptance.acquire(
                self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)
        self.assertEqual((self.directory / "acceptance-lease.json").read_bytes(), original_lease_bytes)

        # A structurally valid but different record with the same ID is also refused.
        save(history_path, dict(expired_record, expected_prod_predecessor="sha256:" + "9" * 64))
        with self.assertRaisesRegex(Refusal, "Pre-existing history record content mismatch"):
            stage_acceptance.acquire(
                self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # Current lease must remain byte-identical
        self.assertEqual((self.directory / "acceptance-lease.json").read_bytes(), original_lease_bytes)

    def test_orphan_evidence_directory_fails_closed(self):
        """Orphan evidence directory fails closed, current lease unchanged."""
        expired_record = dict(self.base_record,
                              issued_at=(self.now - timedelta(hours=2)).isoformat(),
                              expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired_record)

        # Create orphan evidence directory (lease_id not in current or history)
        evidence_root = self.directory / "acceptance-evidence"
        evidence_root.mkdir(mode=0o700)
        orphan_dir = evidence_root / ("f" * 32)
        orphan_dir.mkdir(mode=0o700)

        original_lease_bytes = (self.directory / "acceptance-lease.json").read_bytes()

        # Acquisition should fail
        with self.assertRaisesRegex(Refusal, "Orphaned acceptance evidence directory"):
            stage_acceptance.acquire(
                self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # Current lease must remain byte-identical
        self.assertEqual((self.directory / "acceptance-lease.json").read_bytes(), original_lease_bytes)

    def test_active_lease_acquisition_refusal_no_archive(self):
        """Active lease acquisition refusal leaves current lease byte-identical and does not archive."""
        self._setup_minimal_stage(self.base_record)

        original_lease_bytes = (self.directory / "acceptance-lease.json").read_bytes()

        # Acquisition should fail (active lease)
        with self.assertRaisesRegex(Refusal, "STAGE acceptance lease is active"):
            stage_acceptance.acquire(
                self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # Current lease must remain byte-identical
        self.assertEqual((self.directory / "acceptance-lease.json").read_bytes(), original_lease_bytes)

        # No history directory should be created
        history_dir = self.directory / "acceptance-lease-history"
        self.assertFalse(history_dir.exists())

    def test_history_directory_and_file_modes(self):
        """History directory 0700, history file 0600, owned by effective user."""
        expired_record = dict(self.base_record,
                              issued_at=(self.now - timedelta(hours=2)).isoformat(),
                              expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired_record)

        new_lease = stage_acceptance.acquire(
            self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        history_dir = self.directory / "acceptance-lease-history"
        history_path = history_dir / ("a" * 32 + ".json")

        # Directory mode 0700
        self.assertEqual(history_dir.stat().st_mode & 0o777, 0o700)
        # File mode 0600
        self.assertEqual(history_path.stat().st_mode & 0o777, 0o600)
        # Owned by effective user
        self.assertEqual(history_dir.stat().st_uid, os.geteuid())
        self.assertEqual(history_path.stat().st_uid, os.geteuid())

    def test_atomic_install_failure_leaves_lease_unchanged_no_partial_files(self):
        """Atomic install failure (os.link OSError) leaves current lease byte-identical, no history file, no temp file."""
        expired_record = dict(self.base_record,
                              issued_at=(self.now - timedelta(hours=2)).isoformat(),
                              expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired_record)

        original_lease_bytes = (self.directory / "acceptance-lease.json").read_bytes()

        # Simulate os.link failure during atomic write
        with unittest.mock.patch.object(stage_acceptance.os, "link", side_effect=OSError("simulated atomic install failure")):
            with self.assertRaises(OSError):
                stage_acceptance.acquire(
                    self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # Current lease must remain byte-identical
        self.assertEqual((self.directory / "acceptance-lease.json").read_bytes(), original_lease_bytes)

        # Expected history file must not exist
        history_path = self.directory / "acceptance-lease-history" / ("a" * 32 + ".json")
        self.assertFalse(history_path.exists())

        # No temp files should remain
        history_dir = self.directory / "acceptance-lease-history"
        if history_dir.exists():
            temp_files = list(history_dir.glob(".history-*.tmp"))
            self.assertEqual(len(temp_files), 0)

    def test_invalid_history_entry_non_json_suffix_fails_closed(self):
        """History entry with non-.json suffix (e.g. .txt) fails closed, no lease created."""
        # No current lease
        self._setup_minimal_stage()

        # Create history directory with mode 0700
        history_dir = self.directory / "acceptance-lease-history"
        history_dir.mkdir(mode=0o700)

        # Create invalid history file: <32hex>.txt with valid JSON and matching lease_id
        invalid_lease_id = "b" * 32
        invalid_history = {
            "schema": 1, "phase": "active", "lease_id": invalid_lease_id,
            "issued_at": (self.now - timedelta(minutes=1)).isoformat(),
            "expires_at": (self.now + timedelta(hours=1)).isoformat(),
            "candidate": {"index_digest": "sha256:" + "b" * 64, "source_sha": "c" * 40},
            "platform": "amd64",
            "deployment": {"deployment_id": "d" * 32},
            "expected_prod_predecessor": "sha256:" + "e" * 64,
            "policy": {"schema": 1, "issuer": "test", "suite_sha": "f" * 40},
            "policy_digest": "sha256:" + "8" * 64,
            "reviewer_signers_digest": "sha256:" + "9" * 64,
            "custody_generation": {},
        }
        history_path = history_dir / (invalid_lease_id + ".txt")
        history_path.write_text(json.dumps(invalid_history))
        history_path.chmod(0o600)

        # Acquisition should fail with Refusal for invalid history entry
        with self.assertRaisesRegex(Refusal, "Invalid history entry"):
            stage_acceptance.acquire(
                self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # No acceptance-lease.json should be created
        lease_path = self.directory / "acceptance-lease.json"
        self.assertFalse(lease_path.exists())

    def test_stale_history_temp_cleanup_on_acquire(self):
        """Crash-residue .history-*.tmp file is cleaned up during acquire(); archival succeeds."""
        expired_record = dict(self.base_record,
                              issued_at=(self.now - timedelta(hours=2)).isoformat(),
                              expires_at=(self.now - timedelta(hours=1)).isoformat())
        self._setup_minimal_stage(expired_record)

        # Capture original lease bytes
        original_lease_bytes = (self.directory / "acceptance-lease.json").read_bytes()

        # Pre-create history directory with mode 0700
        history_dir = self.directory / "acceptance-lease-history"
        history_dir.mkdir(mode=0o700)

        # Create stale temp file representing crash residue (regular file, 0600, owned by euid)
        stale_temp = history_dir / ".history-crash.tmp"
        stale_temp.write_bytes(b"stale crash residue")
        stale_temp.chmod(0o600)

        # Acquire new lease (should clean up stale temp and archive expired lease)
        new_lease = stage_acceptance.acquire(
            self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # Verify stale temp file is gone
        self.assertFalse(stale_temp.exists())

        # Verify history file exists at ID-addressed path with exact original bytes
        history_path = history_dir / ("a" * 32 + ".json")
        self.assertTrue(history_path.exists())
        self.assertFalse(history_path.is_symlink())
        archived_bytes = history_path.read_bytes()
        self.assertEqual(archived_bytes, original_lease_bytes)

        # Verify history directory mode 0700 and file mode 0600
        self.assertEqual(history_dir.stat().st_mode & 0o777, 0o700)
        self.assertEqual(history_path.stat().st_mode & 0o777, 0o600)

        # Verify new lease is active and different
        self.assertNotEqual(new_lease["lease_id"], "a" * 32)
        self.assertEqual(new_lease["phase"], "active")

    def test_stale_history_temp_symlink_fails_closed(self):
        """Stale .history-*.tmp symlink fails closed, no lease created."""
        # No current lease
        self._setup_minimal_stage()

        # Create history directory with mode 0700
        history_dir = self.directory / "acceptance-lease-history"
        history_dir.mkdir(mode=0o700)

        # Create a symlink as stale temp (pointing to /dev/null to avoid permission issues)
        stale_temp = history_dir / ".history-symlink.tmp"
        stale_temp.symlink_to("/dev/null")

        # Acquisition should fail with Refusal for symlink
        with self.assertRaisesRegex(Refusal, "Stale history temp is a symlink"):
            stage_acceptance.acquire(
                self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # No acceptance-lease.json should be created
        lease_path = self.directory / "acceptance-lease.json"
        self.assertFalse(lease_path.exists())

    def test_stale_history_temp_wrong_mode_fails_closed(self):
        """Stale .history-*.tmp with wrong mode (e.g. 0644) fails closed, no lease created."""
        # No current lease
        self._setup_minimal_stage()

        # Create history directory with mode 0700
        history_dir = self.directory / "acceptance-lease-history"
        history_dir.mkdir(mode=0o700)

        # Create stale temp file with wrong mode (0644 instead of 0600)
        stale_temp = history_dir / ".history-wrongmode.tmp"
        stale_temp.write_bytes(b"wrong mode")
        stale_temp.chmod(0o644)

        # Acquisition should fail with Refusal for wrong mode
        with self.assertRaisesRegex(Refusal, "Stale history temp mode must be 0600"):
            stage_acceptance.acquire(
                self.target("stage"), "d" * 32, "sha256:" + "e" * 64, 1, now=self.now)

        # No acceptance-lease.json should be created
        lease_path = self.directory / "acceptance-lease.json"
        self.assertFalse(lease_path.exists())

    def test_stale_history_temp_not_owned_fails_closed(self):
        """Mocked ownership mismatch is rejected for root and non-root runners."""
        # No current lease
        self._setup_minimal_stage()

        # Create history directory with mode 0700
        history_dir = self.directory / "acceptance-lease-history"
        history_dir.mkdir(mode=0o700)

        stale_temp = history_dir / ".history-notowned.tmp"
        stale_temp.write_bytes(b"not owned")
        stale_temp.chmod(0o600)
        # Exercise the helper directly so
        # mocking the shared os module does not alter rollout.Target validation.
        effective_uid = os.geteuid()
        with unittest.mock.patch.object(stage_acceptance.os, "geteuid", return_value=effective_uid + 1):
            with self.assertRaisesRegex(Refusal, "Stale history temp owner mismatch"):
                stage_acceptance._cleanup_stale_history_temps(history_dir)
        self.assertTrue(stale_temp.is_file())

        # No acceptance-lease.json should be created
        lease_path = self.directory / "acceptance-lease.json"
        self.assertFalse(lease_path.exists())


if __name__ == "__main__":
    unittest.main()
