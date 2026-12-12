#!/usr/bin/env bash
# Read-only registry authentication for deployment/promotion runners.
set -euo pipefail
[[ $# == 1 && -f "$1" ]]
digest="$(jq -er '.index_digest' "$1")"
source="$(jq -er '.source_sha' "$1")"
# Validate the JSON value before shell command substitution can normalize it.
invocation="$(jq -ers '
  select(length == 1) | .[0] | select(.schema == 2) | .oci_build_invocation |
  select(type == "string" and test("\\Ahttps://github\\.com/Forexpuk/hypercord/actions/runs/[1-9][0-9]{0,18}/attempts/[1-9][0-9]{0,18}\\z"))
' "$1")"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ && "$source" =~ ^[0-9a-f]{40}$ ]]
export DOCKER_CONFIG
DOCKER_CONFIG="$(mktemp -d)"
trap 'docker logout ghcr.io >/dev/null 2>&1 || true; rm -rf "$DOCKER_CONFIG"' EXIT
printf '%s' "$GH_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
bash "$(dirname "$0")/verify-release-provenance.sh" "oci://ghcr.io/nexxrt/hypercord@$digest" "$source" --invocation "$invocation"
