#!/usr/bin/env bash
# Generate the custom predicate in the trusted release workflow, not from
# artifact-provided metadata. The admitted commit already fixes its tree.
set -euo pipefail
[[ $# == 1 && ( "$1" == oci || "$1" == client-manifest ) ]]
[[ "$GITHUB_REPOSITORY" == Forexpuk/hypercord && "$GITHUB_EVENT_NAME" == push &&
   "$GITHUB_REF" == refs/heads/test/provenance-fixture-20261212 && "$GITHUB_WORKFLOW_REF" == Forexpuk/hypercord/.github/workflows/provenance-fixture.yml@refs/heads/test/provenance-fixture-20261212 ]]
[[ "$RELEASE_SHA" =~ ^[0-9a-f]{40}$ && "$RELEASE_TREE" =~ ^[0-9a-f]{40}$ &&
   "$GITHUB_WORKFLOW_SHA" == "$GITHUB_SHA" && "$RELEASE_SHA" == "$GITHUB_SHA" ]]
[[ "$(git rev-parse --verify HEAD)" == "$RELEASE_SHA" && "$(git rev-parse --verify 'HEAD^{tree}')" == "$RELEASE_TREE" ]]
# Expected untracked build outputs are permitted here, but changes to the
# admitted tracked source (including staged or submodule changes) are not.
git diff --cached --quiet --ignore-submodules=none HEAD --
git diff --quiet --ignore-submodules=none --
[[ "$GITHUB_RUN_ID" =~ ^[1-9][0-9]{0,18}$ && "$GITHUB_RUN_ATTEMPT" =~ ^[1-9][0-9]{0,18}$ ]]
invocation="https://github.com/Forexpuk/hypercord/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT"
jq -n --arg source "$RELEASE_SHA" --arg workflow "$GITHUB_WORKFLOW_SHA" --arg invocation "$invocation" --arg kind "$1" \
  '{schema:1,source_sha:$source,workflow_sha:$workflow,run_invocation:$invocation,artifact_kind:$kind}'
