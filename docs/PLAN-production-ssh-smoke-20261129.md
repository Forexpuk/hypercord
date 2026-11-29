# Production SSH smoke-gate readiness — 2026-11-29

## Original request

Move the restricted GitHub Actions → VPS SSH smoke test out of the branch-dispatched CI workflow and into the release workflow, because the `production` Environment accepts only `v*` tags. Verify the SSH path without deploying or changing production state. Keep the VPS as deployment-only infrastructure; do not install a runner there or elsewhere as a self-hosted runner.

## Scope and acceptance criteria

- [x] Inspect the active `production` Environment policy: only `v*` tags are allowed.
- [x] Verify that the four production secret names exist without reading or logging their values.
- [x] Remove the unusable branch-scoped production smoke job from `ci.yml`.
- [x] Add a shared composite SSH smoke action and a manual `production-smoke.yml` workflow, dispatchable only against an existing canonical `v*` tag already on `main`.
- [x] Add a release preflight job that repeats the shared smoke action only when `AUTO_DEPLOY_ENABLED=true`, dependent on successful release-tag validation, CI and Security.
- [x] Verify the dedicated ED25519 fingerprint and pinned host key before SSH.
- [x] Probe the forced command with a syntactically valid synthetic digest and empty stdin; require the exact missing-token rejection and exit status 1.
- [x] Make the real production deployment job depend on the smoke job.
- [x] Add a regression proving an empty-token deployment request exits before Docker, lock creation, backup or image changes.
- [x] Keep `AUTO_DEPLOY_ENABLED` absent; no production rollout is enabled by this change.
- [ ] Observe the smoke job pass on a valid Release Please `v*` tag. No version tags currently exist, so this GitHub-hosted, Environment-authorized E2E check cannot yet be run without creating an invalid or artificial release tag.

## Verified GitHub configuration

- Repository: `nexxrt/safkjkgfasgfkdjalkaffa`.
- `production` Environment deployment policy: `v*` tags only.
- Production secret names present: `PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_SSH_PRIVATE_KEY`, `PRODUCTION_SSH_KNOWN_HOSTS`. Secret values were not read.
- Repository Actions variables: none; in particular, `AUTO_DEPLOY_ENABLED` is absent.
- No self-hosted runner is introduced. All workflow jobs continue to use GitHub-hosted `ubuntu-latest`.

## Implementation

- `.github/workflows/ci.yml`: remove branch-dispatched production smoke job.
- `.github/actions/production-ssh-smoke/action.yml`: shared no-token SSH probe.
- `.github/workflows/production-smoke.yml`: manual, tag-only smoke workflow that works while auto-deploy remains disabled.
- `.github/workflows/release.yml`: repeat the shared smoke action only when auto-deploy is enabled; gate `deploy-production` on its success.
- `deploy/production-ssh-smoke.sh`: perform the pinned-key/host-key forced-command probe with empty stdin.
- `deploy/tests/remote-deploy.test.sh`: prove that an empty stdin is rejected before any Docker or production data operation.
- `scripts/tests/test_release_automation.py`: assert tag scope, environment, secret binding, no-token probe and deployment dependency.
- `deploy/README.md`, `docs/CI_CD.md`, `docs/GITHUB_FREE_GOVERNANCE.md`: document actual configuration and release behavior.

## Verification

- `actionlint -color .github/workflows/*.yml` — passed.
- `python3 -m unittest scripts.tests.test_release_automation -v` — 12/12 passed.
- `python3 -m unittest discover -s scripts/tests -v` — 56/56 passed.
- `bash deploy/tests/remote-deploy.test.sh` — passed, including the new empty-stdin preflight assertion.
- `bash -n deploy/remote-deploy.sh deploy/production-ssh-smoke.sh deploy/tests/remote-deploy.test.sh` — passed.
- Digest-pinned ShellCheck image `koalaman/shellcheck@sha256:2097951f02e735b613f4a34de20c40f937a6c8f18ecb170612c88c34517221fb` — passed for all three deployment scripts.
- `git diff --check` — passed.
- The GitHub-hosted production SSH E2E has not run: there are no existing `v*` tags and the production Environment intentionally rejects branch refs. Do not create an artificial release tag to bypass that policy.
- `AUTO_DEPLOY_ENABLED` remains absent; no real deployment was attempted.

Pre-change Git bundle: `/home/deadbabe/Dev/backups/HyperCord/pr24-before-tag-smoke-20261129T202017Z.bundle`

SHA-256: `4450823b0a12100e03346f0cf7a48fbe741b17700200d45ec7ac90e415f05d18`

Do not mark the production SSH E2E criterion complete until the job runs against a valid Release Please tag.

## Next action

After PR #24 is merged and Release Please produces the first valid `v*` tag, manually dispatch `production-smoke.yml` against that exact tag while `AUTO_DEPLOY_ENABLED` remains absent. Inspect `Production / Restricted SSH smoke test`. Only after it passes should the owner consider setting the repository-level `AUTO_DEPLOY_ENABLED=true`; this task does not authorize or perform that setting change or a production rollout.
