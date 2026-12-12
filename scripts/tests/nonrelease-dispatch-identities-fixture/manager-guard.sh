set -euo pipefail
[[ "$GITHUB_REPOSITORY" == Forexpuk/hypercord && "$GITHUB_REF" == refs/heads/test/provenance-fixture-20261212 && "$GITHUB_WORKFLOW_REF" == Forexpuk/hypercord/.github/workflows/release-dispatch-identities-fixture.yml@refs/heads/test/provenance-fixture-20261212 ]] || { echo '::error::Release management must run against canonical main.'; exit 1; }
[[ "$GITHUB_EVENT_NAME" == push || "$GITHUB_EVENT_NAME" == workflow_dispatch ]] || { echo '::error::Unexpected release management event.'; exit 1; }
[[ "$GITHUB_WORKFLOW_SHA" =~ ^[0-9a-f]{40}$ && "$GITHUB_WORKFLOW_SHA" == "$GITHUB_SHA" && "$(git rev-parse HEAD)" == "$GITHUB_WORKFLOW_SHA" ]] || { echo '::error::Release management checkout differs from its trusted workflow commit.'; exit 1; }
checkout_status="$(git status --porcelain --untracked-files=all --ignore-submodules=none)"
[[ -z "$checkout_status" ]] || { echo '::error::Release management policy checkout is not clean.'; exit 1; }
