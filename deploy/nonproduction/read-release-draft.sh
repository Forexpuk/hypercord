#!/usr/bin/env bash
# Read-only draft lookup. Use a scoped Contents:read credential, not the
# Release Please or final publication write credential.
set -euo pipefail
: "${GH_TOKEN:?Scoped draft read token required}"
[[ "${GITHUB_REPOSITORY:-}" == Forexpuk/hypercord && $# == 1 && "$1" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
gh api --hostname github.com --method GET --paginate \
  -H 'X-GitHub-Api-Version: 2022-11-28' \
  'repos/Forexpuk/hypercord/releases?per_page=100' |
  jq -ces --arg tag "$1" '
    [.[][] | select(.tag_name == $tag)] |
    if length == 1 and .[0].draft == true and .[0].prerelease == false then
      .[0] | {id, tag_name, draft, body}
    else error("Expected exactly one unpublished Release Please draft") end
  '
