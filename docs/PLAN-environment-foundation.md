# HyperCord one-VPS environment foundation — task ledger

- **Branch:** `feature/nonproduction-environment-foundation`
- **PR:** [#161](https://github.com/Forexpuk/hypercord/pull/161)
- **Worktree:** `/data/Dev/chatgpt-mcp-worktrees/hypercord-env-promotion-20261211`
- **Updated:** 2026-12-12
- **Status:** Implementation is in the feature branch and local verification is complete. Exact-head hosted CI/Security is pending for the focused changes. The existing VPS has only been inspected read-only; deployment is not authorized by readiness evidence and remains disabled.

## Objective

Prepare one VPS for three logically isolated HyperCord contours: DEV, STAGE and PROD. Each contour must have its own application, database/storage, secrets, Docker project/network and resource budget. Shared ingress is controlled, not independently re-created by release jobs. Candidate promotion must preserve one immutable OCI digest from CI through DEV, STAGE and PROD. Terraform currently inventories and validates capacity/import admission only; it must not provision or mutate the provider account until the VPS service identity and supported provider API are confirmed.

## Non-negotiable invariants

- One VPS, three separate logical contours; never clone or copy the live PROD database into STAGE.
- DEV and STAGE use independent application data and secrets; no shared writable app volumes or application networks with PROD.
- Build once, test by immutable OCI digest, promote that same digest; do not rebuild between environments.
- Production promotion requires accepted STAGE evidence and a separate protected approval.
- Backups and rollback archives are retained; no automatic deletion is introduced without a separately approved retention/recovery policy.
- Never expose secret values in Git, public documentation, logs or CI artifacts.
- Do not modify the existing production VPS until capacity, backup recovery, deployment inventory, DNS, access and acceptance gates pass.

## Completed implementation in PR #161

- DEV/STAGE application-only Compose topology with independent projects, networks, volumes, environment-specific configuration and explicit CPU/memory/PID/logging limits.
- Candidate evidence binds the completed release run, attempt, source SHA, multi-architecture OCI digest and successful runtime acceptance. Deployment rechecks candidate identity and environment policy after approval.
- STAGE-gated PROD promotion uses the same accepted candidate digest, signed acceptance evidence, host-side locks, backup/rollback and independent production approval.
- Separate protected GitHub Environments and explicit activation variables keep deployment, promotion and publication disabled until credentials and host acceptance are ready.
- Provider-free Terraform inventory and import-only admission checks; no automatic provider selection, resource creation or apply path.
- Backup pruning disabled; lease history and review evidence are preserved with fail-closed archival and recovery checks.
- Read-only inspection of the existing VPS confirmed its current small resource class and the installed Caddyfile baseline. No host configuration, container, volume, secret, firewall rule or production data was changed.
- A dedicated renderer adapter now recognizes only the exact reviewed live Caddyfile byte hash, preserves the existing `gazenwagen` and `orch` site blocks, and adds only the fingerprint-header import to those blocks. CRLF input is hashed before newline normalization. The adapter has not been applied to the live host.
- `candidate_evidence.py` now rejects missing or enabled GitHub Environment administrator bypass for the four deployment environments it validates.

## Local verification — 2026-12-12

- `python3 -m unittest discover -s deploy/nonproduction/tests -v`: **99/99 PASS**.
- Terraform 1.13.5 provider-free inventory checks: `fmt -check`, `init -backend=false`, `validate`, and `terraform test`: **PASS**, 10/10 Terraform assertions.
- `python3 -m unittest discover -s infra/terraform/tests -p 'test_*.py' -v`: **8/8 PASS**.
- `python3 infra/terraform/tests/import-plan-e2e.py`: **PASS**, including real local state lock contention, stale plan rejection, import-only apply, exact state readback and no-op verification. No provider credentials or live state were used.
- `bash deploy/tests/caddy-hardening.test.sh`: **PASS**, including pinned-Caddy validation of the generated DEV/STAGE ingress file.
- Generated ingress from a read-only copy of the exact installed CRLF Caddyfile; raw baseline SHA-256 matched, pinned Caddy `validate` passed, and both preserved site blocks matched the source after LF normalization with only the intended header import added.
- `git diff --check`: **PASS**.
- Hosted CI/Security must be checked against the exact final feature-branch HEAD after these changes are committed and pushed. The immediately preceding branch HEAD `6c76af1` had CI run `48896288730` and Security run `48896222988` both succeed; those results do not cover the current uncommitted changes.

## Readiness blockers — do not bypass

1. Current VPS capacity is approximately 1 vCPU, 2 GB RAM and 25 GB disk. This is not accepted for three contours plus shared ingress/media, backups, logs and operating headroom. The planned minimum is 4 vCPU, 8 GB RAM and 90 GB disk; this is a planning target, not an order or completed resize.
2. The exact customer service ID and supported provider API remain unconfirmed. Keep Terraform provider-free; do not infer provider ownership from public routing data.
3. Privileged Docker, volume, network, backup and journal inspection remains incomplete. The available deployment account cannot perform passwordless sudo. Do not infer the contents or health of root-owned production state.
4. Backup verification and an isolated restore of the existing production data remain mandatory before deployment.
5. The existing STAGE deployment has not yet been verified against the required independent app/database model.
6. As of 2026-12-12 02:54 MSK, `dev.hc.nexxrt.com` and `stage.hc.nexxrt.com` return `NXDOMAIN` through public resolvers `1.1.1.1` and `8.8.8.8`; the VPS resolver also returns no result. The names need authoritative DNS records before TLS and cutover.
7. Required SSH credentials, per-environment runtime configuration, signed approvals and activation variables are not provisioned. Keep DEV/STAGE/PROD deployment and release publication disabled.
8. GHCR package-version inventory remains incomplete because the current token lacks `read:packages`.
9. Real external integration checks (ACME issuance/renewal, browser WebRTC through public TURN/TLS, production-schema migration and remote off-site backup/restore) have not been performed; local CA, synthetic TURN, simulated migration and local restic tests are not equivalent.

See [DEPLOYMENT-READINESS-2026-12-12.md](DEPLOYMENT-READINESS-2026-12-12.md) for the read-only inventory, exact blockers and ordered cutover gates.

## Next actions

1. Inspect the complete diff, commit the focused Caddy/environment-guard changes and push the feature branch.
2. Verify CI and Security on the exact pushed HEAD; fix failures rather than bypassing required checks.
3. Obtain owner-authorized privileged read-only VPS access; inventory Docker projects, networks, volumes, Caddy mounts, current image digests, backup records and actual resource usage.
4. Verify backup integrity and perform an isolated restore before touching the live deployment.
5. Confirm the VPS provider service ID and supported API. Decide and perform the capacity resize through the provider's supported control plane, then verify the guest resources.
6. Provision and verify DEV/STAGE DNS; reconcile the root-owned production deployment tree and shared ingress without overwriting existing state.
7. Prepare separate root-owned DEV/STAGE config, restricted deploy identities, pinned host keys, approvals and environment-scoped secrets. Keep activation disabled until all checks pass.
8. Deploy DEV and complete E2E/recovery/load/media/browser acceptance; then deploy the same digest to STAGE and complete independent acceptance.
9. Before production acceptance, exercise real ACME issuance/renewal, browser WebRTC over public TURN/TLS, a real SQLite schema migration in a disposable database, and off-site backup/restore against the configured SFTP/S3 backend. Existing local/synthetic tests do not replace these external checks.
10. Only after the preceding gates pass, consider separately approved PROD promotion and release publication.

## Out of scope for this continuation

- No live deployment, production migration, provider resize, firewall change, DNS change, secret creation or GitHub activation-variable change.
- No PROD-to-STAGE database copy.
- No Terraform provider configuration, `apply`, resource import against a live provider or infrastructure mutation.
- No changes to unrelated product features or public application APIs.
