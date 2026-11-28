# GitHub governance under the $0 constraint

**Repository:** private `Pohek-LTD/HyperCord` organization repository.

## Verified platform limitation (2026-11-28)

The repository's Branches settings page has no classic branch-protection rules. The Rulesets settings page states that rulesets will not be enforced for this private repository unless the organization upgrades to GitHub Team/Enterprise. The project owner requires a fully free setup, so no paid upgrade is authorized.

Therefore `main` is **not server-side protected**. Do not describe it as protected, and do not rely on GitHub's merge button to enforce review or status checks. A required-check policy cannot be made authoritative on this repository under the current plan.

## Best-effort local guard

The repository includes `.githooks/pre-push`, which blocks local pushes targeting `refs/heads/main`.

Activate it in a clone with:

```sh
git config core.hooksPath .githooks
```

The active multi-worktree checkout has this configured in the repository's common Git hooks directory, so the main and feature worktrees share the same guard. A normal single-worktree clone can enable the tracked hook with the command above. The hook is tested by `scripts/tests/test_pre_push_hook.sh` and was also verified against a dry-run push from both worktrees.

This is only an accidental-push guard. It can be bypassed, does not apply to other clones unless configured, and does not block writes made through GitHub's web UI/API. It is not equivalent to branch protection.

## Merge policy while enforcement is unavailable

1. Work only on a feature/fix branch; never develop directly on `main`.
2. Require a PR for every merge and inspect the exact head SHA and diff.
3. Run the full relevant local test/security/build matrix against the exact PR head.
4. Do not merge if a required local gate fails, is skipped, or was not run.
5. Do not treat red GitHub checks caused by missing runners as successful. Record the specific platform blocker and preserve the PR unmerged until checks can run or the owner explicitly approves a documented local-only exception.
6. Do not bypass checks or merge unverified Dependabot upgrades merely to reduce the PR count.

## Re-evaluation

Revisit enforceable branch protection only if the repository becomes eligible under a free plan, or the owner explicitly authorizes a different repository visibility/hosting arrangement. No such change is authorized now.
