# Release management opt-in

## Reason

The Release management workflow ran on every push to `main` and failed when the optional `RELEASE_PLEASE_TOKEN` credential was not provisioned. This made an inactive release capability leave a failing workflow on ordinary product changes.

## Changes

- Added a policy job that is skipped before runner allocation when the repository-level `RELEASE_MANAGEMENT_ENABLED` variable is unset.
- When the variable is present, validate it with case-sensitive Bash matching: exact `true` enables Release Please, exact `false` disables it, and every other value fails closed.
- Gate the privileged manager on the validated output. Move the concurrency group to that manager job so disabled policy runs do not occupy the release lock.
- Preserve the credential preflight: an enabled release manager fails before invoking Release Please if the `release-management` Environment does not provide `RELEASE_PLEASE_TOKEN`.
- Document the repository variable and Environment secret in `deploy/README.md`.

## Security impact

- No release privileges are exercised unless the repository owner explicitly enables the release process.
- Invalid opt-in values cannot activate Release Please through GitHub Actions' case-insensitive expression comparison.
- Missing credentials remain a hard failure after explicit opt-in.
- The workflow does not substitute `GITHUB_TOKEN`, which does not generally trigger follow-on workflow runs for events it creates.
- No secrets, production configuration, release artifacts, or deployment state were changed.

## Verification

- Exact opt-in and credential shell paths are covered by regression tests in `scripts/tests/test_release_automation.py`.
- GitHub CI and Security are running against PR #193's final head; final results must be recorded here before merge.
- No production release or deployment has been performed.
