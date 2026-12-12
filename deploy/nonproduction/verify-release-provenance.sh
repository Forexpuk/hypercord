#!/usr/bin/env bash
# Verify provenance using the canonical trusted workflow identity. Client
# manifests additionally belong to one exact original release run/attempt.
set -euo pipefail
[[ $# -ge 2 && "$2" =~ ^[0-9a-f]{40}$ && "$1" != -* && -n "$1" ]]
subject="$1"
source_sha="$2"
verify=(gh attestation verify "$subject"
  --repo Forexpuk/hypercord
  --signer-workflow Forexpuk/hypercord/.github/workflows/release.yml
  --source-ref refs/heads/main
  --source-digest "$source_sha"
  --signer-digest "$source_sha"
  --predicate-type https://slsa.dev/provenance/v1
  --deny-self-hosted-runners)
if [[ "$subject" == oci://* ]]; then
  # Reused OCI digests retain the original build provenance. The current
  # runtime acceptance run is not necessarily the original build run.
  [[ $# == 2 && "$subject" =~ ^oci://ghcr\.io/nexxrt/hypercord@sha256:[0-9a-f]{64}$ ]]
  "${verify[@]}"
else
  [[ $# == 4 && "$3" =~ ^[1-9][0-9]{0,18}$ && "$4" =~ ^[1-9][0-9]{0,18}$ ]]
  invocation="https://github.com/Forexpuk/hypercord/actions/runs/$3/attempts/$4"
  # Only consume the output of successful cryptographic verification. The
  # certificate's invocation URI is GitHub-issued; a predicate claim is not.
  if ! "${verify[@]}" --format json | jq -es --arg invocation "$invocation" '
    length == 1 and (.[0] | type == "array" and
      any(.[]; .verificationResult.signature.certificate.runInvocationURI == $invocation))
  ' >/dev/null; then
    echo '::error::Client manifest lacks verified provenance for the exact release run and attempt.' >&2
    exit 1
  fi
fi
