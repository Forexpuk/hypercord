# GitHub repository governance

**Repository:** public `nexxrt/safkjkgfasgfkdjalkaffa` (HyperCord).
**Last verified:** 2026-11-29.

## Current platform and access state

- The GitHub repository API reports `visibility=public` and `private=false`.
- GitHub Free supports branch protection and GitHub Environments for public repositories; the previous private-repository plan limitation no longer applies.
- The connected browser/PAT identity is `Forexpuk`. GitHub reports `permission=write`; Settings → Options explicitly says this identity cannot access repository options. It is not a repository administrator.
- Branch protection/ruleset configuration has **not** been verified by an administrator in this session. Until an administrator confirms an active rule in Settings, treat `main` as **unprotected**. Green CI results and local hooks do not provide server-side enforcement.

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

## Environments and secrets

For this public repository, configure `release`, `android-signing` and `production` GitHub Environments. Restrict release jobs to version tags (`v*`), require an authorized reviewer for signing/production where appropriate, and store signing/deployment secrets only in their respective Environments. Do not put these secrets in repository-wide variables or files.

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
