# Release management opt-in

## Reason

The Release management workflow previously ran on every push to `main` and failed when the optional `RELEASE_PLEASE_TOKEN` credential was not provisioned. The initial variables-based opt-in proposal was also rejected during review because organization-level Actions variables can be inherited by repositories, and a manager already queued on a concurrency lock could survive a later opt-out.

## Changes

- Replaced the inherited Actions-variable toggle with a repository-tracked marker at `.github/release-management.enabled`. Absence disables release management; exact lowercase `true` enables it; exact lowercase `false` disables it; malformed content and symlinks fail closed.
- Keep the marker policy job limited to `contents: read`. It intentionally runs as a small job on canonical pushes to inspect the tracked file, but does not take the release lock or receive release write permissions.
- Restrict the policy and manager jobs to the canonical upstream repository `Forexpuk/hypercord`; forks do not run the publisher.
- Added a repository-local marker validation script and regression tests for absent, enabled, disabled, malformed, symlinked, and missing-credential cases.
- Revalidate the marker from the current `main` after the manager acquires its concurrency lock and immediately before Release Please. If the marker was removed or disabled while queued, all release actions are skipped.
- Keep the hard credential preflight: an enabled manager fails before Release Please if the `release-management` Environment does not provide `RELEASE_PLEASE_TOKEN`.
- Scope concurrency to the active manager job and document the marker and secret in `deploy/README.md`.

## Security impact

- No organization-level variable or secret can implicitly enable this repository's release publisher.
- Forks cannot run the publisher.
- A queued release manager re-reads the current marker after acquiring the lock, so a prior opt-in output is not sufficient after opt-out.
- Missing credentials and invalid marker contents fail closed.
- The workflow does not substitute `GITHUB_TOKEN`, which does not generally trigger follow-on workflow runs for events it creates.
- No secrets, production configuration, release artifacts, or deployment state were changed.

## Verification

- Regression tests execute the marker-validation shell script and the credential guard.
- Final CI and Security outcomes must be recorded here before merge.
- No production release or deployment has been performed.
