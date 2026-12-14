#!/usr/bin/env bash
set -euo pipefail

marker_path="${RELEASE_MANAGEMENT_MARKER_PATH:-.github/release-management.enabled}"
output_path="${GITHUB_OUTPUT:?GITHUB_OUTPUT must be set}"
enabled=false

if [[ -L "$marker_path" ]]; then
  echo "::error::Release-management marker must not be a symlink: $marker_path"
  exit 1
elif [[ ! -e "$marker_path" ]]; then
  enabled=false
elif [[ ! -f "$marker_path" ]]; then
  echo "::error::Release-management marker must be a regular file: $marker_path"
  exit 1
else
  if cmp -s "$marker_path" <(printf 'true\n'); then
    enabled=true
  elif cmp -s "$marker_path" <(printf 'false\n'); then
    enabled=false
  else
    echo "::error::Release-management marker must contain exactly one LF-terminated lowercase true or false line, with no extra bytes."
    exit 1
  fi
fi

if [[ "$enabled" == true &&
      "${RELEASE_MANAGEMENT_REQUIRE_TOKEN:-false}" == true &&
      -z "${RELEASE_PLEASE_TOKEN:-}" ]]; then
  echo '::error::Release management is enabled, but RELEASE_PLEASE_TOKEN is missing from the release-management Environment.'
  exit 1
fi

printf 'enabled=%s\n' "$enabled" >> "$output_path"
