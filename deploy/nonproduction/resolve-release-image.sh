#!/usr/bin/env bash
# Read-only alias admission. All existing aliases must resolve to one digest.
set -euo pipefail
[[ $# == 3 ]]
image="$1"; tag="$2"; source="$3"
[[ "$tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ && "$source" =~ ^[0-9a-f]{40}$ ]]
work="$(mktemp -d "${RUNNER_TEMP:?}/release-alias-lookup.XXXXXX")"
trap 'rm -rf "$work"' EXIT
digest=''
for alias in "$tag" "sha-$source" "candidate-verified-$source"; do
  if docker buildx imagetools inspect --raw "$image:$alias" > "$work/manifest" 2> "$work/error"; then
    existing="$(sha256sum "$work/manifest" | awk '{print "sha256:"$1}')"
    if [[ -n "$digest" && "$digest" != "$existing" ]]; then
      echo "::error::Conflicting existing release aliases for $source; refusing to build or promote." >&2
      exit 1
    fi
    digest="$existing"
    echo "Existing alias $image:$alias at $digest." >&2
  elif ! grep -Eiq 'manifest unknown|no such manifest|not found|404' "$work/error"; then
    cat "$work/error" >&2
    echo '::error::Could not safely determine whether a release alias exists.' >&2
    exit 1
  fi
done
printf '%s\n' "$digest"
