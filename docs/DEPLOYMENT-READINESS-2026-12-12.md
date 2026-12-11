# HyperCord deployment readiness snapshot — 2026-12-12

## Scope

Read-only GitHub configuration and artifact inventory, plus local disposable infrastructure tests. No VPS was contacted, no secret values were accessed, no GitHub artifact/package was deleted, and no deployment was dispatched. The local SSH configuration has no HyperCord host alias and no local `/etc/hypercord` deployment state was found.

## GitHub Environments

All nine environments referenced by the current workflows now exist:

| Environment | Protection | Branch/tag policy |
|---|---|---|
| `development` | Required reviewer set `Forexpuk`, `nexxrt`; self-review disabled; administrator bypass disabled | Protected branches only (`main`) |
| `staging` | Same as development | Protected branches only (`main`) |
| `production-promotion` | Same as development | Protected branches only (`main`) |
| `production` | Same reviewer and bypass controls | Tag `v*` only (production SSH smoke) |
| `release-publication` | Same reviewer and bypass controls | Protected branches only (`main`) |
| `android-signing` | Same reviewer and bypass controls | Protected branches only (`main`) |
| `windows-signing` | Same reviewer and bypass controls | Protected branches only (`main`) |
| `release-management` | No manual reviewer gate; administrator bypass disabled | Protected branches only (`main`) |
| `release-candidate` | No manual reviewer gate; administrator bypass disabled | Protected branches only (`main`) |

GitHub API readback confirmed the reviewers, `prevent_self_review=true`, `can_admins_bypass=false`, and deployment branch policies. `main` is protected by the repository ruleset. The `production` environment has a custom tag policy restricted to `v*`.

## Credentials and activation

At inventory time the repository had no Actions repository secrets, no repository variables, and zero secrets in every environment. The following required values are therefore still missing:

- `development` and `staging` each need their own `NONPROD_SSH_HOST`, `NONPROD_SSH_PRIVATE_KEY`, `NONPROD_SSH_KNOWN_HOSTS`, `NONPROD_APPROVAL_ID`, and `NONPROD_EXPECTED_PREVIOUS`.
- `production-promotion` needs `PROD_PROMOTION_HOST`, `PROD_PROMOTION_SSH_KEY`, `PROD_PROMOTION_KNOWN_HOSTS`, `PROD_LEASE_ID`, `PROD_EXPECTED_PREVIOUS`, and `PROD_APPROVAL_SHA256`.
- `production` smoke needs `PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_SSH_PRIVATE_KEY`, and `PRODUCTION_SSH_KNOWN_HOSTS`.
- `release-management` needs `RELEASE_MANAGEMENT_TOKEN`; `release-candidate` needs the separately scoped `RELEASE_DRAFT_READ_TOKEN`; `release-publication` needs `RELEASE_PUBLICATION_TOKEN`.

The current `main` workflow still expects `RELEASE_PLEASE_TOKEN`; PR #161 replaces that with `RELEASE_MANAGEMENT_TOKEN`. Do not provision both. After the new workflow is merged, provision only the new scoped credential, revoke the legacy one and audit historic workflow reruns. Repository activation variables `NONPRODUCTION_DEPLOY_ENABLED`, `PRODUCTION_PROMOTION_ENABLED`, `RELEASE_PUBLICATION_ENABLED`, and legacy `AUTO_DEPLOY_ENABLED` are all absent. Keep deployment and publication disabled until the host installation and acceptance gates pass. Do not store deployment keys at repository or organization scope.

## GitHub Actions artifact inventory

Read-only API snapshot at `2026-12-11T22:09:15Z`:

- 4,795 retained Actions artifacts.
- 30,870,220,173 bytes total (28.75 GiB).
- All 4,795 reported `expired=false` at snapshot time.
- Existing workflow retention windows are 2, 7, 14 and 30 days. GitHub platform expiry is still active; this change does not disable it.
- No artifact deletion or retention-setting mutation was performed.

GHCR package-version enumeration was unavailable because the authenticated token lacks `read:packages`. No GHCR mutation was attempted. No live DEV/STAGE/PROD host or remote backup/lease/evidence inventory was available; no live host was contacted.

## Automated deletion status

The deployment script no longer age-prunes local backups. The deployment scripts contain no backup `find -delete`, `docker image prune`, `restic forget/prune`, or lease/evidence deletion command. The backup retention window is intentionally undefined; monitor disk capacity and do not manually delete archives until a separately reviewed retention and recovery policy exists.

This statement does **not** apply to GitHub Actions artifact TTLs: their configured `retention-days` continue to expire artifacts automatically. Long-term archival requires a separate approved storage policy.

## Local verification

- Nonproduction Python suite: 95/95 PASS, including lease archival and stale-temp crash recovery.
- Deployment backup-retention and rollback shell test: PASS.
- Caddy hardening, Coturn transport, encrypted backup/restore, TURN migration/rotation and real Compose rotation E2E: PASS.
- Actual SSH forced-command/sudo boundary E2E in a disposable container: PASS.
- Focused real Docker STAGE lease/review E2E: PASS; exact revoked lease bytes, history modes, old evidence association, restart invalidation and replacement verified.
- ShellCheck 0.10.0, shell syntax and `git diff --check`: PASS.
- Full production promotion local E2E: PASS in the disposable Docker lab, including signed STAGE/PROD approvals, refusal paths, backup recovery, isolated archive restores, immutable running image, three-contour isolation and failed-candidate fencing. It used a local immutable image ID and synthetic data; it did not contact a VPS or publish to GHCR. Hosted CI/Security must still run on the exact final PR head.

## Remaining gates

1. Provide the actual VPS provider/endpoint and independently pinned host keys; measure CPU, RAM, disk, filesystem, Docker and network capacity.
2. Install separate DEV/STAGE root-owned host configuration and provision their environment-scoped credentials/approval records.
3. Provision PROD promotion and release credentials with minimum required scopes.
4. Obtain exact-head hosted CI and Security success and independent review.
5. Deploy DEV, then STAGE; complete signed acceptance, recovery, load, media and browser checks.
6. Only then enable separately approved production promotion and release publication.
