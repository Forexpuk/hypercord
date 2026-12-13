#!/usr/bin/env bash
# Read-only registry authentication for deployment/promotion runners.
set -euo pipefail
[[ $# == 1 && -f "$1" ]]
# Validate all current evidence fields before shell normalization and login.
identity="$(python3 - "$1" "$(dirname "$0")" <<'PYTHON'
import sys
from pathlib import Path
sys.path.insert(0, sys.argv[2])
from candidate_evidence import object_json, validate_record
record = object_json(Path(sys.argv[1]).read_bytes())
validate_record(record, record["run_id"], record["run_attempt"], record.get("workflow_sha"))
print(record["index_digest"], record["source_sha"], record["oci_build_workflow_sha"], record["oci_build_invocation"])
PYTHON
)"
read -r digest source build_workflow_sha invocation <<< "$identity"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ && "$source" =~ ^[0-9a-f]{40}$ ]]
export DOCKER_CONFIG
DOCKER_CONFIG="$(mktemp -d)"
trap 'docker logout ghcr.io >/dev/null 2>&1 || true; rm -rf "$DOCKER_CONFIG"' EXIT
printf '%s' "$GH_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
bash "$(dirname "$0")/verify-release-provenance.sh" "oci://ghcr.io/nexxrt/hypercord@$digest" "$source" "$build_workflow_sha" --invocation "$invocation"
