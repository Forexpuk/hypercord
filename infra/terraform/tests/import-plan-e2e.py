#!/usr/bin/env python3
"""Real Terraform local-state E2E; builtin terraform_data only, no live provider."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

GUARD = Path(__file__).resolve().parents[1] / "check_import_plan.py"
VERSION = "1.13.5"
IDENTITY = "synthetic-existing-id"
PROVIDER = "terraform.io/builtin/terraform"
BASE = '''
terraform {
  required_version = "= 1.13.5"
}
'''
RESOURCE = '''
resource "terraform_data" "existing" {
}
'''
IMPORT = '''
import {
  to = terraform_data.existing
  id = "synthetic-existing-id"
}
'''
SECRET = "synthetic-only-do-not-log-guard-regression"


def run(*args, expected=0, env=None, cwd=None):
    result = subprocess.run(args, cwd=cwd, env=env, capture_output=True, timeout=120)
    if result.returncode != expected:
        # All files in this lab contain synthetic data only. Do not copy plan
        # JSON into the logs, including when a negative case fails.
        raise AssertionError(f"{args[0]} {args[1]} exited {result.returncode}, expected {expected}")
    return result.stdout, result.stderr


def main():
    old_umask = os.umask(0o077)
    try:
        with tempfile.TemporaryDirectory(prefix="hc-tf-import-lab-") as temp:
            root = Path(temp)
            # Ignore inherited Terraform arguments, workspaces, plugin
            # overrides and credentials. Only the builtin provider is used.
            env = {"PATH": os.environ["PATH"], "HOME": str(root), "LC_ALL": "C",
                   "TF_IN_AUTOMATION": "1", "CHECKPOINT_DISABLE": "1",
                   "TF_CLI_CONFIG_FILE": str(root / "terraform.rc")}
            (root / "terraform.rc").write_text("")
            def tf(*args):
                return run("terraform", *args, cwd=root, env=env)[0]
            assert json.loads(tf("version", "-json"))["terraform_version"] == VERSION
            config = root / "main.tf"
            manifest_path = root / "review.json"
            manifest = {"schema": 1, "resources": [
                {"address": "terraform_data.existing", "provider": PROVIDER,
                 "import_id": IDENTITY, "state_id": IDENTITY}
            ]}
            def write_manifest():
                manifest_path.write_text(json.dumps(manifest))
            write_manifest()

            def make_plan(name, *args):
                path = root / (name + ".tfplan")
                tf("plan", "-input=false", "-out=" + str(path), *args)
                assert path.stat().st_mode & 0o077 == 0
                return path

            def check(phase, path, *, accepted):
                before = hashlib.sha256(path.read_bytes()).hexdigest()
                state = root / "terraform.tfstate"
                state_before = state.read_bytes() if state.exists() else None
                out, err = run(sys.executable, str(GUARD), phase, str(path), str(manifest_path),
                               cwd=root, env=env, expected=0 if accepted else 1)
                assert SECRET.encode() not in out + err
                assert hashlib.sha256(path.read_bytes()).hexdigest() == before
                assert (state.read_bytes() if state.exists() else None) == state_before
                if accepted:
                    record = json.loads(out)
                    assert record["plan_sha256"] == "sha256:" + before
                    assert record["resources"] == 1
                    return record
                assert not out and b"Import plan refused:" in err

            config.write_text(BASE + RESOURCE + IMPORT)
            tf("init", "-backend=false", "-input=false")
            initial = make_plan("import")
            assert check("import", initial, accepted=True)["imports"] == 1
            check("verify", initial, accepted=False)
            manifest["resources"][0]["import_id"] = "wrong-import-id"
            write_manifest()
            check("import", initial, accepted=False)
            manifest["resources"][0]["import_id"] = IDENTITY
            write_manifest()
            initial.chmod(0o644)
            check("import", initial, accepted=False)
            initial.chmod(0o600)
            result = tf("apply", "-input=false", str(initial))
            assert b"1 imported, 0 added, 0 changed, 0 destroyed" in result
            observed = json.loads(tf("show", "-json"))["values"]["root_module"]["resources"]
            assert len(observed) == 1 and observed[0]["values"]["id"] == IDENTITY
            noop = make_plan("noop")
            assert check("verify", noop, accepted=True)["imports"] == 0
            check("import", noop, accepted=False)

            # These are genuine Terraform plans, not fabricated action lists.
            config.write_text(BASE + RESOURCE + '\nresource "terraform_data" "unapproved" {}\n')
            check("verify", make_plan("create"), accepted=False)
            check("verify", make_plan("targeted", "-target=terraform_data.existing"), accepted=False)
            config.write_text(BASE + 'resource "terraform_data" "existing" { input = "' + SECRET + '" }\n')
            check("verify", make_plan("update"), accepted=False)
            config.write_text(BASE + RESOURCE)
            check("verify", make_plan("replace", "-replace=terraform_data.existing"), accepted=False)
            check("verify", make_plan("destroy", "-destroy"), accepted=False)
            config.write_text(BASE + '''
resource "terraform_data" "moved" {}
moved {
  from = terraform_data.existing
  to = terraform_data.moved
}
''')
            check("verify", make_plan("move"), accepted=False)
            config.write_text(BASE + RESOURCE + '\noutput "unapproved" { value = "' + SECRET + '" }\n')
            check("verify", make_plan("output"), accepted=False)

            # Verify actual state after all rejected plans and that none
            # mutated the imported resource. Recheck the original no-op.
            config.write_text(BASE + RESOURCE + IMPORT)
            check("verify", make_plan("final"), accepted=True)
            observed_after = json.loads(tf("show", "-json"))["values"]["root_module"]["resources"]
            assert observed_after == observed
            # Real concurrent Terraform sessions contend for the local backend
            # lock. No external backend or provider is involved.
            console = subprocess.Popen(["terraform", "console", "-no-color"],
                                       cwd=root, env=env, stdin=subprocess.PIPE,
                                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
            lock = root / ".terraform.tfstate.lock.info"
            try:
                deadline = time.monotonic() + 10
                while not lock.exists():
                    assert console.poll() is None and time.monotonic() < deadline
                    time.sleep(0.05)
                _, err = run("terraform", "plan", "-input=false", "-lock-timeout=0s",
                             "-no-color", cwd=root, env=env, expected=1)
                assert b"Error acquiring the state lock" in err
            finally:
                try:
                    console.communicate(input=b"exit\n", timeout=10)
                except subprocess.TimeoutExpired:
                    console.kill()
                    console.communicate(timeout=10)
            assert not lock.exists()
            # Terraform itself fences a saved plan whose state serial has
            # changed. Deliberately update only the disposable local fixture.
            config.write_text(BASE + 'resource "terraform_data" "existing" { input = "fixture-v2" }\n')
            update = make_plan("synthetic-update")
            stale = make_plan("synthetic-stale")
            tf("apply", "-input=false", str(update))
            current = (root / "terraform.tfstate").read_bytes()
            _, err = run("terraform", "apply", "-input=false", str(stale),
                         cwd=root, env=env, expected=1)
            assert b"Saved plan is stale" in err
            assert (root / "terraform.tfstate").read_bytes() == current
            print("PASS: real local Terraform state lock contention and stale saved-plan rejection")
            print("PASS: real import-only apply, exact state readback, no-op verification, wrong identity, public plan file, wrong phase, create/update/replace/destroy/move, targeted plan and output change denial; original state unchanged")
    finally:
        os.umask(old_umask)


if __name__ == "__main__":
    main()
