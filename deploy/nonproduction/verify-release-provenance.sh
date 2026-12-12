#!/usr/bin/env bash
# Verify provenance using the existing canonical trusted workflow identity.
set -euo pipefail
[[ $# == 2 && "$2" =~ ^[0-9a-f]{40}$ ]]
subject="$1"
source_sha="$2"
gh attestation verify "$subject" \
  --repo Forexpuk/hypercord \
  --signer-workflow Forexpuk/hypercord/.github/workflows/release.yml \
  --source-ref refs/heads/main \
  --source-digest "$source_sha" \
  --signer-digest "$source_sha" \
  --predicate-type https://slsa.dev/provenance/v1 \
  --deny-self-hosted-runners
