#!/usr/bin/env bash
# Verify provenance using the canonical trusted workflow identity. Client
# manifests and fresh OCI builds require an exact original release invocation.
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
# URI grammar is shared with the versioned candidate record. Resolve only
# from successful cryptographic verification, never from a predicate claim.
uri_pattern='https://github\.com/Forexpuk/hypercord/actions/runs/[1-9][0-9]{0,18}/attempts/[1-9][0-9]{0,18}'
if [[ "$subject" == oci://* ]]; then
  [[ "$subject" =~ ^oci://ghcr\.io/nexxrt/hypercord@sha256:[0-9a-f]{64}$ ]]
  if [[ $# == 3 && "$3" == --resolve-invocation ]]; then
    # Multiple certificates for one invocation are fine. Distinct or missing
    # identities do not establish an unambiguous original build invocation.
    "${verify[@]}" --format json | jq -ers --arg pattern "\\A${uri_pattern}\\z" '
      if length != 1 or (.[0] | type) != "array" then error("Invalid verified result") else
        .[0] | map(.verificationResult.signature.certificate.runInvocationURI) |
        if length == 0 or any(.[]; type != "string" or (test($pattern) | not)) then
          error("Missing or invalid build invocation")
        else unique | if length == 1 then .[0] else error("Ambiguous build invocation") end end
      end
    '
    exit 0
  fi
  if [[ $# == 4 && "$3" == --invocation ]]; then
    invocation="$4"
    [[ "$invocation" =~ ^${uri_pattern}$ ]]
  else
    [[ $# == 4 && "$3" =~ ^[1-9][0-9]{0,18}$ && "$4" =~ ^[1-9][0-9]{0,18}$ ]]
    invocation="https://github.com/Forexpuk/hypercord/actions/runs/$3/attempts/$4"
  fi
else
  [[ $# == 4 && "$3" =~ ^[1-9][0-9]{0,18}$ && "$4" =~ ^[1-9][0-9]{0,18}$ ]]
  invocation="https://github.com/Forexpuk/hypercord/actions/runs/$3/attempts/$4"
fi
if ! "${verify[@]}" --format json | jq -es --arg invocation "$invocation" '
  length == 1 and (.[0] | type == "array" and
    any(.[]; .verificationResult.signature.certificate.runInvocationURI == $invocation))
' >/dev/null; then
  echo '::error::Subject lacks verified provenance for the exact release run and attempt.' >&2
  exit 1
fi
