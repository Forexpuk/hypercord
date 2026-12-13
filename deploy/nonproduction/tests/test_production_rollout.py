import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import production_rollout as transaction
from rollout import BACKUP_IMAGE, Refusal


class ProductionBackupPreflightTests(unittest.TestCase):
    def test_lab_requires_pinned_backup_image_before_proceeding(self):
        with tempfile.TemporaryDirectory() as directory:
            production = SimpleNamespace(directory=Path(directory), lab=True)
            with patch.object(transaction, "inspect", side_effect=Refusal("backup image missing")):
                with self.assertRaisesRegex(Refusal, "backup image missing"):
                    transaction.preflight_backup(production)

    def test_untrusted_backup_path_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            production = SimpleNamespace(directory=Path(directory), lab=True)
            (production.directory / "backups").write_text("not a directory")
            with self.assertRaisesRegex(Refusal, "Untrusted production backup directory"):
                transaction.preflight_backup(production)

    def test_insufficient_backup_space_is_rejected_before_image_inspection(self):
        with tempfile.TemporaryDirectory() as directory:
            production = SimpleNamespace(directory=Path(directory), lab=True)
            space = SimpleNamespace(f_bavail=0, f_frsize=4096)
            with patch.object(transaction.os, "statvfs", return_value=space), \
                    patch.object(transaction, "inspect") as inspect:
                with self.assertRaisesRegex(Refusal, "Insufficient approved production backup free space"):
                    transaction.preflight_backup(production)
            inspect.assert_not_called()

    def test_production_pulls_pinned_utility_and_uses_approved_free_space_policy(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            operations = root / "operations"
            operations.mkdir(mode=0o700)
            contour = {
                "enabled": False,
                "start_utc": "00:00",
                "end_utc": "01:00",
                "min_remaining_seconds": 60,
                "min_interval_seconds": 3600,
                "min_free_mib": 256,
            }
            policy = {"schema": 1, "contours": {
                "development": dict(contour),
                "staging": dict(contour),
                "production": dict(contour),
            }}
            policy_path = operations / "backup-policy.json"
            policy_path.write_text(json.dumps(policy))
            policy_path.chmod(0o600)
            production = SimpleNamespace(directory=root, lab=False)
            events = []

            def fake_docker(*args, **kwargs):
                events.append(("docker", args, kwargs))
                return "pulled"

            def fake_inspect(kind, reference):
                events.append(("inspect", kind, reference))
                return {"Id": "sha256:backup-image"}

            with patch("operations_readiness.operations_directory", return_value=operations), \
                    patch.object(transaction, "docker", side_effect=fake_docker), \
                    patch.object(transaction, "inspect", side_effect=fake_inspect):
                with patch.object(transaction.os, "statvfs", return_value=SimpleNamespace(
                        f_bavail=255 * 256, f_frsize=4096)):
                    with self.assertRaisesRegex(Refusal, "Insufficient approved production backup free space"):
                        transaction.preflight_backup(production)
                self.assertEqual(events, [])
                with patch.object(transaction.os, "statvfs", return_value=SimpleNamespace(
                        f_bavail=256 * 256, f_frsize=4096)):
                    transaction.preflight_backup(production)

            self.assertEqual(events[0], ("docker", ("pull", BACKUP_IMAGE), {"timeout": 300}))
            self.assertEqual(events[1], ("inspect", "image", BACKUP_IMAGE))


class PromotionBudgetTests(unittest.TestCase):
    def test_deadlines_order_and_subprocess_cap(self):
        import rollout
        from promote_candidate import PROMOTION_SSH_TIMEOUT
        self.assertGreater(PROMOTION_SSH_TIMEOUT, rollout.PROMOTION_WORK_SECONDS + rollout.PROMOTION_RECOVERY_SECONDS)
        import re
        workflow = (Path(__file__).resolve().parents[3] / ".github/workflows/production-promotion.yml").read_text()
        job = workflow.split("  promote-production:", 1)[1]
        job_seconds = int(re.search(r"timeout-minutes: (\d+)", job).group(1)) * 60
        self.assertGreaterEqual(PROMOTION_SSH_TIMEOUT - rollout.PROMOTION_WORK_SECONDS - rollout.PROMOTION_RECOVERY_SECONDS, 300)
        self.assertGreaterEqual(job_seconds - PROMOTION_SSH_TIMEOUT, 900)
        with patch.object(rollout.time, "monotonic", return_value=100), \
                rollout.command_deadline(105), \
                patch.object(rollout.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout=b"ok")) as run:
            self.assertEqual(rollout.docker("ps", timeout=120), "ok")
            self.assertEqual(run.call_args.kwargs["timeout"], 5)
        with patch.object(rollout.time, "monotonic", return_value=105), \
                rollout.command_deadline(105), patch.object(rollout.subprocess, "run") as run:
            with self.assertRaisesRegex(Refusal, "budget exhausted"):
                rollout.docker("ps")
            run.assert_not_called()
        self.assertEqual(rollout.bounded_timeout(120), 120)

    def test_public_failure_after_start_keeps_candidate_fenced(self):
        self.exercise_candidate_launch_boundary(submitted=True, public_failure=True)

    def test_budget_refusal_before_candidate_spawn_recovers_predecessor(self):
        self.exercise_candidate_launch_boundary(submitted=False)

    def test_submitted_candidate_timeout_preserves_recovery_fence(self):
        self.exercise_candidate_launch_boundary(submitted=True)

    def exercise_candidate_launch_boundary(self, *, submitted, public_failure=False):
        import rollout
        import subprocess
        from contextlib import nullcontext
        from unittest.mock import Mock
        clock = [100.0]
        predecessor = "sha256:" + "a" * 64
        candidate = "sha256:" + "b" * 64
        candidate_image = "sha256:" + "d" * 64
        previous = {"container_id": "c" * 64, "image_id": predecessor,
                    "policy_generation": {}, "runtime_shape": {}}
        subject = {"production": previous, "candidate_digest": candidate, "candidate_image": candidate_image}
        with tempfile.TemporaryDirectory() as directory:
            prod = Mock()
            prod.lab = True
            prod.control = prod.directory = prod.deploy_dir = Path(directory)
            prod.project = "fixture"
            prod.state_path = prod.control / "promotion.json"
            prod.image_env = prod.control / "image.env"
            prod.reference.side_effect = lambda value: value
            prod.image_digest.side_effect = lambda: prod.image_env.read_text().strip().split("=", 1)[1]
            transaction.write_image_env(prod.image_env, predecessor)
            prod.container.return_value = {"Id": previous["container_id"], "Image": predecessor,
                                           "State": {"Running": False}}
            prod.policy_generation.return_value = previous["policy_generation"]
            prod.observe.return_value = previous
            if public_failure:
                prod.verify_public_health.side_effect = Refusal("Public production health check failed")
            # Exercise the actual Production.compose and Docker wrapper. Only
            # the OS process execution and Docker observations are simulated.
            prod.compose.side_effect = lambda *a, **kw: transaction.Production.compose(prod, *a, **kw)
            launched = []
            def run(args, **kwargs):
                launched.append(args)
                if "up" in args and not public_failure:
                    raise subprocess.TimeoutExpired(args, kwargs["timeout"])
                return SimpleNamespace(returncode=0, stdout=b"ok")
            def final_approval(*args):
                if not submitted:
                    clock[0] += rollout.PROMOTION_WORK_SECONDS
            with patch.object(rollout.time, "monotonic", side_effect=lambda: clock[0]), \
                    patch.object(rollout.subprocess, "run", side_effect=run), \
                    patch.object(transaction, "target_lock", side_effect=lambda _: nullcontext()), \
                    patch.object(transaction, "full_subject", return_value=subject), \
                    patch.object(transaction, "signed_approval", return_value="approved"), \
                    patch.object(transaction, "require_current_approval", side_effect=final_approval), \
                    patch.object(transaction, "preflight_backup"), \
                    patch.object(transaction, "backup", return_value={"fixture": True}), \
                    patch.object(transaction, "require_forward_version"), \
                    patch.object(transaction, "inspect", return_value={"Id": candidate_image}):
                if public_failure:
                    with self.assertRaisesRegex(Refusal, "Public production health"):
                        transaction.promote(Mock(), prod, "fixture", predecessor)
                elif submitted:
                    with self.assertRaises(subprocess.TimeoutExpired):
                        transaction.promote(Mock(), prod, "fixture", predecessor)
                else:
                    with self.assertRaisesRegex(Refusal, "budget exhausted"):
                        transaction.promote(Mock(), prod, "fixture", predecessor)
            if public_failure:
                prod.verify_public_health.assert_called_once_with(candidate_image)
            else:
                prod.verify_public_health.assert_not_called()
            self.assertEqual(sum("up" in cmd for cmd in launched), int(submitted))
            self.assertEqual(sum("stop" in cmd for cmd in launched), 2 if submitted else 1)
            self.assertEqual(sum(cmd[-2:] == ["start", previous["container_id"]] for cmd in launched),
                             0 if submitted else 1)
            self.assertEqual(prod.image_digest(), candidate if submitted else predecessor)
            self.assertEqual(rollout.private_record(prod.state_path)["phase"],
                             "recovery-required" if submitted else "aborted")

    def test_unconfirmed_stop_never_reports_recovered_or_restarts(self):
        import rollout
        import subprocess
        from contextlib import nullcontext
        from unittest.mock import Mock
        predecessor = "sha256:" + "a" * 64
        previous = {"container_id": "c" * 64, "image_id": predecessor,
                    "policy_generation": {}, "runtime_shape": {}}
        subject = {"production": previous, "candidate_digest": "sha256:" + "b" * 64,
                   "candidate_image": "sha256:" + "d" * 64}
        for running in (True, False):
            for outcome in ("timeout", "nonzero", "prelaunch"):
                with self.subTest(running=running, outcome=outcome), tempfile.TemporaryDirectory() as directory:
                    prod = Mock()
                    prod.lab = True
                    prod.control = prod.directory = prod.deploy_dir = Path(directory)
                    prod.project = "fixture"
                    prod.state_path = prod.control / "promotion.json"
                    prod.image_digest.return_value = predecessor
                    prod.container.return_value = {"Id": previous["container_id"], "Image": predecessor,
                                                   "State": {"Running": running}}
                    prod.policy_generation.return_value = previous["policy_generation"]
                    prod.observe.return_value = previous
                    prod.compose.side_effect = lambda *a, **kw: transaction.Production.compose(prod, *a, **kw)
                    launched = []
                    def run(args, **kwargs):
                        launched.append(args)
                        if "stop" in args:
                            if outcome == "timeout":
                                raise subprocess.TimeoutExpired(args, kwargs["timeout"])
                            return SimpleNamespace(returncode=1, stdout=b"")
                        return SimpleNamespace(returncode=0, stdout=b"ok")
                    clock = [100.0]
                    def preflight(*args):
                        if outcome == "prelaunch":
                            # Simulate refusal in the actual wrapper, not a
                            # submitted stop. Advance only at its budget check.
                            original = prod.compose.side_effect
                            def compose(*a, **kw):
                                if a[0] == "stop":
                                    clock[0] += rollout.PROMOTION_WORK_SECONDS
                                return original(*a, **kw)
                            prod.compose.side_effect = compose
                    with patch.object(rollout.time, "monotonic", side_effect=lambda: clock[0]), \
                            patch.object(rollout.subprocess, "run", side_effect=run), \
                            patch.object(transaction, "target_lock", side_effect=lambda _: nullcontext()), \
                            patch.object(transaction, "full_subject", return_value=subject), \
                            patch.object(transaction, "signed_approval", return_value="approved"), \
                            patch.object(transaction, "preflight_backup", side_effect=preflight), \
                            patch.object(transaction, "backup") as backup, \
                            patch.object(transaction, "require_forward_version"), \
                            patch.object(transaction, "inspect", return_value={"Id": subject["candidate_image"]}):
                        with self.assertRaises((Refusal, subprocess.TimeoutExpired)):
                            transaction.promote(Mock(), prod, "fixture", predecessor)
                        backup.assert_not_called()
                    state = rollout.private_record(prod.state_path)
                    if outcome == "prelaunch":
                        self.assertEqual(state["phase"], "aborted")
                        self.assertFalse(any("stop" in cmd for cmd in launched))
                    else:
                        self.assertEqual(state["phase"], "recovery-required")
                        self.assertEqual(state["recovery_reason"], "predecessor-stop-unconfirmed")
                        self.assertFalse(any("start" in cmd or "up" in cmd for cmd in launched))
                        prod.observe.assert_not_called()
                    self.assertIsNone(state["backup"])
                    self.assertEqual(prod.image_digest(), predecessor)

    def test_recovery_has_separate_budget_after_work_expires(self):
        self.exercise_recovery_budget(expire_recovery=False)

    def test_exhausted_recovery_budget_persists_fence(self):
        self.exercise_recovery_budget(expire_recovery=True)

    def exercise_recovery_budget(self, *, expire_recovery):
        import rollout
        from contextlib import nullcontext
        from unittest.mock import Mock
        clock = [100.0]
        previous = {"container_id": "a" * 64, "image_id": "sha256:" + "b" * 64,
                    "policy_generation": {}, "runtime_shape": {}}
        predecessor = "sha256:" + "c" * 64
        subject = {"production": previous, "candidate_digest": "sha256:" + "d" * 64,
                   "candidate_image": "sha256:" + "e" * 64}
        with tempfile.TemporaryDirectory() as directory:
            prod = Mock()
            prod.lab = True
            prod.state_path = Path(directory) / "promotion.json"
            prod.control = Path(directory)
            prod.deploy_dir = Path(directory)
            prod.image_digest.return_value = predecessor
            prod.container.return_value = {"Id": previous["container_id"], "Image": previous["image_id"], "State": {"Running": False}}
            prod.policy_generation.return_value = previous["policy_generation"]
            def observe(*args, **kwargs):
                if kwargs["healthy"] and expire_recovery:
                    clock[0] += rollout.PROMOTION_RECOVERY_SECONDS
                    rollout.check_deadline()
                return previous
            prod.observe.side_effect = observe
            def stop(*args, **kwargs):
                if args[0] == "stop":
                    # Acknowledged stop consumes the work budget; a later
                    # admission check, not an uncertain stop, refuses work.
                    clock[0] += rollout.PROMOTION_WORK_SECONDS
            prod.compose.side_effect = stop
            def subject_with_budget(*args, **kwargs):
                rollout.check_deadline()
                return subject
            def docker(*args, **kwargs):
                self.assertEqual(args, ("start", previous["container_id"]))
                self.assertEqual(rollout.bounded_timeout(10000), rollout.PROMOTION_RECOVERY_SECONDS)
            with patch.object(rollout.time, "monotonic", side_effect=lambda: clock[0]), \
                    patch.object(transaction, "target_lock", side_effect=lambda _: nullcontext()), \
                    patch.object(transaction, "full_subject", side_effect=subject_with_budget), \
                    patch.object(transaction, "signed_approval", return_value="approved"), \
                    patch.object(transaction, "preflight_backup"), \
                    patch.object(transaction, "require_forward_version"), \
                    patch.object(transaction, "inspect", return_value={"Id": subject["candidate_image"]}), \
                    patch.object(transaction, "docker", side_effect=docker) as start, \
                    patch.object(transaction.time, "sleep") as sleep:
                with self.assertRaisesRegex(Refusal, "budget exhausted"):
                    transaction.promote(Mock(), prod, "fixture", predecessor)
                start.assert_called_once()
                sleep.assert_not_called()
            self.assertEqual(rollout.private_record(prod.state_path)["phase"],
                             "recovery-required" if expire_recovery else "aborted")
            self.assertEqual(rollout.bounded_timeout(120), 120)


class PromotionVersionTests(unittest.TestCase):
    @staticmethod
    def image(identity, version):
        return {"Id": identity, "Config": {"Labels": {"org.opencontainers.image.version": version}}}

    def test_version_gate_precedes_stop_and_pending_record(self):
        from contextlib import nullcontext
        from unittest.mock import Mock
        predecessor = "sha256:" + "a" * 64
        candidate = "sha256:" + "b" * 64
        subject = {"production": {"image_id": predecessor}, "candidate_digest": candidate,
                   "candidate_image": candidate}
        with tempfile.TemporaryDirectory() as directory:
            prod = Mock()
            prod.lab = True
            prod.control = prod.deploy_dir = Path(directory)
            prod.state_path = prod.control / "promotion.json"
            prod.reference.return_value = candidate
            images = {candidate: self.image(candidate, "2.3.0"),
                      predecessor: self.image(predecessor, "2.4.0")}
            with patch.object(transaction, "target_lock", side_effect=lambda _: nullcontext()), \
                    patch.object(transaction, "full_subject", return_value=subject), \
                    patch.object(transaction, "signed_approval", return_value="approved"), \
                    patch.object(transaction, "stage_lease", return_value={"candidate": {"release_tag": "v2.3.0"}}), \
                    patch.object(transaction, "inspect", side_effect=lambda kind, ref: images[ref]), \
                    patch.object(transaction, "preflight_backup") as backup, \
                    patch.object(transaction, "docker") as docker:
                with self.assertRaisesRegex(Refusal, "downgrade"):
                    transaction.promote(Mock(), prod, "fixture", predecessor)
                backup.assert_not_called()
                docker.assert_not_called()
            prod.compose.assert_not_called()
            self.assertFalse(prod.state_path.exists())

    def test_version_comparison_and_exact_tag(self):
        previous_id = "sha256:" + "a" * 64
        candidate_id = "sha256:" + "b" * 64
        for old, new, tag, allowed in (("2.9.9", "2.10.0", "v2.10.0", True),
                ("2.4.0", "2.4.0", "v2.4.0", True),
                ("2.4.0", "2.3.9", "v2.3.9", False),
                ("2.4.0", "2.5.0", "v2.6.0", False),
                (None, "2.5.0", "v2.5.0", False),
                ("dev", "2.5.0", "v2.5.0", False),
                ("2.4.0", "2.5.0-rc1", "v2.5.0", False),
                ("2.4.0", "02.5.0", "v02.5.0", False),
                ("2.4.0", "2.5.0", None, False)):
            with self.subTest(old=old, new=new, tag=tag), \
                    patch.object(transaction, "stage_lease", return_value={"candidate": {"release_tag": tag}}), \
                    patch.object(transaction, "inspect", return_value=self.image(previous_id, old)):
                args = (object(), {"image_id": previous_id}, self.image(candidate_id, new))
                if allowed:
                    transaction.require_forward_version(*args)
                else:
                    with self.assertRaises(Refusal):
                        transaction.require_forward_version(*args)


class PromotionRetainedManifestTests(unittest.TestCase):
    def test_manifest_mismatch_precedes_any_mutation(self):
        from contextlib import nullcontext
        from unittest.mock import Mock
        candidate = {"fixture": True}
        predecessor = "sha256:" + "a" * 64
        subject = {"production": {}, "client_artifacts_digest": "sha256:" + "b" * 64}
        request = {"candidate": candidate, "lease_id": "fixture", "expected_previous": predecessor,
                   "approval_sha256": "approved", "retained_manifest": "sha256:" + "c" * 64}
        with tempfile.TemporaryDirectory() as directory:
            prod = Mock()
            prod.control = prod.deploy_dir = Path(directory)
            prod.state_path = prod.deploy_dir / "promotion.json"
            with patch.object(transaction, "target_lock", side_effect=lambda _: nullcontext()), \
                    patch.object(transaction, "full_subject", return_value=subject), \
                    patch.object(transaction, "signed_approval", return_value="approved"), \
                    patch.object(transaction, "stage_lease", return_value={"candidate": candidate}), \
                    patch.object(transaction, "docker") as docker:
                with self.assertRaisesRegex(Refusal, "Retained client manifest differs"):
                    transaction.promote(Mock(), prod, "fixture", predecessor, expected_request=request)
                docker.assert_not_called()
            prod.compose.assert_not_called()
            self.assertFalse(prod.state_path.exists())


class PromotionApprovalTimingTests(unittest.TestCase):
    def test_expiry_during_signature_verification_is_refused(self):
        from datetime import datetime, timedelta, timezone
        from stage_acceptance_lab import create_key
        import subprocess
        from rollout import save

        now = datetime.now(timezone.utc)
        expiry = now + timedelta(minutes=1)
        clock = [now]
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return clock[0]

        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            stage = SimpleNamespace(directory=root / "stage")
            prod = SimpleNamespace(control=root / "prod")
            stage.directory.mkdir(mode=0o700)
            prod.control.mkdir(mode=0o700)
            stage_key, prod_key = root / "stage-key", root / "prod-key"
            create_key(stage_key)
            create_key(prod_key)
            lease_id = "a" * 32
            evidence = stage.directory / "acceptance-evidence" / lease_id
            evidence.mkdir(parents=True, mode=0o700)
            review = evidence / "review.json"
            save(review, {"fixture": True})
            subprocess.run(["ssh-keygen", "-Y", "sign", "-f", str(stage_key), "-n",
                            "hypercord-stage-acceptance", str(review)], check=True, capture_output=True)
            for path, key, principal in ((stage.directory, stage_key, "stage-reviewer"),
                                         (prod.control, prod_key, "prod-reviewer")):
                signers = path / "reviewer-allowed-signers"
                signers.write_text(principal + " " + key.with_suffix(".pub").read_text())
                signers.chmod(0o600)
            subject = {"stage": {"reviewer": "stage-reviewer", "lease_id": lease_id,
                                 "expires_at": (now + timedelta(hours=1)).isoformat()},
                       "stage_issuer": "issuer"}
            path = prod.control / "approval.json"
            save(path, {"schema": 1, "subject": subject, "reviewer": "prod-reviewer",
                        "issued_at": (now - timedelta(seconds=1)).isoformat(), "expires_at": expiry.isoformat()})
            subprocess.run(["ssh-keygen", "-Y", "sign", "-f", str(prod_key), "-n",
                            transaction.NAMESPACE, str(path)], check=True, capture_output=True)
            path.with_suffix(".json.sig").chmod(0o600)
            with patch.object(transaction, "datetime", Clock):
                self.assertEqual(transaction.signed_approval(stage, prod, subject), transaction.sha256_file(path))
                real_separation = transaction.require_separate_signing_key
                def verify_then_expire(*args):
                    real_separation(*args)
                    clock[0] = expiry
                with patch.object(transaction, "require_separate_signing_key", side_effect=verify_then_expire):
                    with self.assertRaisesRegex(Refusal, "expired"):
                        transaction.signed_approval(stage, prod, subject)

    def test_final_approval_check_binds_authenticated_bytes(self):
        from datetime import datetime, timedelta, timezone
        from rollout import save
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as directory:
            prod = SimpleNamespace(control=Path(directory))
            path = prod.control / "approval.json"
            subject = {"stage": {"expires_at": (now + timedelta(hours=1)).isoformat()}}
            approval = {"issued_at": (now - timedelta(seconds=1)).isoformat(),
                        "expires_at": (now + timedelta(minutes=1)).isoformat()}
            save(path, approval)
            digest = transaction.sha256_file(path)
            transaction.require_current_approval(prod, subject, digest)
            save(path, dict(approval, expires_at=(now + timedelta(minutes=2)).isoformat()))
            with self.assertRaisesRegex(Refusal, "approval changed"):
                transaction.require_current_approval(prod, subject, digest)
            path.unlink()
            with self.assertRaises(FileNotFoundError):
                transaction.require_current_approval(prod, subject, digest)

    def test_expiry_after_image_env_write_recovers_without_launch(self):
        from datetime import datetime, timedelta, timezone
        from contextlib import nullcontext
        from unittest.mock import Mock
        from rollout import save, private_record

        now = datetime.now(timezone.utc)
        expiry = now + timedelta(minutes=1)
        clock = [now]
        class Clock(datetime):
            @classmethod
            def now(cls, tz=None):
                return clock[0]
        predecessor = "sha256:" + "a" * 64
        candidate = "sha256:" + "b" * 64
        previous = {"container_id": "c" * 64, "image_id": predecessor,
                    "policy_generation": {}, "runtime_shape": {}}
        subject = {"production": previous, "candidate_digest": candidate,
                   "candidate_image": candidate, "stage": {"expires_at": (now + timedelta(hours=1)).isoformat()}}
        with tempfile.TemporaryDirectory() as directory:
            prod = Mock()
            prod.lab = True
            prod.control = prod.deploy_dir = Path(directory)
            prod.state_path = prod.control / "promotion.json"
            prod.image_env = prod.control / "image.env"
            prod.reference.side_effect = lambda value: value
            prod.image_digest.side_effect = lambda: prod.image_env.read_text().strip().split("=", 1)[1]
            transaction.write_image_env(prod.image_env, predecessor)
            prod.container.return_value = {"Id": previous["container_id"], "Image": predecessor,
                                           "State": {"Running": False}}
            prod.policy_generation.return_value = previous["policy_generation"]
            prod.observe.return_value = previous
            approval = prod.control / "approval.json"
            save(approval, {"issued_at": (now - timedelta(seconds=1)).isoformat(), "expires_at": expiry.isoformat()})
            digest = transaction.sha256_file(approval)
            real_write = transaction.write_image_env
            def write_then_expire(path, reference):
                real_write(path, reference)
                if reference == candidate:
                    clock[0] = expiry
            with patch.object(transaction, "datetime", Clock), \
                    patch.object(transaction, "target_lock", side_effect=lambda _: nullcontext()), \
                    patch.object(transaction, "full_subject", return_value=subject), \
                    patch.object(transaction, "signed_approval", return_value=digest), \
                    patch.object(transaction, "accepted_subject", return_value={k: v for k, v in subject.items() if k != "production"}), \
                    patch.object(transaction, "preflight_backup"), \
                    patch.object(transaction, "backup", return_value={"fixture": True}), \
                    patch.object(transaction, "require_forward_version"), \
                    patch.object(transaction, "inspect", return_value={"Id": candidate}), \
                    patch.object(transaction, "write_image_env", side_effect=write_then_expire), \
                    patch.object(transaction, "docker") as docker:
                with self.assertRaisesRegex(Refusal, "expired"):
                    transaction.promote(Mock(), prod, "fixture", predecessor)
                docker.assert_called_once_with("start", previous["container_id"])
            self.assertFalse(any(call.args[0] == "up" for call in prod.compose.call_args_list))
            self.assertEqual(prod.image_digest(), predecessor)
            self.assertEqual(private_record(prod.state_path)["phase"], "aborted")


if __name__ == "__main__":
    unittest.main()
