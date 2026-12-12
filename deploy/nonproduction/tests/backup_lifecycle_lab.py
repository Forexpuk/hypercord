"""Real Docker backup timeout and normal capture on a disposable volume."""
import subprocess
import tempfile
import time
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import rollout as engine


def exercise_backup_lifecycle():
    volume = "hc-backup-timeout-lab-" + uuid.uuid4().hex
    real = engine.docker
    real("volume", "create", volume)
    with tempfile.TemporaryDirectory() as root:
        target = SimpleNamespace(directory=Path(root), volume=volume)
        def attachments():
            return real("ps", "-aq", "--no-trunc", "--filter", f"volume={volume}").splitlines()
        def slow(*args, **kwargs):
            if args[0] in ("run", "create") and engine.BACKUP_IMAGE in args:
                index = args.index(engine.BACKUP_IMAGE)
                args = (*args[:index + 1], "sleep", "30")
                if args[0] == "run":
                    kwargs["timeout"] = 1
            elif args[0] == "start":
                kwargs["timeout"] = 1
            return real(*args, **kwargs)
        try:
            with patch.object(engine, "docker", side_effect=slow):
                try:
                    engine.backup(target, pull_policy="never")
                except subprocess.TimeoutExpired:
                    pass
                else:
                    raise AssertionError("Expected backup timeout")
            assert not attachments(), "Timed out backup left a volume attachment"
            assert not list((target.directory / "backups").iterdir()), "Incomplete archive retained"

            def slow_capture(*args, **kwargs):
                if args[0] == "create" and engine.BACKUP_IMAGE in args:
                    index = args.index(engine.BACKUP_IMAGE)
                    args = (*args[:index + 1], "sleep", "30")
                return real(*args, **kwargs)

            # Actual subprocess timeout is derived from the shared deadline,
            # not a mocked timeout parameter. Cleanup retains its reserve.
            with engine.command_deadline(time.monotonic() + engine.BACKUP_CLEANUP_RESERVE_SECONDS + 5):
                with patch.object(engine, "docker", side_effect=slow_capture):
                    try:
                        engine.backup(target, pull_policy="never")
                    except subprocess.TimeoutExpired:
                        pass
                    else:
                        raise AssertionError("Expected shared capture deadline to expire")
                assert engine.bounded_timeout(300) > 0, "Cleanup exhausted the entire work budget"
            assert not attachments(), "Shared deadline left a volume attachment"
            assert not list((target.directory / "backups").iterdir())
            result = engine.backup(target, pull_policy="never")
            assert (target.directory / result["file"]).is_file()
            assert not attachments(), "Successful backup left a volume attachment"
            print("PASS: real per-command and shared-budget backup timeouts, cleanup and subsequent successful capture")
        finally:
            # This volume was created solely for the test. Remove only its fixture containers.
            for item in attachments():
                info = engine.inspect("container", item)
                assert any(m.get("Name") == volume for m in info["Mounts"])
                real("rm", "-f", item)
            real("volume", "rm", volume)
