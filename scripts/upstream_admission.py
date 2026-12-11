"""Generate review evidence for an agreed upstream transfer; never grant rights."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

UPSTREAM = "nexxrt/safkjkgfasgfkdjalkaffa"
SHA = re.compile(r"[0-9a-f]{40}")
SCHEMA = 1


def git(*args: str) -> bytes:
    result = subprocess.run(["git", "--no-replace-objects", *args], capture_output=True, check=False)
    if result.returncode:
        raise ValueError(f"Git {args[0]} failed: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout


def commit(value: str) -> str:
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise ValueError("Full lowercase commit SHA required")
    if git("rev-parse", "--verify", value + "^{commit}").decode().strip() != value:
        raise ValueError("Expected a commit, not a tag or other object")
    return value


def ancestor(base: str, head: str) -> None:
    git("merge-base", "--is-ancestor", base, head)


def canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def digest(value: object) -> str:
    return hashlib.sha256(canonical(value)).hexdigest()


def nonempty(value: object) -> str:
    if not isinstance(value, str) or not value.strip() or value != value.strip() or any(ord(c) < 32 for c in value):
        raise ValueError("Expected a nonempty single-line value")
    return value


def unique_strings(values: object) -> list[str]:
    if not isinstance(values, list) or not values:
        raise ValueError("Expected a nonempty list")
    result = [nonempty(v) for v in values]
    if len(set(result)) != len(result):
        raise ValueError("Duplicate entries")
    return sorted(result)


def delta(base: str, head: str) -> dict[str, dict[str, str]]:
    ancestor(base, head)
    raw = git("diff", "--raw", "--no-renames", "--no-abbrev", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "-z", base, head, "--")
    fields = raw.split(b"\0")
    if fields.pop() != b"" or len(fields) % 2:
        raise ValueError("Unexpected Git diff format")
    result = {}
    for header, path in zip(fields[::2], fields[1::2]):
        old_mode, new_mode, old_blob, new_blob, status = header.decode("ascii").lstrip(":").split()
        name = path.decode("utf-8")
        if status not in {"A", "D", "M", "T"} or name in result:
            raise ValueError("Unsupported Git delta")
        result[name] = dict(old_mode=old_mode, new_mode=new_mode, old_blob=old_blob, new_blob=new_blob)
    return result


def make_candidate(base: str, head: str, revision: str, paths: list[str], holders: list[str]) -> dict:
    base, head, revision = map(commit, (base, head, revision))
    paths, holders = unique_strings(paths), unique_strings(holders)
    changes = delta(base, head)
    if not set(paths) <= changes.keys():
        raise ValueError("Selected path is not a changed file in source range")
    agreement = git("show", revision + ":FOUNDERS_AGREEMENT.md")
    if not agreement.strip():
        raise ValueError("Empty agreement")
    candidate = {
        "schema": SCHEMA,
        "status": "candidate_not_admitted",
        "upstream": UPSTREAM,
        "source_base": base,
        "source_head": head,
        "agreement_revision": revision,
        "agreement_sha256": hashlib.sha256(agreement).hexdigest(),
        "declared_rights_holders": holders,
        "changes": {path: changes[path] for path in paths},
    }
    return {**candidate, "candidate_sha256": digest(candidate)}


def verify_candidate(candidate: dict) -> dict:
    if not isinstance(candidate, dict) or not isinstance(candidate.get("changes"), dict):
        raise ValueError("Invalid candidate")
    regenerated = make_candidate(
        candidate["source_base"], candidate["source_head"], candidate["agreement_revision"],
        list(candidate["changes"]), candidate["declared_rights_holders"],
    )
    if canonical(regenerated) != canonical(candidate):
        raise ValueError("Candidate does not match the exact source Git delta or agreement")
    return regenerated


def verify_consents(candidate: dict, consents: list) -> list:
    if not isinstance(consents, list):
        raise ValueError("Consents must be an array")
    evidence = {}
    for item in consents:
        if not isinstance(item, dict) or set(item) != {"holder", "evidence", "candidate_sha256", "authorised"}:
            raise ValueError("Invalid consent entry")
        holder = nonempty(item["holder"])
        nonempty(item["evidence"])
        if holder in evidence or item["authorised"] is not True or item["candidate_sha256"] != candidate["candidate_sha256"]:
            raise ValueError("Consent missing, duplicated, denied or scoped to another candidate")
        evidence[holder] = item
    if set(evidence) != set(candidate["declared_rights_holders"]):
        raise ValueError("Consent references must cover exactly the declared rights holders")
    return [evidence[k] for k in sorted(evidence)]


def upstream_tip(ref: str) -> str:
    match = re.fullmatch(r"refs/remotes/([A-Za-z0-9_.-]+)/main", ref)
    if not match:
        raise ValueError("Expected a local remote-tracking main ref")
    remote = match[1]
    if remote.startswith("-"):
        raise ValueError("Invalid remote")
    urls = git("remote", "get-url", "--all", remote).decode().splitlines()
    allowed = {
        f"https://github.com/{UPSTREAM}", f"https://github.com/{UPSTREAM}.git",
        f"git@github.com:{UPSTREAM}", f"git@github.com:{UPSTREAM}.git",
        f"ssh://git@github.com/{UPSTREAM}", f"ssh://git@github.com/{UPSTREAM}.git",
    }
    if len(urls) != 1 or urls[0] not in allowed:
        raise ValueError("Remote does not identify the designated official upstream")
    return commit(git("show-ref", "--hash", "--verify", ref).decode().strip())


def make_record(candidate: dict, consents: list, base: str, head: str, ref: str) -> dict:
    candidate = verify_candidate(candidate)
    consents = verify_consents(candidate, consents)
    base, head = map(commit, (base, head))
    tip = upstream_tip(ref)
    # Reachability through a merge's other parents is not evidence that
    # their trees were ever the official main tree (e.g. an ours merge).
    mainline = git("rev-list", "--first-parent", tip).decode("ascii").splitlines()
    if head not in mainline or base not in mainline or mainline.index(base) <= mainline.index(head):
        raise ValueError("Integration base and head must form a forward range on upstream main's first-parent history")
    changes = delta(base, head)
    for path, change in candidate["changes"].items():
        if changes.get(path) != change:
            raise ValueError(f"Upstream delta differs for {path!r}; prepare a new exact candidate")
    return {
        "schema": SCHEMA,
        "status": "pending_evidence_review",
        "effective_at": None,
        "candidate": candidate,
        "declared_consent_references": consents,
        "upstream_base": base,
        "upstream_head": head,
        "observed_local_upstream_main": tip,
        "upstream_main_ref": ref,
        "other_upstream_changed_paths_not_admitted": sorted(changes.keys() - candidate["changes"].keys()),
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "limitations": [
            "Local Git evidence only; remote freshness and PR acceptance must be verified by the reviewer.",
            "Consent references and declared holders are not authenticated or legally verified.",
            "This record grants no rights and does not determine legal effectiveness; later review does not delay a valid grant under the executed agreement.",
        ],
    }


def unique_object(pairs: list[tuple[str, object]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON key: {key!r}")
        result[key] = value
    return result


def load(path: str) -> object:
    return json.loads(Path(path).read_text(encoding="utf-8"), object_pairs_hook=unique_object)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subs = parser.add_subparsers(dest="command", required=True)
    prep = subs.add_parser("prepare")
    prep.add_argument("--source-base", required=True)
    prep.add_argument("--source-head", required=True)
    prep.add_argument("--agreement-revision", required=True)
    prep.add_argument("--path", action="append", required=True)
    prep.add_argument("--holder", action="append", required=True)
    record = subs.add_parser("record")
    record.add_argument("--candidate", required=True)
    record.add_argument("--consents", required=True)
    record.add_argument("--upstream-base", required=True)
    record.add_argument("--upstream-head", required=True)
    record.add_argument("--upstream-main-ref", required=True)
    args = parser.parse_args()
    try:
        if args.command == "prepare":
            result = make_candidate(args.source_base, args.source_head, args.agreement_revision, args.path, args.holder)
        else:
            result = make_record(load(args.candidate), load(args.consents), args.upstream_base, args.upstream_head, args.upstream_main_ref)
    except (ValueError, KeyError, TypeError, OSError) as exc:
        print(f"Admission evidence rejected: {exc}", file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, ensure_ascii=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
