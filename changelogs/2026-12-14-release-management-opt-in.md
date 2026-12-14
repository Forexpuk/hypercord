# Release management opt-in

## Reason

The Release management workflow previously ran on every push to `main` and failed when the optional `RELEASE_PLEASE_TOKEN` credential was not provisioned. The initial variables-based opt-in proposal was rejected because organization-level Actions variables can be inherited by repositories, and a manager already queued on a concurrency lock could survive a later opt-out. Review also identified that manually dispatching the workflow from an untrusted branch could execute that branch's workflow definition with access to the release Environment.

## Changes

- Replaced the inherited Actions-variable toggle with a repository-tracked marker at `.github/release-management.enabled`. Absence disables release management; exact raw bytes for one LF-terminated lowercase `true` line enable it; exact raw bytes for one LF-terminated lowercase `false` line disable it. Malformed content, NUL bytes, extra newlines, symlinks, executable files, and non-regular Git object modes fail closed.
- Restrict the policy and manager jobs to canonical repository `Forexpuk/hypercord`; forks do not run the publisher.
- Remove `workflow_dispatch` from the Release management workflow. It runs only on pushes to `main`; manual retries use GitHub Actions' Re-run on an existing main-branch run.
- Keep the marker policy job limited to `contents: read`. It intentionally runs as a small job on canonical pushes to inspect the tracked file, but does not take the release lock or receive release write permissions.
- Revalidate the marker from the current `main` after the manager acquires its concurrency lock and immediately before Release Please. If the marker was removed or disabled while queued, all release actions are skipped.
- Keep the hard credential preflight: an enabled manager fails before Release Please if the `release-management` Environment does not provide `RELEASE_PLEASE_TOKEN`.
- Scope concurrency to the active manager job and document the marker and secret in `deploy/README.md`.

## Security impact

- No organization-level variable or secret can implicitly enable this repository's release publisher.
- Forks and branch-sourced manual workflow dispatches cannot run the publisher.
- A queued release manager re-reads the current marker after acquiring the lock, so a prior enabled output is not sufficient after opt-out.
- Git object mode and byte-for-byte marker checks prevent symlink, executable, NUL, and extra-newline ambiguities.
- Missing credentials and invalid marker contents fail closed.
- The workflow does not substitute `GITHUB_TOKEN`, which does not generally trigger follow-on workflow runs for events it creates.
- No secrets, production configuration, release artifacts, or deployment state were changed.

## Verification

- Regression tests execute the marker-validation shell script and the Git-tree marker resolver, including symlink/executable object modes and malformed raw bytes.
- Final CI and Security outcomes must be recorded here before merge.
- No production release or deployment has been performed.
