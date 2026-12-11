#!/usr/bin/env python3
"""Read-only admission for an exact, reviewed import-only Terraform saved plan.

The guard does not authorize or execute apply, import, state changes or provider
operations. Review the provider, backend, configuration and saved plan custody
independently. Never emit terraform show JSON: it may contain plaintext secrets.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

VERSION = "1.13.5"
FORMAT = "1.2"
MAX_PLAN_JSON = 64 * 1024 * 1024
MAX_MANIFEST = 1024 * 1024
PROVIDER = re.compile(r"[a-z0-9.-]+/[a-z0-9_-]+/[a-z0-9_-]+")


class Refused(ValueError):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def object_json(raw):
    def pairs(items):
        result = {}
        for key, value in items:
            require(key not in result, "Duplicate JSON field")
            result[key] = value
        return result

    result = json.loads(raw, object_pairs_hook=pairs)
    require(isinstance(result, dict), "Expected JSON object")
    return result


def identifier(value):
    return isinstance(value, str) and 0 < len(value) <= 1024 and all(
        char.isprintable() for char in value
    ) and value == value.strip()


def load_manifest(data):
    require(set(data) == {"schema", "resources"} and type(data["schema"]) is int
            and data["schema"] == 1, "Invalid import manifest schema")
    entries = data["resources"]
    require(isinstance(entries, list) and 0 < len(entries) <= 1000,
            "An exact nonempty resource inventory is required")
    result = {}
    identities = set()
    for entry in entries:
        require(isinstance(entry, dict)
                and set(entry) == {"address", "provider", "import_id", "state_id"}
                and all(identifier(value) for value in entry.values())
                and PROVIDER.fullmatch(entry["provider"]), "Invalid reviewed resource identity")
        address = entry["address"]
        identity = (entry["provider"], entry["import_id"])
        require(address not in result and identity not in identities,
                "Duplicate resource address or import identity")
        result[address] = entry
        identities.add(identity)
    return result


def absent_or_empty(plan, field):
    return field not in plan or plan[field] == [] or plan[field] == {}


def planned_resources(module):
    require(isinstance(module, dict), "Invalid planned module")
    resources = module.get("resources", [])
    children = module.get("child_modules", [])
    require(isinstance(resources, list) and isinstance(children, list),
            "Invalid planned resource tree")
    yield from resources
    for child in children:
        yield from planned_resources(child)


def evaluate(plan, manifest, phase):
    require(phase in ("import", "verify"), "Invalid review phase")
    expected = load_manifest(manifest)
    require(plan.get("terraform_version") == VERSION and plan.get("format_version") == FORMAT,
            "Unsupported Terraform plan version")
    require(plan.get("complete") is True and plan.get("errored") is False
            and type(plan.get("applyable")) is bool,
            "Incomplete or errored Terraform plan")
    # No deferred work, drift, extra actions or output mutation is accepted
    # during this narrow baseline import. Review other operations separately.
    for field in ("resource_drift", "deferred_changes", "action_invocations", "output_changes"):
        require(absent_or_empty(plan, field), "Plan contains drift, deferred work, actions or output changes")
    checks = plan.get("checks", [])
    require(isinstance(checks, list) and all(
        isinstance(check, dict) and check.get("status") == "pass"
        and isinstance(check.get("instances", []), list)
        and all(isinstance(instance, dict) and instance.get("status") == "pass"
                for instance in check.get("instances", []))
        for check in checks), "Plan contains unresolved or failed checks")

    changes = plan.get("resource_changes")
    require(isinstance(changes, list) and len(changes) == len(expected),
            "Plan does not cover the exact approved resources")
    seen = set()
    imports = 0
    for item in changes:
        require(isinstance(item, dict) and item.get("address") in expected
                and item["address"] not in seen and item.get("mode") == "managed"
                and not any(key in item for key in ("previous_address", "deposed")),
                "Unapproved resource, move, data source or duplicate")
        address = item["address"]
        approved = expected[address]
        require(item.get("provider_name") == approved["provider"], "Provider identity differs")
        change = item.get("change")
        require(isinstance(change, dict) and change.get("actions") == ["no-op"]
                and change.get("after_unknown") == {}
                and isinstance(change.get("before"), dict)
                and change.get("before") == change.get("after")
                and change["before"].get("id") == approved["state_id"],
                "Resource mutation, unknown values or existing identity mismatch")
        if "importing" in change:
            require(phase == "import" and change["importing"] == {"id": approved["import_id"]},
                    "Unapproved import or import in verification phase")
            imports += 1
        seen.add(address)
    require(seen == set(expected), "Approved resources missing")
    tree = plan.get("planned_values", {}).get("root_module", {})
    planned = list(planned_resources(tree))
    require(len(planned) == len(expected), "Planned resource inventory differs")
    seen = set()
    for item in planned:
        require(isinstance(item, dict) and item.get("address") in expected
                and item["address"] not in seen and item.get("mode") == "managed",
                "Unapproved planned resource")
        approved = expected[item["address"]]
        require(item.get("provider_name") == approved["provider"]
                and isinstance(item.get("values"), dict)
                and item["values"].get("id") == approved["state_id"],
                "Planned provider or resource identity differs")
        seen.add(item["address"])
    require((phase == "import" and imports > 0 and plan["applyable"])
            or (phase == "verify" and imports == 0 and not plan["applyable"]),
            "Wrong phase or unexpected applyable operation")
    return {"resources": len(expected), "imports": imports}


def private_file(path, maximum=None):
    st = path.lstat()
    require(stat.S_ISREG(st.st_mode) and not st.st_mode & 0o077
            and st.st_uid == os.geteuid()
            and st.st_size > 0 and (maximum is None or st.st_size <= maximum),
            "Expected nonempty owner-only regular review file")


def sha256(path):
    with path.open("rb") as stream:
        return "sha256:" + hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("import", "verify"))
    parser.add_argument("plan", type=Path)
    parser.add_argument("manifest", type=Path)
    args = parser.parse_args()
    private_file(args.plan)
    private_file(args.manifest, MAX_MANIFEST)
    manifest_raw = args.manifest.read_bytes()
    before = sha256(args.plan)
    # The operator supplies a pinned trusted Terraform executable via PATH.
    # No arbitrary show arguments; stdout/stderr are never logged.
    env = {k: v for k, v in os.environ.items()
           if not k.startswith("TF_CLI_ARGS") and k != "TF_LOG" and not k.startswith("TF_LOG_")}
    env.update(TF_IN_AUTOMATION="1", CHECKPOINT_DISABLE="1")
    result = subprocess.run(["terraform", "show", "-json", str(args.plan.resolve())],
                            capture_output=True, timeout=120, env=env, check=False)
    require(result.returncode == 0 and 0 < len(result.stdout) <= MAX_PLAN_JSON,
            "Terraform could not read the saved plan")
    summary = evaluate(object_json(result.stdout), object_json(manifest_raw), args.phase)
    require(sha256(args.plan) == before and args.manifest.read_bytes() == manifest_raw,
            "Plan or review manifest changed during verification")
    print(json.dumps({"phase": args.phase, "plan_sha256": before,
                      "manifest_sha256": "sha256:" + hashlib.sha256(manifest_raw).hexdigest(),
                      **summary}, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Refused as exc:
        print(f"Import plan refused: {exc}", file=sys.stderr)
        sys.exit(1)
    except (OSError, ValueError, TypeError, KeyError, AttributeError, RecursionError,
            subprocess.TimeoutExpired) as exc:
        print(f"Import plan refused: {type(exc).__name__}", file=sys.stderr)
        sys.exit(1)
