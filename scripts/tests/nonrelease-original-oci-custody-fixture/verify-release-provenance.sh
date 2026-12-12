#!/usr/bin/env bash
# Verify provenance using the canonical trusted workflow identity. Client
# manifests and fresh OCI builds require an exact original release invocation.
set -euo pipefail
[[ $# -ge 3 && "$2" =~ ^[0-9a-f]{40}$ && "$3" =~ ^[0-9a-f]{40}$ && "$1" != -* && -n "$1" ]]
subject="$1"
source_sha="$2"
workflow_sha="$3"
shift 3
verify=(gh attestation verify "$subject"
  --repo Forexpuk/hypercord
  --signer-workflow Forexpuk/hypercord/.github/workflows/provenance-fixture.yml
  --source-ref refs/heads/test/provenance-fixture-20261212
  --source-digest "$workflow_sha"
  --signer-digest "$workflow_sha"
  --deny-self-hosted-runners)
# URI grammar is shared with the versioned candidate record. Resolve only
# from successful cryptographic verification, never from a predicate claim.
uri_pattern='https://github\.com/Forexpuk/hypercord/actions/runs/[1-9][0-9]{0,18}/attempts/[1-9][0-9]{0,18}'
artifact_kind=client-manifest
resolve=false
if [[ "$subject" == oci://* ]]; then
  artifact_kind=oci
  [[ "$subject" =~ ^oci://ghcr\.io/nexxrt/hypercord@sha256:[0-9a-f]{64}$ ]]
  if [[ $# == 1 && "$1" == --resolve-invocation ]]; then
    # Multiple certificates for one invocation are fine. Distinct or missing
    # identities do not establish an unambiguous original build invocation.
    invocation="$("${verify[@]}" --predicate-type https://slsa.dev/provenance/v1 --format json | jq -ers --arg pattern "\\A${uri_pattern}\\z" '
      if length != 1 or (.[0] | type) != "array" then error("Invalid verified result") else
        .[0] | map(.verificationResult.signature.certificate.runInvocationURI) |
        if length == 0 or any(.[]; type != "string" or (test($pattern) | not)) then
          error("Missing or invalid build invocation")
        else unique | if length == 1 then .[0] else error("Ambiguous build invocation") end end
      end
    ')"
    resolve=true
  elif [[ $# == 2 && "$1" == --invocation ]]; then
    invocation="$2"
    [[ "$invocation" =~ ^${uri_pattern}$ ]]
  else
    [[ $# == 2 && "$1" =~ ^[1-9][0-9]{0,18}$ && "$2" =~ ^[1-9][0-9]{0,18}$ ]]
    invocation="https://github.com/Forexpuk/hypercord/actions/runs/$1/attempts/$2"
  fi
else
  [[ $# == 2 && "$1" =~ ^[1-9][0-9]{0,18}$ && "$2" =~ ^[1-9][0-9]{0,18}$ ]]
  invocation="https://github.com/Forexpuk/hypercord/actions/runs/$1/attempts/$2"
fi
if [[ "$resolve" == false ]] && ! "${verify[@]}" --predicate-type https://slsa.dev/provenance/v1 --format json | jq -es --arg invocation "$invocation" '
  length == 1 and (.[0] | type == "array" and
    any(.[]; .verificationResult.signature.certificate.runInvocationURI == $invocation))
' >/dev/null; then
  echo '::error::Subject lacks verified provenance for the exact release run and attempt.' >&2
  exit 1
fi
# The independently authenticated workflow identity pins the certificates.
# The signed custom predicate also binds the selected source. Admission
# policy is separate: this verifier does not authorize historical releases.
if ! "${verify[@]}" --predicate-type https://hypercord.invalid/attestations/nonrelease-current-binding-fixture/v1 --format json |
  jq -es --arg source "$source_sha" --arg workflow "$workflow_sha" --arg invocation "$invocation" --arg kind "$artifact_kind" '
    length == 1 and (.[0] | type == "array" and
      (map(select(.verificationResult.signature.certificate.runInvocationURI == $invocation)) |
       length > 0 and all(.[]; .verificationResult.statement.predicate ==
         {schema:1,source_sha:$source,workflow_sha:$workflow,run_invocation:$invocation,artifact_kind:$kind})))
  ' >/dev/null; then
  echo '::error::Subject lacks verified source binding for the original release invocation.' >&2
  exit 1
fi
if [[ "$resolve" == true ]]; then
  printf '%s\n' "$invocation"
fi
