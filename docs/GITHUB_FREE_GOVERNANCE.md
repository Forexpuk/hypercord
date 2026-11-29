# GitHub repository governance

**Repository:** public `nexxrt/safkjkgfasgfkdjalkaffa` (HyperCord).
**Last verified:** 2026-11-29.

## Current platform and access state

- The GitHub repository API reports `visibility=public` and `private=false`.
- GitHub Free supports branch protection and GitHub Environments for public repositories; the previous private-repository plan limitation no longer applies.
- The connected browser/PAT identity is `Forexpuk`. GitHub reports `permission=write`; Settings → Options explicitly says this identity cannot access repository options. It is not a repository administrator.
- The GitHub API returned HTTP 404 for `GET /branches/main/protection` and an empty list for repository rulesets on 2026-11-29. `main` is therefore **confirmed unprotected** at this snapshot. Green CI results and local hooks do not provide server-side enforcement.
- The repository Environments API returned `total_count=0`; `release`, `android-signing` and `production` are not currently configured. The release workflow will not have its required signing/deployment secrets until an administrator creates and configures the corresponding Environments.
- The Actions permissions endpoints returned HTTP 403 to this identity. The **Allow GitHub Actions to create and approve pull requests** setting and default workflow-token permissions remain unverified; an administrator must inspect them.

## Required `main` protection

A repository administrator should configure a classic branch-protection rule for `main` (or an equivalent ruleset) with:

1. Require a pull request before merging.
2. Require `CI / quality-gate` and `Security / security-gate`.
3. Require branches to be up to date before merging.
4. Require conversation resolution.
5. Block force pushes and branch deletion.
6. Enforce the rule for administrators; do not add bypass actors.
7. Require one approval when an independent maintainer is available. For a single-maintainer workflow, zero approvals is acceptable only if PRs and both required checks remain mandatory.

Also enable **Require actions to be pinned to a full-length commit SHA** under Settings → Actions → General. Current workflow references are SHA-pinned, but the repository-level enforcement setting has not been verified.

For automated SemVer releases, additionally:

1. Enable **Allow GitHub Actions to create and approve pull requests** so Release Please can create/update its Release PR using the scoped `GITHUB_TOKEN`.
2. Create a `v*` tag ruleset that allows new tag creation but blocks updates and deletion. Do not block the first tag creation by GitHub Actions.
3. Create the `android-signing` and `release` Environments. Put the existing Android signing secrets only in `android-signing`; configure appropriate reviewers/protection on `release`.
4. Keep `production` separate and disabled until the server has been migrated to the immutable-digest deployment flow and its SSH secrets are configured.

## Environments, release automation and secrets

For this public repository, configure `android-signing` and `production` GitHub Environments (and `release` if a future release job explicitly references it). Restrict signing/deployment jobs to the intended refs, require an authorized reviewer where appropriate, and store signing/deployment secrets only in their respective Environments. Do not put these secrets in repository-wide variables or files.

The automated SemVer release manager uses Release Please with the scoped `GITHUB_TOKEN` to create/update the single Release PR. A repository administrator must enable **Allow GitHub Actions to create and approve pull requests** under Settings → Actions → General. Without this setting, the action cannot open the Release PR and the manager fails closed; no long-lived PAT should be added to Actions as a workaround.

Create a tag ruleset for `v*` that allows new tag creation by GitHub Actions but blocks updates and deletion. Release Please creates the initial immutable version tag; the release workflow refuses to publish without the matching draft Release Please release. The GHCR publisher scans the candidate digest on both architectures before promoting that exact digest to the version and commit tags, and refuses to move an existing tag.

The repository owner must also verify the existing `android-signing` Environment has the release keystore/password/alias secrets required by `release.yml`. A local Debug APK is not a substitute for a signed production Release APK.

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
6. If GitHub settings cannot be inspected because the connected identity lacks Admin access, state that protection is unverified and ask a repository administrator to configure it.
