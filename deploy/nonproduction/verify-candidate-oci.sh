#!/usr/bin/env bash
# Read-only registry authentication for deployment/promotion runners.
set -euo pipefail
[[ $# == 1 && -f "$1" ]]
digest="$(jq -er '.index_digest' "$1")"
source="$(jq -er '.source_sha' "$1")"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ && "$source" =~ ^[0-9a-f]{40}$ ]]
export DOCKER_CONFIG
DOCKER_CONFIG="$(mktemp -d)"
trap 'docker logout ghcr.io >/dev/null 2>&1 || true; rm -rf "$DOCKER_CONFIG"' EXIT
printf '%s' "$GH_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
bash "$(dirname "$0")/verify-release-provenance.sh" "oci://ghcr.io/nexxrt/hypercord@$digest" "$source"
