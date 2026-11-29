# GitHub repository governance

**Repository:** public `nexxrt/safkjkgfasgfkdjalkaffa` (HyperCord).
**Last verified:** 2026-11-29.

## Applied repository controls

The repository owner authenticated as `nexxrt`; the GitHub API confirmed `admin=true`. The following settings were applied and read back successfully through the GitHub API. The PAT itself was not modified.

- Active branch ruleset `main-protection` (ID `28334201`) targets only `refs/heads/main`.
  - Squash merge only; zero required approvals and no required reviewers; stale approvals are dismissed on new commits if present; conversation resolution is required.
  - Required checks: `CI / quality-gate` and `Security / security-gate`, restricted to the GitHub Actions integration (`integration_id=15368`).
  - Branch must be up to date before merging.
  - Force pushes and branch deletion are blocked.
  - No bypass actors are configured.
- Active tag ruleset `immutable-version-tags` (ID `28334202`) targets `refs/tags/v*`.
  - Tag creation remains allowed for the first publication of each version.
  - Existing version tags cannot be updated or deleted.
  - No bypass actors are configured.
- Actions workflow permissions: default `GITHUB_TOKEN` permissions remain read-only; **Allow GitHub Actions to create and approve pull requests** is enabled for Release Please.
- Actions policy: all actions are allowed, and full-length commit SHA pinning is required.
- Environments `android-signing`, `release` and `production` exist. Each is restricted to deployment tags matching `v*`.
- A separate `release-management` Environment is restricted to the `main` branch and holds the `RELEASE_PLEASE_TOKEN` secret for Release Please only.
- Repository variable `AUTO_DEPLOY_ENABLED` is absent, so the optional production deployment job remains disabled.

The ruleset and settings were re-verified on 2026-11-29. Effective branch rules for `main` include both required status checks, zero required approvals, conversation resolution, non-fast-forward protection and deletion protection.

## Remaining release prerequisite: Android signing

The `release-management` Environment has the `RELEASE_PLEASE_TOKEN` secret for automatic Release PR workflow runs. The `android-signing` Environment currently has no secrets, so a production Android release cannot complete yet. The workflow requires these four Environment secrets:

1. `ANDROID_KEYSTORE_BASE64` — base64-encoded production JKS/PKCS12 keystore.
2. `ANDROID_KEYSTORE_PASSWORD` — keystore password.
3. `ANDROID_KEY_ALIAS` — signing key alias.
4. `ANDROID_KEY_PASSWORD` — signing key password.

Use the existing production signing key if the app has ever been distributed. Do not replace a previously used signing identity: losing or changing it can prevent users from installing future updates. If no production key exists and no signed build has been distributed, create one once, preserve a secure offline backup, and store its four values only in the `android-signing` Environment. Do not put signing material in the repository or repository-wide secrets.

The `release` Environment needs no secrets. The `production` Environment lists all four SSH secret names (`PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_SSH_PRIVATE_KEY`, `PRODUCTION_SSH_KNOWN_HOSTS`). The manual `production-smoke.yml` workflow validates them with a no-token SSH probe on a valid `v*` tag; `release.yml` repeats the probe before an actual rollout if auto-deploy is enabled. The repository variable `AUTO_DEPLOY_ENABLED` remains absent, so neither smoke workflow can trigger a production rollout. Do not enable automatic deployment until the smoke test succeeds and the owner explicitly authorizes the first rollout.

## Release workflow behavior

The automated SemVer release manager uses `RELEASE_PLEASE_TOKEN` from the `release-management` Environment, restricted to the `main` branch, only in the pinned Release Please action to create/update one reviewed Release PR. Prefer a GitHub App installation token or a fine-grained token restricted to this repository with contents, pull requests and issues write access. The repository setting allowing Actions to create PRs remains enabled. Because the configured token is not `GITHUB_TOKEN`, GitHub starts the PR workflows without maintainer approval. GitHub does not count job checks from `workflow_dispatch` runs as required PR checks, so the manager validates the exact CI and Security dispatch runs (workflow, event, branch, head SHA, overall result and aggregate job) and publishes the two required commit-status contexts on that SHA with the scoped `GITHUB_TOKEN`. The contexts remain restricted to the GitHub Actions integration in `main-protection`; pending is published before the runs, then each context is finalized as success or failure from its own exact-SHA aggregate result. The returned status is validated by context, state, target URL and the `github-actions[bot]` creator. After the Release PR is merged, the manager creates the draft release/tag, explicitly dispatches `release.yml`, and waits for that run.

The GHCR publisher targets `ghcr.io/nexxrt/hypercord`, matching the personal repository owner so the repository-scoped `GITHUB_TOKEN` can create and publish the package. The package does not exist yet; the first successful release will create it. The image carries `org.opencontainers.image.source=https://github.com/nexxrt/safkjkgfasgfkdjalkaffa` to link it to the source repository. The publisher scans a unique candidate digest on both architectures before promoting that same digest to version and commit tags, and refuses to move existing immutable tags. The `v*` Git tag ruleset allows new tag creation but blocks updates/deletion.

## Best-effort local guard

The repository includes `.githooks/pre-push`, which blocks accidental local pushes targeting `refs/heads/main`. Activate it in a clone with:

```sh
git config core.hooksPath .githooks
```

The active multi-worktree checkout has this configured in the repository's common Git hooks directory, so the main and feature worktrees share the same guard. A normal single-worktree clone can enable the tracked hook with the command above. The hook is tested by `scripts/tests/test_pre_push_hook.sh`.

This is only an accidental-push guard. It can be bypassed, does not apply to other clones unless configured, and does not block writes made through GitHub's web UI/API. It is not equivalent to branch protection.

## Merge policy

1. Work only on a feature/fix branch; never develop directly on `main`.
2. Require a PR for every merge and inspect the exact head SHA and diff.
3. Require both hosted quality gates to pass on the exact PR head.
4. Do not merge if a required check fails, is skipped or is missing.
5. Do not bypass checks or merge unverified Dependabot upgrades merely to reduce the PR count.
