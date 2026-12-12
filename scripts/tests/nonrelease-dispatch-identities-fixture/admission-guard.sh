set -euo pipefail
[[ "$GITHUB_REPOSITORY" == Forexpuk/hypercord && "$GITHUB_EVENT_NAME" == push && "$GITHUB_REF" == refs/heads/test/provenance-fixture-20261212 && "$GITHUB_WORKFLOW_REF" == Forexpuk/hypercord/.github/workflows/release-dispatch-identities-fixture.yml@refs/heads/test/provenance-fixture-20261212 ]] || { echo '::error::Release workflows must be dispatched from canonical main.'; exit 1; }
workflow_sha="$GITHUB_WORKFLOW_SHA"
[[ "$workflow_sha" =~ ^[0-9a-f]{40}$ && "$workflow_sha" == "$GITHUB_SHA" && "$(git rev-parse HEAD)" == "$workflow_sha" ]] || { echo '::error::Release checkout differs from the trusted workflow commit.'; exit 1; }
if [[ -n "${EXPECTED_WORKFLOW_SHA:-}" ]]; then
  [[ "$EXPECTED_WORKFLOW_SHA" =~ ^[0-9a-f]{40}$ && "$workflow_sha" == "$EXPECTED_WORKFLOW_SHA" && -n "${EXPECTED_SOURCE_SHA:-}" ]] || {
    echo '::error::Release workflow differs from the reserved workflow commit, or its source reservation is missing.'; exit 1;
  }
fi
workflow_tree="$(git rev-parse --verify 'HEAD^{tree}')"
[[ "$workflow_tree" =~ ^[0-9a-f]{40}$ ]] || { echo '::error::Invalid workflow tree identity.'; exit 1; }
release_tag="${REQUESTED_TAG:-}"
[[ "$release_tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || { echo '::error::Expected a canonical vMAJOR.MINOR.PATCH tag.'; exit 1; }
release_sha="$(git rev-parse "refs/tags/$release_tag^{commit}")"
if [[ -n "${EXPECTED_SOURCE_SHA:-}" ]]; then
  [[ "$EXPECTED_SOURCE_SHA" =~ ^[0-9a-f]{40}$ && "$release_sha" == "$EXPECTED_SOURCE_SHA" ]] || {
    echo '::error::Release tag differs from the reserved source commit.'; exit 1;
  }
fi
# Historical source is not admitted until the complete trusted
# build, scan and signing policy is migrated and verified.
[[ "$release_sha" == "$workflow_sha" ]] || { echo '::error::Historical release source is not yet admitted.'; exit 1; }
release_tree="$(git rev-parse --verify "$release_sha^{tree}")"
[[ "$release_tree" =~ ^[0-9a-f]{40}$ ]] || { echo '::error::Invalid release tree identity.'; exit 1; }
checkout_status="$(git status --porcelain --untracked-files=all --ignore-submodules=none)"
[[ -z "$checkout_status" ]] || { echo '::error::Release admission checkout is not clean.'; exit 1; }
printf 'release_tag=%s\nrelease_sha=%s\nrelease_tree=%s\nworkflow_sha=%s\nworkflow_tree=%s\n' "$release_tag" "$release_sha" "$release_tree" "$workflow_sha" "$workflow_tree" >> "$GITHUB_OUTPUT"
