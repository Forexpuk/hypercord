# HyperCord deployment readiness snapshot — 2026-12-12

## Scope

GitHub configuration and artifact inventory, local disposable infrastructure tests, and a read-only SSH inspection of the existing production VPS. The deployment branch policies for `development`, `staging`, `production-promotion`, and `release-publication` were changed from **Protected branches only** to **Selected branches and tags** with exactly one `main` branch rule, matching the fail-closed candidate verifier. No secret values were accessed, no GitHub artifact/package was deleted, no workflow or deployment was dispatched, and no production configuration or data was changed. The VPS endpoint and pinned host identity were verified from the operator's existing SSH configuration; public IP and key fingerprints are intentionally omitted from this repository.

## GitHub Environments

All nine environments referenced by the current workflows now exist:

| Environment | Protection | Branch/tag policy |
|---|---|---|
| `development` | Required reviewer set `Forexpuk`, `nexxrt`; self-review disabled; administrator bypass disabled | Selected branches and tags: exactly `main` |
| `staging` | Same as development | Selected branches and tags: exactly `main` |
| `production-promotion` | Same as development | Selected branches and tags: exactly `main` |
| `production` | Same reviewer and bypass controls | Tag `v*` only (production SSH smoke) |
| `release-publication` | Same reviewer and bypass controls | Selected branches and tags: exactly `main` |
| `android-signing` | Same reviewer and bypass controls | Protected branches only (`main`) |
| `windows-signing` | Same reviewer and bypass controls | Protected branches only (`main`) |
| `release-management` | No manual reviewer gate; administrator bypass disabled | Protected branches only (`main`) |
| `release-candidate` | No manual reviewer gate; administrator bypass disabled | Protected branches only (`main`) |

GitHub API readback confirmed the reviewers, `prevent_self_review=true`, `can_admins_bypass=false`, and exact branch policies for all four deployment/publication Environments. The repository `main-protection` ruleset is active. The live `candidate_evidence.py environment` check passed independently for `development`, `staging`, `production-promotion`, and `release-publication`. The `production` environment has a separate custom tag policy restricted to `v*`.

## Credentials and activation

The initial inventory found no Actions secrets or variables. The latest metadata-only readback confirmed that two scoped release secrets now exist and repository activation variables remain absent. The following deployment credentials and release gates still require attention:

- `development` and `staging` each need their own `NONPROD_SSH_HOST`, `NONPROD_SSH_PRIVATE_KEY`, `NONPROD_SSH_KNOWN_HOSTS`, `NONPROD_APPROVAL_ID`, and `NONPROD_EXPECTED_PREVIOUS`.
- `production-promotion` needs `PROD_PROMOTION_HOST`, `PROD_PROMOTION_SSH_KEY`, `PROD_PROMOTION_KNOWN_HOSTS`, `PROD_LEASE_ID`, `PROD_EXPECTED_PREVIOUS`, and `PROD_APPROVAL_SHA256`.
- `production` smoke needs `PRODUCTION_HOST`, `PRODUCTION_USER`, `PRODUCTION_SSH_PRIVATE_KEY`, and `PRODUCTION_SSH_KNOWN_HOSTS`.
- `RELEASE_MANAGEMENT_TOKEN` in `release-management` and `RELEASE_DRAFT_READ_TOKEN` in `release-candidate` are present by metadata readback, not functionally verified. The explicit `RELEASE_MANAGEMENT_ENABLED` variable is absent. `RELEASE_PUBLICATION_TOKEN` in `release-publication` remains absent.

The current `main` workflow still expects `RELEASE_PLEASE_TOKEN`; PR #161 replaces that with `RELEASE_MANAGEMENT_TOKEN` and adds the explicit `RELEASE_MANAGEMENT_ENABLED` activation gate. Do not provision both. After the new workflow is merged, verify the new scoped credential, audit historic workflow reruns and revoke any legacy credential that still exists. Repository activation variables `NONPRODUCTION_DEPLOY_ENABLED`, `PRODUCTION_PROMOTION_ENABLED`, `RELEASE_PUBLICATION_ENABLED`, `RELEASE_MANAGEMENT_ENABLED`, and legacy `AUTO_DEPLOY_ENABLED` are all absent. Keep deployment and publication disabled until the host installation and acceptance gates pass. Do not store deployment keys at repository or organization scope.

## GitHub Actions artifact inventory

Read-only API snapshot at `2026-12-11T22:09:15Z`:

- 4,795 retained Actions artifacts.
- 30,870,220,173 bytes total (28.75 GiB).
- All 4,795 reported `expired=false` at snapshot time.
- Existing workflow retention windows are 2, 7, 14 and 30 days. GitHub platform expiry is still active; this change does not disable it.
- No artifact deletion or retention-setting mutation was performed.

GHCR package-version enumeration was unavailable because the authenticated token lacks `read:packages`. No GHCR mutation was attempted. The existing production VPS endpoint and pinned SSH host identity are known; a read-only SSH inspection confirmed the guest resource profile already recorded in `security/infrastructure-as-code.md`. Privileged container, backup, volume, network and evidence inventories remain incomplete. No deployment was dispatched and no production configuration or data was changed. Host identifiers, access-control details and operational diagnostics are intentionally omitted from this public repository.

## Existing VPS readiness and blockers

- The observed host capacity matches the provider's published entry-level 1-vCPU / 2-GB / 25-GB VDS class. It is not yet accepted as capacity for three isolated contours plus shared ingress/media, backups, logs and reserved headroom. The owner chose to retain the existing tier and measure capacity with explicit DEV/STAGE limits and PROD priority. A larger tier remains a contingency only if measured headroom or acceptance fails.
- Public network registration and the matching resource profile indicate Hosting-VDS, but the exact customer service ID and supported provider API are still unconfirmed. The current `infra/terraform/inventory` module validates logical contour identity and resource budgets only; it does not provision or resize a VPS. Do not configure a Selectel Terraform provider based only on BGP origin ASN.
- Privileged container and host-state inspection, backup verification and reconciliation of the existing production deployment remain incomplete. The existing STAGE deployment has not yet been verified against the required independent application/database model. Do not deploy or promote until these acceptance gates pass.
- No production configuration, containers, volumes, secrets, firewall rules or data were modified during this inspection.
- The installed production Caddyfile at `/opt/hypercord/deploy/Caddyfile` (SHA-256 `4a53188681caf1c33199f9d1bb76c30116f7e4499445c44f50d50bb97186323b`) contains three site blocks: the production `{$DOMAIN}` site proxying to `server:8080`, an existing `gazenwagen.nexxrt.com` site with static root `/srv/gazenwagen-staging/web`, API route to `server:8080`, and `X-Robots-Tag: noindex, nofollow`, backend matcher paths `/api/*`, `/ws`, `/mcp`, `/healthz` and `/captcha`, plus the SPA `try_files`/`file_server` fallback; and an existing `orch.nexxrt.com` site with backend matcher paths `/api/*`, `/health/*` and `/metrics`, API proxy to `hyper-orch-api:8080`, and web proxy to `hyper-orch-web:80`. Existing HSTS headers and proxy flush settings are also preserved. The ingress renderer now accepts this exact baseline via a dedicated fail-closed adapter that preserves the `gazenwagen` and `orch` site blocks, injects the header stripping import into each, and appends them to the generated configuration. **This adapter has not been applied to the live VPS**; the live Caddyfile remains unchanged. At 2026-12-12 16:01 UTC, Cloudflare `1.1.1.1`, Google `8.8.8.8`, and the VPS resolver all returned the same A record for both `dev.hc.nexxrt.com` and `stage.hc.nexxrt.com` (TTL approximately 3,580 seconds). HTTP requests to both names return Caddy's `308` redirect to HTTPS, but TLS handshakes fail with `tlsv1 alert internal error`. In contrast, `hc.nexxrt.com` and `orch.nexxrt.com` return HTTP/2 `200` with TLS 1.3 and valid certificate verification. This is consistent with the unchanged live Caddyfile: it has no DEV/STAGE site blocks and the reviewed ingress overlay has not been installed. No host configuration was modified.

An unprivileged SSH inspection confirms the VPS remains at 1 vCPU, 1,967 MiB RAM and 7.2 GiB free on the root filesystem. The system-level isolated-backup verification unit is failed with exit status 1; the reason is not visible to the unprivileged account. The Docker socket denies `hcadmin`, and the configured local Secret Service helper reports that no sudo credential is stored. Root-only Docker, backup, filesystem and journal evidence therefore remains unavailable. Do not treat backup acceptance, current container inventory or recovery readiness as passed.

## Automated deletion status

The deployment script no longer age-prunes local backups. The deployment scripts contain no backup `find -delete`, `docker image prune`, `restic forget/prune`, or lease/evidence deletion command. The backup retention window is intentionally undefined; monitor disk capacity and do not manually delete archives until a separately reviewed retention and recovery policy exists.

This statement does **not** apply to GitHub Actions artifact TTLs: their configured `retention-days` continue to expire artifacts automatically. Long-term archival requires a separate approved storage policy.

## Local verification

- Nonproduction Python suite: **105/105 PASS**, including lease archival, stale-temp crash recovery, exact live-Caddy baseline handling, CRLF byte identity and GitHub Environment administrator-bypass rejection.
- Terraform 1.13.5 provider-free inventory checks: `fmt -check`, `init -backend=false`, `validate`, and `terraform test` all **PASS** (10/10 Terraform assertions). The Terraform import-plan Python suite: **8/8 PASS**; the real local import-plan E2E: **PASS**, including state lock contention, stale saved-plan rejection, import-only apply, exact state readback, no-op verification and denial of create/update/replace/destroy/move/targeted-plan/output changes. No provider credentials or live state were used.
- Deployment backup-retention and rollback shell test: PASS.
- Production rollout Docker E2E: **PASS** against the locally cached HyperCord CI image, including backup-image preflight failure, invalid backup directory refusal before downtime, backup execution failure recovery, signed STAGE/PROD approvals, archive restore and three-contour isolation.
- Nonproduction rollout Docker E2E: **PASS**, including real isolated backup restore, approval/lease denial, failed application fencing and independent contour state.
- Caddy hardening test: **PASS** (TLS 1.2/1.3, HTTP/2, security headers, read-only root filesystem, capabilities, CA persistence, reload, WebSocket upgrade and error handling).
- The ingress renderer was run against a read-only copy of the exact installed CRLF Caddyfile: the raw SHA-256 matched the reviewed baseline, Caddy validation with the pinned image passed, and both existing non-HyperCord site blocks were compared against the source after LF normalization; the only change in each was the intended `strip_server_fingerprint` import. No live file was written. The same generated-config syntax check is now part of `caddy-hardening.test.sh` and therefore hosted CI.
- Coturn transport, encrypted backup/restore, TURN migration/rotation and real Compose rotation E2E: PASS.
- Actual SSH forced-command/sudo boundary E2E in a disposable container: PASS.
- Focused real Docker STAGE lease/review E2E: PASS; exact revoked lease bytes, history modes, old evidence association, restart invalidation and replacement verified.
- ShellCheck 0.10.0, shell syntax and `git diff --check`: PASS.
- Full production promotion local E2E: PASS in the disposable Docker lab, including signed STAGE/PROD approvals, refusal paths, backup recovery, isolated archive restores, immutable running image, three-contour isolation and failed-candidate fencing. It used a local immutable image ID and synthetic data; it did not contact a VPS or publish to GHCR. Hosted CI/Security must still run on the exact final PR head.

## Remaining gates

1. Restore the authorized root-read-only inspection path without exposing a password: the pinned `hcadmin` SSH access works, but the configured local Secret Service helper currently has no stored sudo credential. Inspect Docker, filesystem mountpoints, root-only backup inventory and the failed backup-verification journal; diagnose and pass an isolated restore before deployment.
2. Measure actual guest capacity, backup/log growth and available headroom; perform bounded DEV/STAGE load acceptance with PROD priority. Resize only if measured constraints require it.
3. Confirm the provider service ID and supported API. Keep Terraform provider-free until that is proven; add Ansible for repeatable guest configuration and retain the current production configuration as the import baseline.
4. Reconcile the root-owned, locally modified production deployment tree without overwriting its changes; confirm existing Docker projects, volumes, ingress and current immutable production digest.
5. Provision the reviewed shared Caddy ingress overlay for DEV/STAGE, then obtain and verify their public TLS certificates and HTTPS/WebSocket critical endpoints. DNS resolution is now confirmed; TLS and live routing are not.
6. Provision separate DEV/STAGE root-owned configuration, restricted deploy identities, pinned known_hosts, independent approval records and environment-scoped secrets. Keep activation variables absent until the preceding host and DNS gates pass.
7. Obtain exact-head hosted CI/Security success and perform DEV, then STAGE acceptance, recovery, load, media and browser checks.
8. Only then enable separately approved production promotion and release publication.
