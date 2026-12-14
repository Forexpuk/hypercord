#!/usr/bin/env bash
set -euo pipefail

ref="${RELEASE_MANAGEMENT_MARKER_REF:-HEAD}"
case "$ref" in
  HEAD|FETCH_HEAD)
    ;;
  *)
    echo "::error::Unsupported release-management marker Git ref: $ref"
    exit 1
    ;;
esac

marker_path="${RELEASE_MANAGEMENT_MARKER_PATH:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/release-management.enabled}"
validator_path="${RELEASE_MANAGEMENT_VALIDATOR_PATH:-scripts/check_release_management_marker.sh}"
entry="$(git ls-tree "$ref" -- .github/release-management.enabled)"

rm -f "$marker_path"
if [[ -n "$entry" ]]; then
  mode="${entry%% *}"
  if [[ "$mode" != "100644" ]]; then
    echo "::error::Release-management marker must be a non-executable regular Git blob (mode 100644)."
    exit 1
  fi
  git show "$ref:.github/release-management.enabled" > "$marker_path"
fi

RELEASE_MANAGEMENT_MARKER_PATH="$marker_path" bash "$validator_path"
