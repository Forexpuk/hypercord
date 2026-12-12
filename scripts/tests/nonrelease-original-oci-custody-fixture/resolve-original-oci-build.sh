#!/usr/bin/env bash
# Discover an original invocation, then authenticate its exact run and pin
# both signed predicates to that run's workflow SHA. Discovery alone does
# not authorize an artifact. Current admission still requires source==workflow.
set -euo pipefail
[[ $# == 2 && -f "$1" && "$1" != -* && "$2" =~ ^[0-9a-f]{40}$ ]]
subject="$1"
source_sha="$2"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
uri_pattern='https://github\.com/Forexpuk/hypercord/actions/runs/[1-9][0-9]{0,18}/attempts/[1-9][0-9]{0,18}'
# The discovery verification is restricted to the canonical main release
# workflow and hosted runners, but cannot yet pin an unknown workflow SHA.
# Nothing from this response is exported as accepted provenance.
invocation="$(gh attestation verify "$subject" \
  --repo Forexpuk/hypercord \
  --signer-workflow Forexpuk/hypercord/.github/workflows/provenance-fixture.yml \
  --source-ref refs/heads/test/provenance-fixture-20261212 --deny-self-hosted-runners \
  --predicate-type https://slsa.dev/provenance/v1 --format json | \
  jq -ers --arg pattern "\\A${uri_pattern}\\z" '
    if length != 1 or (.[0] | type) != "array" then error("Invalid verified result") else
      .[0] | map(.verificationResult.signature.certificate.runInvocationURI) |
      if length == 0 or any(.[]; type != "string" or (test($pattern) | not)) then
        error("Missing or invalid build invocation")
      else unique | if length == 1 then .[0] else error("Ambiguous build invocation") end end
    end
  ')"
workflow_sha="$(python3 "$root/candidate_evidence.py" original-oci-workflow "$invocation")"
[[ "$workflow_sha" =~ ^[0-9a-f]{40}$ && "$workflow_sha" == "$source_sha" ]] || {
  echo '::error::Historical OCI workflow identity is not yet admitted.' >&2
  exit 1
}
# Reverify the exact subject, source, workflow SHA, original invocation and
# both predicate types. Only successful pinned verification exports evidence.
[[ "$invocation" =~ ^https://github\.com/Forexpuk/hypercord/actions/runs/([1-9][0-9]{0,18})/attempts/([1-9][0-9]{0,18})$ ]]
bash "$root/verify-release-provenance.sh" "$subject" "$source_sha" "$workflow_sha" "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
printf '%s %s\n' "$invocation" "$workflow_sha"
