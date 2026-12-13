from datetime import datetime, timezone
from pathlib import Path
import tempfile
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from periodic_backup import admit, validate_policy, ENVIRONMENTS
from rollout import Refusal, private_record, retain_deployment_record


def policy():
    return {"enabled": True, "start_utc": "23:00", "end_utc": "01:00",
            "min_remaining_seconds": 600, "min_interval_seconds": 3600, "min_free_mib": 1024}


def utc(hour, minute, second=0):
    return datetime(2026, 12, 11, hour, minute, second, tzinfo=timezone.utc)


class PeriodicPolicyTests(unittest.TestCase):
    def test_exact_window_including_midnight(self):
        for now in (utc(23, 0), utc(0, 0), utc(0, 50)):
            admit(policy(), {}, now=now)
        for now in (utc(22, 59, 59), utc(0, 50, 1), utc(1, 0), utc(12, 0)):
            with self.subTest(now=now), self.assertRaises(Refusal):
                admit(policy(), {}, now=now)

    def test_nonwrapping_window(self):
        item = dict(policy(), start_utc="08:00", end_utc="09:00")
        admit(item, {}, now=utc(8, 0))
        admit(item, {}, now=utc(8, 50))
        with self.assertRaises(Refusal):
            admit(item, {}, now=utc(8, 51))

    def test_disabled_and_capture_interval(self):
        with self.assertRaises(Refusal):
            admit(dict(policy(), enabled=False), {}, now=utc(0, 0))
        previous = {"periodic_backup": {"captured_at": utc(0, 0).isoformat()}}
        with self.assertRaises(Refusal):
            admit(policy(), previous, now=utc(0, 50))
        admit(dict(policy(), min_interval_seconds=3000), previous, now=utc(0, 50))
        previous["periodic_backup"]["captured_at"] = utc(1, 0).isoformat()
        with self.assertRaises(Refusal):
            admit(policy(), previous, now=utc(0, 0))

    def test_last_capture_survives_deployment_record_replacement(self):
        import periodic_backup as maintenance
        from unittest.mock import Mock, patch
        from rollout import save
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            target = Mock()
            target.directory = root
            target.environment = "dev"
            target.project = "hypercord-dev"
            target.state_path = root / "deployment.json"
            # This is the state a successful rollout writes today: it has no
            # periodic_backup member, even though a prior snapshot succeeded.
            save(target.state_path, {"phase": "ready", "environment": "dev",
                 "project": target.project, "network_id": "a" * 64,
                 "digest": "sha256:" + "b" * 64, "image_id": "sha256:" + "c" * 64,
                 "source_sha": "d" * 40})
            snapshots = root / "snapshots"
            snapshots.mkdir(mode=0o700)
            snapshot_id = "a" * 32
            save(snapshots / (snapshot_id + ".json"), {
                "schema": 1, "snapshot_id": snapshot_id, "contour": "development",
                "phase": "ready", "backup": {"file": "backups/data-a.tar.gz",
                    "sha256": "b" * 64, "captured_at": utc(0, 0).isoformat()}})
            container = {"Id": "fixture", "Image": "sha256:" + "c" * 64,
                         "State": {"Running": True, "StartedAt": "old"}}
            with patch.object(maintenance, "utcnow", return_value=utc(0, 50)), \
                    patch.object(maintenance, "require_stage_unleased"), \
                    patch.object(maintenance, "observe", return_value=(container, None)) as observe, \
                    patch.object(maintenance, "inspect", return_value={}), \
                    patch.object(maintenance.os, "statvfs", return_value=type("FS", (), {
                        "f_bavail": 10**9, "f_frsize": 4096})()), \
                    patch.object(maintenance, "docker") as docker:
                with self.assertRaisesRegex(Refusal, "Periodic backup interval not reached"):
                    maintenance.take_snapshot("development", target, policy())
            observe.assert_not_called()
            docker.assert_not_called()

    def test_last_capture_uses_newest_archive_even_if_restart_failed(self):
        import periodic_backup as maintenance
        from rollout import save
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            history = root / "snapshots"
            history.mkdir(mode=0o700)
            def evidence(snapshot_id, phase, captured_at):
                return {"schema": 1, "snapshot_id": snapshot_id,
                        "contour": "development", "phase": phase,
                        "backup": {"file": "backups/data-a.tar.gz", "sha256": "b" * 64,
                                   "captured_at": captured_at}}
            save(history / ("a" * 32 + ".json"), evidence("a" * 32, "ready", utc(0, 0).isoformat()))
            save(history / ("b" * 32 + ".json"), evidence("b" * 32, "failed", utc(0, 45).isoformat()))
            legacy = {"periodic_backup": {"captured_at": utc(0, 30).isoformat()}}
            self.assertEqual(maintenance.last_capture(root, legacy, "development"),
                             {"captured_at": utc(0, 45).isoformat()})

    def test_production_interval_reads_control_history_after_promotion_record_replacement(self):
        import periodic_backup as maintenance
        import production_rollout
        from unittest.mock import Mock, patch
        from rollout import save
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            control = root / "control"
            app = root / "app"
            deploy = app / "deploy"
            control.mkdir(mode=0o700)
            app.mkdir(mode=0o700)
            deploy.mkdir(mode=0o700)
            target = Mock()
            target.control = control
            target.directory = app
            target.deploy_dir = deploy
            target.state_path = control / "promotion.json"
            # This is a new promotion record; it intentionally has no legacy
            # periodic_backup member. The snapshot history lives in control,
            # not beside the application volume or runtime files.
            save(target.state_path, {"phase": "ready", "promotion_id": "a" * 32,
                                     "observed": {"image_id": "sha256:" + "b" * 64}})
            snapshots = control / "snapshots"
            snapshots.mkdir(mode=0o700)
            snapshot_id = "c" * 32
            save(snapshots / (snapshot_id + ".json"), {
                "schema": 1, "snapshot_id": snapshot_id, "contour": "production",
                "phase": "ready", "backup": {"file": "backups/data-a.tar.gz",
                    "sha256": "d" * 64, "captured_at": utc(0, 0).isoformat()}})
            with patch.object(maintenance, "utcnow", return_value=utc(0, 50)), \
                    patch.object(production_rollout, "require_no_publication_hold"), \
                    patch.object(maintenance, "observe") as observe, \
                    patch.object(maintenance, "docker") as docker:
                with self.assertRaisesRegex(Refusal, "Periodic backup interval not reached"):
                    maintenance.take_snapshot("production", target, policy())
            observe.assert_not_called()
            docker.assert_not_called()

    def test_legacy_deployment_timestamp_remains_a_fallback(self):
        import periodic_backup as maintenance
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            captured_at = utc(0, 0).isoformat()
            state = {"periodic_backup": {"captured_at": captured_at, "snapshot_id": "a" * 32}}
            result = maintenance.last_capture(root, state, "development")
            self.assertEqual(result, {"captured_at": captured_at})

    def test_invalid_snapshot_history_fails_closed(self):
        import periodic_backup as maintenance
        from rollout import save
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            history = root / "snapshots"
            history.mkdir(mode=0o700)
            path = history / ("a" * 32 + ".json")
            save(path, {"schema": 2, "snapshot_id": "a" * 32,
                        "contour": "development", "phase": "ready",
                        "backup": {"file": "backups/data-a.tar.gz", "sha256": "b" * 64,
                                   "captured_at": utc(0, 0).isoformat()}})
            with self.assertRaisesRegex(Refusal, "Invalid periodic snapshot history record"):
                maintenance.last_capture(root, {}, "development")
            save(path, {"schema": 1, "snapshot_id": "a" * 32,
                        "contour": "staging", "phase": "ready",
                        "backup": {"file": "backups/data-a.tar.gz", "sha256": "b" * 64,
                                   "captured_at": utc(0, 0).isoformat()}})
            with self.assertRaisesRegex(Refusal, "Invalid periodic snapshot history record"):
                maintenance.last_capture(root, {}, "development")
            save(path, {"schema": 1, "snapshot_id": "a" * 32,
                        "contour": "development", "phase": "ready",
                        "backup": {"file": "backups/data-a.tar.gz", "sha256": "b" * 64,
                                   "captured_at": "not-a-timestamp"}})
            with self.assertRaises(Refusal):
                maintenance.last_capture(root, {}, "development")

    def test_previous_records_are_retained_separately_and_privately(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            record = {"phase": "ready", "backup": {"file": "backups/data-abcd1234.tar.gz"}}
            one = retain_deployment_record(root, record)
            record["phase"] = "pending"
            two = retain_deployment_record(root, record)
            self.assertNotEqual(one, two)
            history = root / "deployment-history"
            self.assertEqual(history.stat().st_mode & 0o777, 0o700)
            first, second = [history / (item + ".json") for item in (one, two)]
            self.assertEqual(first.stat().st_mode & 0o777, 0o600)
            self.assertEqual(private_record(first)["record"]["phase"], "ready")
            self.assertEqual(private_record(second)["record"]["phase"], "pending")
            history.chmod(0o755)
            with self.assertRaises(Refusal):
                retain_deployment_record(root, record)

    def test_history_parent_is_synced_even_on_retry(self):
        import os
        import rollout
        from unittest.mock import patch
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            real_sync = os.fsync
            def fail_parent(fd):
                if os.fstat(fd).st_ino == root.stat().st_ino:
                    raise OSError("synthetic parent sync failure")
                return real_sync(fd)
            for _ in range(2):
                with patch.object(rollout.os, "fsync", side_effect=fail_parent):
                    with self.assertRaisesRegex(OSError, "parent sync failure"):
                        retain_deployment_record(root, {"phase": "ready"})
            record_id = retain_deployment_record(root, {"phase": "ready"})
            self.assertEqual(private_record(root / "deployment-history" / (record_id + ".json"))["record"],
                             {"phase": "ready"})

    def test_maintenance_preserves_previous_observation_before_stop(self):
        self.exercise_maintenance_history(fail_history=False)

    def test_maintenance_history_failure_prevents_stop(self):
        self.exercise_maintenance_history(fail_history=True)

    def exercise_maintenance_history(self, *, fail_history):
        import periodic_backup as maintenance
        from rollout import save
        from unittest.mock import Mock, patch
        from types import SimpleNamespace
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            target = Mock()
            target.directory = target.control = target.deploy_dir = root
            target.state_path = root / "promotion.json"
            target.project = "fixture"
            target.volume = "fixture-volume"
            observed = {"digest": "sha256:" + "a" * 64, "started_at": "old"}
            previous = {"phase": "ready", "observed": observed, "subject": {"source_sha": "b" * 40}}
            save(target.state_path, previous)
            raw = target.state_path.read_bytes()
            before = {"Id": "fixture", "Image": "fixture-image", "State": {"Running": True, "StartedAt": "old"}}
            stopped = dict(before, State={"Running": False, "StartedAt": "old", "ExitCode": 0})
            resumed = dict(before, State={"Running": True, "StartedAt": "new"})
            def operation(*args, **kwargs):
                if args[0] == "stop":
                    pending = private_record(target.state_path)
                    archived = root / "deployment-history" / (pending["prior_maintenance_record_id"] + ".json")
                    self.assertEqual(private_record(archived)["record"], previous)
            with patch.object(maintenance, "utcnow", return_value=utc(0, 0)), \
                    patch.object(maintenance, "inspect", return_value=stopped), \
                    patch.object(maintenance, "observe", side_effect=[(before, observed), (stopped, observed),
                        (stopped, observed), (resumed, dict(observed, started_at="new"))]), \
                    patch.object(maintenance, "backup", return_value={"file": "backups/fixture.tar.gz",
                        "sha256": "a" * 64, "captured_at": utc(0, 0).isoformat()}), \
                    patch.object(maintenance, "docker", side_effect=operation) as docker, \
                    patch.object(maintenance.os, "statvfs", return_value=SimpleNamespace(f_bavail=10**9, f_frsize=4096)):
                if fail_history:
                    with patch.object(maintenance, "retain_deployment_record", side_effect=OSError("archive unavailable")):
                        with self.assertRaisesRegex(OSError, "archive unavailable"):
                            maintenance.take_snapshot("production", target, policy())
                    docker.assert_not_called()
                    self.assertEqual(target.state_path.read_bytes(), raw)
                else:
                    evidence = maintenance.take_snapshot("production", target, policy())
                    state = private_record(target.state_path)
                    self.assertEqual(state["phase"], "maintenance-ready")
                    self.assertEqual(state["observed"]["started_at"], "new")
                    self.assertEqual(state["prior_maintenance_record_id"], evidence["prior_maintenance_record_id"])
                    latest = maintenance.last_capture(root, {}, "production")
                    self.assertEqual(latest, {"captured_at": utc(0, 0).isoformat()})
                    archive = root / "deployment-history" / (evidence["prior_maintenance_record_id"] + ".json")
                    self.assertEqual(private_record(archive)["record"], previous)

    def test_unconfirmed_stop_fences_every_contour_without_restart_or_backup(self):
        import periodic_backup as maintenance
        import subprocess
        from rollout import save
        from unittest.mock import Mock, patch, call
        from types import SimpleNamespace
        for contour in ENVIRONMENTS:
            for running in (True, False):
                for error in (subprocess.TimeoutExpired(['docker', 'stop'], 60), Refusal('stop failed')):
                    with self.subTest(contour=contour, running=running, error=type(error).__name__), tempfile.TemporaryDirectory() as temp:
                        root = Path(temp)
                        target = Mock()
                        target.directory = target.control = target.deploy_dir = root
                        target.state_path = root / 'promotion.json'
                        target.project = 'fixture'
                        target.volume = 'fixture-volume'
                        target.environment = {'development': 'dev', 'staging': 'stage', 'production': 'prod'}[contour]
                        digest = 'sha256:' + 'a' * 64
                        observed = {'digest': digest, 'started_at': 'old'}
                        previous = {'phase': 'ready', 'observed': observed, 'subject': {'source_sha': 'b' * 40},
                                    'digest': digest, 'source_sha': 'b' * 40}
                        path = target.state_path if contour == 'production' else root / 'deployment.json'
                        save(path, previous)
                        before = {'Id': 'fixture', 'Image': digest, 'State': {'Running': True, 'StartedAt': 'old'}}
                        current = dict(before, State={'Running': running, 'StartedAt': 'old'})
                        resumed = dict(before, State={'Running': True, 'StartedAt': 'old'})
                        def operation(*args, **kwargs):
                            if args[0] == 'stop':
                                raise error
                        with patch.object(maintenance, 'utcnow', return_value=utc(0, 0)), \
                                patch.object(maintenance, 'inspect', return_value=current), \
                                patch.object(maintenance, 'observe', side_effect=[(before, observed), (current, observed), (resumed, observed)]) as observe, \
                                patch.object(maintenance, 'require_stage_unleased'), \
                                patch.object(maintenance, 'backup') as backup, \
                                patch.object(maintenance, 'docker', side_effect=operation) as docker, \
                                patch.object(maintenance.os, 'statvfs', return_value=SimpleNamespace(f_bavail=10**9, f_frsize=4096)):
                            with self.assertRaises(type(error)):
                                maintenance.take_snapshot(contour, target, policy())
                            state = private_record(path)
                            self.assertEqual(state['phase'], 'recovery-required')
                            self.assertEqual(state['recovery_reason'], 'maintenance-stop-unconfirmed')
                            evidence = private_record(root / 'snapshots' / (state['maintenance_id'] + '.json'))
                            self.assertEqual(evidence['phase'], 'recovery-required')
                            self.assertEqual(evidence['recovery_reason'], state['recovery_reason'])
                            self.assertIsNone(evidence['backup'])
                            archived = root / 'deployment-history' / (state['prior_maintenance_record_id'] + '.json')
                            self.assertEqual(private_record(archived)['record'], previous)
                            self.assertEqual(docker.call_args_list, [call('stop', 'fixture', timeout=60)])
                            backup.assert_not_called()
                            self.assertEqual(observe.call_count, 1)
                            with self.assertRaisesRegex(Refusal, 'Unresolved deployment'):
                                maintenance.take_snapshot(contour, target, policy())
                            self.assertEqual(docker.call_count, 1)

    def test_requires_explicit_complete_policy(self):
        config = {"schema": 1, "contours": {name: policy() for name in ENVIRONMENTS}}
        self.assertEqual(validate_policy(config), config)
        for update in ({"enabled": 1}, {"start_utc": "24:00"}, {"end_utc": "23:00"},
                       {"min_remaining_seconds": 7201}, {"min_interval_seconds": 0},
                       {"min_free_mib": True}):
            with self.subTest(update=update), self.assertRaises(Refusal):
                validate_policy({"schema": 1, "contours": dict(config["contours"],
                    production=dict(policy(), **update))})
        with self.assertRaises(Refusal):
            validate_policy({"schema": 1, "contours": {"production": policy()}})


if __name__ == "__main__":
    unittest.main()
