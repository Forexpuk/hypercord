# HyperCord one-VPS environment foundation — task ledger

- **Branch:** `feature/nonproduction-environment-foundation`
- **PR:** [#161](https://github.com/Forexpuk/hypercord/pull/161)
- **Worktree:** `/data/Dev/chatgpt-mcp-worktrees/hypercord-env-promotion-20261211`
- **Updated:** 2026-12-12
- **Status:** The integration review branch incorporates upstream `d7d15e002c32e0505a6e67e745f681ab5048361f`, the preserved backup-preflight changes and the release notice reconciliation. Targeted local verification passed; exact-head hosted CI/Security and independent review remain pending. The existing VPS has only been inspected read-only; deployment remains disabled.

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
- STAGE-gated PROD promotion uses the same accepted candidate digest, signed acceptance evidence, host-side locks, backup/rollback and independent production approval. The production transaction preflights the pinned backup image, private backup directory and configured free-space threshold before stopping the server, then rechecks STAGE/PROD and approval.
- Separate protected GitHub Environments and explicit activation variables keep deployment, promotion and publication disabled until credentials and host acceptance are ready.
- Provider-free Terraform inventory and import-only admission checks; no automatic provider selection, resource creation or apply path.
- Backup pruning disabled; lease history and review evidence are preserved with fail-closed archival and recovery checks.
- Read-only inspection of the existing VPS confirmed its current small resource class and the installed Caddyfile baseline. No host configuration, container, volume, secret, firewall rule or production data was changed.
- A dedicated renderer adapter now recognizes only the exact reviewed live Caddyfile byte hash, preserves the existing `gazenwagen` and `orch` site blocks, and adds only the fingerprint-header import to those blocks. CRLF input is hashed before newline normalization. The adapter has not been applied to the live host.
- `candidate_evidence.py` now rejects missing or enabled GitHub Environment administrator bypass for the four deployment environments it validates.

## Local verification — 2026-12-12

- `python3 -m unittest discover -s deploy/nonproduction/tests -v`: **105/105 PASS** in the merged review checkout (includes backup preflight and mandatory release-notice regressions). The 32 licensing tests, 21 release-automation tests, 8 Terraform Python tests, notice-collector tests and `actionlint` also passed.
- Terraform 1.13.5 provider-free inventory checks: `fmt -check`, `init -backend=false`, `validate`, and `terraform test`: **PASS**, 10/10 Terraform assertions.
- `python3 -m unittest discover -s infra/terraform/tests -p 'test_*.py' -v`: **8/8 PASS**.
- `python3 infra/terraform/tests/import-plan-e2e.py`: **PASS**, including real local state lock contention, stale plan rejection, import-only apply, exact state readback and no-op verification. No provider credentials or live state were used.
- `python3 deploy/nonproduction/tests/production-rollout-e2e.py <local-image-digest>`: **PASS**, including backup-image preflight failure, invalid backup path refusal before downtime, backup execution failure recovery, signed approvals, isolated restore and three-contour isolation.
- `python3 deploy/nonproduction/tests/rollout-e2e.py <local-image-digest>`: **PASS**, including isolated restore, approval/lease denial, failed application fencing and independent contour state.
- `bash deploy/tests/caddy-hardening.test.sh`: **PASS**, including pinned-Caddy validation of the generated DEV/STAGE ingress file.
- Generated ingress from a read-only copy of the exact installed CRLF Caddyfile; raw baseline SHA-256 matched, pinned Caddy `validate` passed, and both preserved site blocks matched the source after LF normalization with only the intended header import added.
- `git diff --check`: **PASS**.
- Hosted CI/Security must be checked against the exact final feature-branch HEAD after these changes are committed and pushed. The immediately preceding branch HEAD `6c76af1` had CI run `48896288730` and Security run `48896222988` both succeed; those results do not cover the current uncommitted changes.

## Readiness blockers — do not bypass

1. Current VPS capacity is approximately 1 vCPU, 2 GB RAM and 25 GB disk. The owner chose to retain the current tier and measure actual capacity under bounded DEV/STAGE workloads with PROD priority. Capacity acceptance is pending, including backup/log growth and reserved headroom; resize only if measured resource constraints require it.
2. The exact customer service ID and supported provider API remain unconfirmed. Keep Terraform provider-free; do not infer provider ownership from public routing data.
3. Privileged Docker, volume, network, backup and journal inspection remains incomplete. The available deployment account cannot perform passwordless sudo. Do not infer the contents or health of root-owned production state.
4. Backup verification and an isolated restore of the existing production data remain mandatory before deployment.
5. The existing STAGE deployment has not yet been verified against the required independent app/database model.
6. The owner provisioned DEV/STAGE DNS; on 2026-12-12 the configured local resolver returned the same address for DEV, STAGE and PROD. External and VPS-side resolution and actual HTTPS issuance remain to be verified.
7. Required deployment credentials, runtime configuration, signed approvals and activation variables remain pending. A fresh GitHub metadata readback confirmed `RELEASE_MANAGEMENT_TOKEN` and `RELEASE_DRAFT_READ_TOKEN` exist in their respective environments; `RELEASE_PUBLICATION_TOKEN` is absent. Credential functionality is unverified. Keep deployment and release publication disabled.
8. GHCR package-version inventory remains incomplete because the current token lacks `read:packages`.
9. Real external integration checks (ACME issuance/renewal, browser WebRTC through public TURN/TLS, production-schema migration and remote off-site backup/restore) have not been performed; local CA, synthetic TURN, simulated migration and local restic tests are not equivalent.

See [DEPLOYMENT-READINESS-2026-12-12.md](DEPLOYMENT-READINESS-2026-12-12.md) for the read-only inventory, exact blockers and ordered cutover gates.

## Next actions

1. Publish the locally verified integration candidate to the existing PR after verifying the remote ref and preserving the original worktree. No duplicate PR.
2. Verify CI and Security on the exact pushed HEAD; fix failures rather than bypassing required checks.
3. Obtain owner-authorized privileged read-only VPS access; inventory Docker projects, networks, volumes, Caddy mounts, current image digests, backup records and actual resource usage.
4. Verify backup integrity and perform an isolated restore before touching the live deployment.
5. Confirm the VPS provider service ID and supported API; measure resource budgets on the existing tier, with a staged load test and PROD priority. Resize only if capacity acceptance fails.
6. Verify DEV/STAGE DNS from the VPS and external clients; reconcile the root-owned production deployment tree and shared ingress without overwriting existing state.
7. Prepare separate root-owned DEV/STAGE config, restricted deploy identities, pinned host keys, approvals and environment-scoped secrets. Keep activation disabled until all checks pass.
8. Deploy DEV and complete E2E/recovery/load/media/browser acceptance; then deploy the same digest to STAGE and complete independent acceptance.
9. Before production acceptance, exercise real ACME issuance/renewal, browser WebRTC over public TURN/TLS, a real SQLite schema migration in a disposable database, and off-site backup/restore against the configured SFTP/S3 backend. Existing local/synthetic tests do not replace these external checks.
10. Only after the preceding gates pass, consider separately approved PROD promotion and release publication.

## Out of scope for this continuation

- No live deployment, production migration, provider resize, firewall change, DNS change, secret creation or GitHub activation-variable change.
- No PROD-to-STAGE database copy.
- No Terraform provider configuration, `apply`, resource import against a live provider or infrastructure mutation.
- No changes to unrelated product features or public application APIs.


## Integration checkpoint — 2026-12-12

- Original feature head `e78beca700a3089c05a962b5fda5ac5012b1ef16`, upstream main `d7d15e002c32e0505a6e67e745f681ab5048361f`; two workflow conflicts resolved in an isolated review branch. Original dirty worktree preserved unchanged.
- Retain the upstream licensing and packaging gates, including Windows notice archive, Go notices and candidate Alpine source inventories. Preserve attempt-qualified artifacts and do not restore the retired direct publication and tag-promotion steps. Required notices are included in the exact reviewed bundle and Windows rolling alias; missing or changed notice bytes are rejected by regression tests.
- 105 nonproduction tests, 32 licensing tests, 21 release-automation tests and 8 Terraform Python tests passed on the merged local checkout; actionlint passed. Historical Docker E2E evidence above is for earlier code/image subjects and does not establish exact merged-head runtime acceptance. No live deployment or publication was performed.
- Next: exact-head hosted CI/Security and independent review, then host readiness under the owner's existing-tier capacity decision. No activation variables or production settings changed in this continuation.


## Independent review corrections — 2026-12-12

- HeyDeer reviewed `d589942baad317413be677b2ec2e15d04329380b` and reported three findings. Legacy candidate startup now consumes the locally pulled image without a second registry request. Pre-start recovery clears only the marker created by the current locked transaction, after a successful restart, health verification and exact previous-image identity readback. The post-candidate-execution recovery fence remains unchanged. Production gateway installation verification includes both backup dependencies; the cutover instructions and disposable SSH fixture install them.
- Regression fixtures failed before each correction; after correction, the legacy deployment shell suite, 106 nonproduction tests, ShellCheck and actual disposable SSH boundary E2E passed. Registry failure and legacy recovery faults use synthetic command fixtures; the SSH lab exercises the actual installed-file checks, not a live VPS.
- Publish the corrections to the existing PR only after verifying its expected head. Await exact-head CI/Security and renewed independent review. No live VPS deployment or configuration changes.


## CodeRabbit follow-up — 2026-12-12

- Preserve the healthy-candidate completion state across interruption; never re-arm pre-start recovery after successful candidate execution. Two deterministic SIGTERM regressions passed in the disposable shell fixture; the original first transition failed before the correction.
- Production offline backup uses only the pinned cached utility after preflight. The real promotion E2E fixture checks the no-pull policy; the production free-space threshold test now checks below and at the configured floor independently of the lab floor.
- 106 nonproduction tests, legacy shell regressions, ShellCheck and diff checks passed. The local Docker promotion/recovery test using an older cached product image passed the main promotion and three snapshot-restore sections before the remote command timed out; its final sections are unverified. Only the interrupted run's named containers, volumes and networks were removed and verified absent. Exact-head hosted CI and renewed review are required.
- Other CodeRabbit findings remain to be individually assessed; do not mark the PR accepted or deploy to the live VPS on the basis of these partial review corrections.


## CodeRabbit follow-up — durable history and publication refs

- Exact-match history archival retries now sync the directory even if the existing bytes match. The regression injects a directory-sync failure after the first link and again on retry, preserving the original inode and bytes.
- Publication preflight fetches the remote main branch before verifying ancestry of the exact observed commit. The real disposable Git regression advances main from a second checkout; the accepted historical release and rolling-ref leases remain unchanged.
- Add positive coverage for a successful runtime candidate despite a client-build failure, assert that the legacy diagnostic never calls Docker, and run the mocked stale-history ownership test as root as well as non-root.
- Metadata-only environment readback confirms development, staging, production-promotion and release-publication currently use protected-branches-only mode, not the exact selected-main rule required by the verifier. Documented correction is pending actual environment-policy reconciliation; no live settings or activation variables changed.
- 109 infrastructure tests, 19 STAGE lease tests in a disposable root container, release automation and licensing tests passed. Exact-head hosted gates and remaining independent review are pending. No live VPS deployment.


## CodeRabbit follow-up — disposable Docker cleanup

- Continue each fixture-specific cleanup action independently after a Docker error, report every failed action and preserve the original E2E exception. If the test itself succeeded, a cleanup failure still fails the run.
- Three isolated helper unit tests passed in a disposable local Python environment (all actions succeed, multiple cleanup failures do not skip later actions, original test exception preserved). The real Docker lab and full repository suite were unavailable after the Remote (Lin) tunnel disconnected. No exact-head CI result is claimed for this change.
- PR #161 remains the integration target. Continue remaining review findings, verify exact-head CI/Security and independent review, then reconcile the exact-main Environment policies and VPS readiness. No live settings or deployment changed.


## CodeRabbit follow-up — lease replacement and receipt consistency

- Validate the replacement before creating the old lease archive. A failed replacement save can leave the expired lease in both current and history locations; revocation now preserves the exact archived bytes in that case, while ordinary active revocation remains available. The CLI receipt hashes the acquired lease while the target lock is held.
- Four isolated lifecycle contract tests passed using the exact acquire/revoke function extracts, real temporary files and flock, and synthetic application dependencies. Before the correction, the premature archival and failed-save/revocation tests failed; the new receipt interface was absent. Extract blob identities were checked against GitHub source before and after the edit. Full repository integration tests and Docker E2E are not claimed: the Remote (Lin) tunnel remains unavailable. Added repository regressions await hosted CI.
- PR #161 remains open; no activation, live VPS or Environment policy changes. Continue remaining review findings and require exact-head CI/Security and independent review.


## Follow-up — full infrastructure suite and periodic restore cleanup

- Remote (Lin) reconnected. The clean isolated review checkout fast-forwarded to `c07fbc153f859e1d80f343abf92875d074bafd77`; all 115 infrastructure tests passed on that exact head.
- CodeRabbit follow-up 4898893928 reproduced a missing cleanup guarantee inside the periodic restore fixture. Reuse the independent cleanup helper there, preserve the original failure, and explicitly close SQLite fixture connections. Regression failed before the fix with the cleanup exception replacing the original start failure. The new fixture uses a real SQLite database and tar archive with mocked Docker commands.
- 116 infrastructure tests, 22 STAGE lease tests in a disposable root container, and all four cleanup tests with ResourceWarning promoted to error passed. Real full Docker E2E remains pending for the new head; no live data or service changed.
- Upstream advanced to `6e1e2ac250d60ce15712ded643ea39c9c5c40bc5` (Android callback ownership). Merge without overwriting the original worktree; require new exact-head hosted CI/Security and independent review.


## CodeRabbit follow-up — incomplete release upload recovery

- Finding 4898791984 confirmed: the GitHub release assets API documents that a failed upload can leave an empty starter asset. Existing strict uploaded-asset validation prevented same-evidence retries. The serialized publisher now recognizes only expected, empty starter assets in mutable destinations, rechecks release and asset identity before deleting the placeholder and retains all existing completed-asset verification and stable-release immutability rules. Unexpected, nonempty, changed and completed stable assets are refused. GitHub DELETE is unconditional; concurrent manual asset mutation is unsupported and explicitly documented.
- The retry regression failed before correction. All 25 publication tests, 120 infrastructure tests and 21 release automation tests passed after correction. The API behavior is tested with synthetic state; no live release uploads, deletions, registry publication or deployment dispatch occurred.
- Original CodeRabbit review now 13/24 addressed, 1 partially (live Environment policy reconciliation pending), 10 pending individual assessment. Remaining high-priority items include exact release commit selection, provenance before reusable tag publication, retained publication evidence and rollout recovery. Require exact-head hosted CI/Security and independent review before integration.


## CodeRabbit follow-up — provenance before reusable candidate publication

- Finding 4898791965 confirmed. Fresh images use run/attempt-specific tags; the permanent source-keyed candidate tag is assigned only after the existing trusted provenance verification succeeds. All permanent aliases are checked again before publication and a differing digest is refused. Reuse never re-attests an existing build. Existing unverified permanent tags require authorized reconciliation, not overwrite.
- The workflow-order regression failed on the previous implementation. Real disposable local registry/Buildx E2E passed with interrupted pre-attestation attempt, independent rebuild, unchanged original attempt digest, reusable tag publication after platform checks, no rebuild on subsequent retry, exact multiarch digest readback and conflict refusal. The registry port was clear after cleanup. The local fixture does not authenticate GitHub attestations; hosted verification remains mandatory.
- 22 release automation tests, 120 infrastructure tests, actionlint, ShellCheck and diff checks passed. No actual GHCR tags, releases, Environment settings or live services changed. Original CodeRabbit review now 14/24 addressed, 1 partially, 9 remain; exact-head hosted CI/Security and independent review required.
- Upstream advanced to `4f30df8daa5efb5d4af7cdad564c233289b2839f` (strict startup configuration). Reconcile in the isolated review checkout; existing host configuration compatibility must be validated before activation.


## CodeRabbit follow-up — exact ingress baseline byte identities

- Finding 4898791990 reproduced after removing the test's substitution of the production hash. The reviewed fixture has LF bytes with SHA-256 `4a53188681caf1c33199f9d1bb76c30116f7e4499445c44f50d50bb97186323b`; its exact CRLF equivalent has SHA-256 `a9bb0252c600ebed4225405a48ec97d3eee200a8b8c337b2e130373fd8f7eff8`. Explicitly enumerate both exact identities, not arbitrary newline-normalized input. Mixed endings and other byte changes are refused. Documentation no longer assumes the currently installed file matches either identity.
- Ten ingress unit tests and all 120 infrastructure tests passed. Actual CLI renders of both exact fixtures were byte-identical (SHA-256 `67d3a2773e74c4324684a9336e257d1d365e2d8dfe375593dad4683cb22953ab` for synthetic hostnames/CIDRs); mixed endings refused with no output. Pinned Caddy image validated the generated configuration in a network-disabled disposable container. This is config validation, not live routing or TLS acceptance. No VPS config changed.
- Original CodeRabbit review now 15/24 addressed, 1 partially (live Environment exact-main policy pending), 8 remain. Exact release source selection still needs a design that preserves trusted workflow identity and candidate evidence binding; do not weaken either check. Full exact-head CI/Security and independent review remain mandatory.


## CodeRabbit follow-up — consistent signed review snapshots

- Finding 4898792011 addressed: bounded private record snapshots preserve the exact parsed bytes. STAGE review signature input and receipt digest use the same snapshot, and evidence envelopes and STAGE policy digest use the parsed bytes. File descriptor ownership, type and permissions are checked, with no symlink following. Existing independent-review, lease and report checks remain.
- Red regression verified a genuine OpenSSH fixture signature and detected three review-file opens and two opens per evidence envelope before the correction. The same test now requires and observes one open per subject and matching receipt digest. Boundary checks cover 64 KiB, oversized records, duplicate fields, nonprivate modes and symlinks. All 24 STAGE tests passed locally and in a disposable network-disabled root container; all 122 infrastructure tests passed. The Docker-dependent application state is synthetic in this unit fixture, not evidence of live STAGE acceptance.
- Original CodeRabbit review now 16/24 addressed locally, one partially (actual Environment exact-main policy pending), seven require individual assessment. Review threads remain subject to independent confirmation. Exact-head hosted CI/Security and full Docker E2E remain mandatory. No VPS, registry, release, credential or Environment changes.


## CodeRabbit follow-up — exact pre-start recovery

- Finding 4898792004 addressed: a failed backup before candidate execution now resumes the captured previous container by ID rather than running Compose up against changed runtime settings. Verify stopped and resumed container identity, storage/isolation and health. Preserve recovery-required state when the on-disk application policy differs; with unchanged policy restore the previous ready record and bind its observed instance. Post-candidate failure fencing remains unchanged.
- Real disposable Docker regression failed before correction because Compose recreated the previous container. After correction the exact old ID, image, runtime environment and healthy state were preserved; drift requires reconciliation and further rollout is refused. A separate real fixture with unchanged policy preserved the same container and restored ready state. Both use a cached earlier app image and synthetic data; all named fixture containers, volumes and networks were removed and verified absent. All 122 infrastructure tests passed. The full rollout E2E now contains the new scenario; full exact-head hosted E2E is pending.
- Finding 4898791968 remains open: candidate and bundle artifacts retain for 30 days from release build, promotion receipts for 30 days from production promotion; repository retention maximum read back as 90 days. A later receipt can outlive its required inputs. Do not treat extending TTL as durable custody or substitute a new build for accepted bytes. Need retained authenticated candidate and exact bundle, with attempt/provenance checks preserved and verified retry semantics. No retention settings or live release artifacts changed.
- Original review now 17/24 addressed locally, one partially, six remain. Exact-head hosted CI/Security and independent review remain mandatory; no VPS or production configuration changes.


## CodeRabbit follow-up — backup container lifecycle

- Finding 4898791998 reproduced: an actual timed-out attached Docker CLI left a backup container attached to a disposable volume. Separate create and attached start; name and label each attempt, remove only its verified private read-only volume attachment by container ID and confirm absence. Clean up incomplete archives. Before resuming a stopped production writer, re-observe its stopped identity and exclusive data-volume attachment. The normal success path and existing post-candidate fencing remain.
- Real Docker red/green tests passed after correction: shortened attached-start timeout, absence of the leftover volume attachment and partial archive, and a subsequent successful archive capture. The fixture uses the pinned backup utility with synthetic data and a deliberate sleep replacing tar only for timeout injection. New regression is included in the persistent rollout E2E. Unit tests reject foreign labels/volumes and writable attachments, and fail closed on unconfirmed cleanup. All 124 infrastructure tests passed. No live backup or VPS change.
- A daemon-side create request completing after a client timeout or an unavailable Docker daemon is not proven resolved by the local timeout test. The create/start split prevents an unacknowledged create from executing backup code; existing volume exclusivity checks and pending/recovery fences remain necessary. The overall SSH/job/host transaction deadline still needs reconciliation.
- Original CodeRabbit review now 18/24 addressed locally, one partially, five remain. Exact-head full Docker E2E, CI/Security and independent review remain mandatory.


## CodeRabbit follow-up — production transaction budget

- Finding 4898791977 addressed for cooperative command deadlines: 40 minutes work, at most 10 minutes recovery within a 50-minute host budget, 55 minutes SSH, 70 minutes protected job. The chosen values cover the intended multi-step transaction rather than multiplying independent per-command timeouts; they remain provisional pending live workload/RTO measurements. Docker and OpenSSH signature subprocesses use the remaining budget, streamed archive checks and hashing check the clock, and backup capture leaves a three-minute cleanup reserve. Recovery has its own bounded window; expiry preserves the recovery fence, never an unverified ready result. No asynchronous signal interrupts state persistence.
- Regression tests check ordering/margins, command timeout clipping, refusal before a command starts on expiry, recovery with separate reserve, and recovery expiry preserving the private fence. The old implementation lacked the shared-budget contract. All 127 infrastructure tests, 22 release automation tests, actionlint, actual isolated SSH boundary E2E and 24 root-container STAGE tests passed. Real disposable Docker per-command and shared-budget backup timeout tests, cleanup and subsequent capture passed. Full exact-head production transaction E2E and actual 40/50/55-minute timing under VPS load are not claimed. Kernel/filesystem stalls, daemon continuation after client timeout, runner/network failure remain operator-reconciliation cases.
- Original CodeRabbit review now 19/24 addressed locally, one partially (actual exact-main Environment policies pending), four require individual assessment. Exact-head full Docker E2E, CI/Security and independent review remain mandatory. No VPS, registry, release, credential, Environment or activation changes.


## CodeRabbit follow-up — final production approval freshness

- Finding 4898791973 addressed: authenticate and hash the exact same bounded production approval bytes. Recheck the current document digest and approval time after signature verification, and again after durable image.env persistence immediately before submitting the candidate start command. An expired or changed document at that boundary follows existing pre-start recovery; no candidate launch is attempted. Independent reviewer checks, STAGE acceptance, both target locks, post-start verification and the transaction budget remain intact.
- Two regressions failed before correction (missing refusal on expiry during signature verification and after image.env persistence). Three timing/identity regressions pass locally and in a disposable root container; the signature test uses actual distinct OpenSSH fixture keys and verification, the orchestration test uses a controlled clock, real temporary files and synthetic Docker dependencies. All 130 infrastructure and 22 release automation tests passed. No claim of atomicity between a userspace time sample and daemon execution; scheduling, daemon delay and external privileged edits still require post-start checks and recovery. No full exact-head Docker E2E or live deployment claimed.
- Original CodeRabbit review now 20/24 addressed locally, one partially (actual exact-main Environment policies pending), three remain: source binding, retained evidence, ingress isolation. Exact-head full Docker E2E, CI/Security and independent review remain mandatory. No VPS, registry, release, credential, Environment or activation changes.


## CodeRabbit follow-up — consistent preserved ingress isolation

- Finding 4898791994 addressed. Both preserved HTTPS sites use the same direct-peer edge-network denial as the generated contour sites, ordered before their existing handlers. Original headers, static/SPA fallback and upstream routing remain for other peers. Refuse collisions between preserved site names and configured contour hostnames. Exact raw baseline hashes and other fail-closed admission checks remain unchanged.
- Two structural ingress regressions failed before correction; all 11 ingress and 131 infrastructure tests passed afterward. New CI regression uses pinned Caddy, isolated internal networks, synthetic .localhost hostnames and synthetic upstreams: five allowed route checks and eight edge-denial checks passed, with response-header checks. Existing real three-contour ingress smoke passed with the earlier cached application image, including DEV recreation and unchanged synthetic PROD routing. Both fixture sets were removed and named resources verified absent. ShellCheck, Bash syntax, actionlint and diff checks passed. These are isolated tests, not live VPS acceptance or an application-authentication assessment.
- Original CodeRabbit review now 21/24 addressed locally, one partially (actual exact-main Environment policies pending), two remain: exact release source binding and durable custody of accepted artifacts. Exact-head full Docker E2E, CI/Security and independent review remain mandatory. No VPS, registry, release, credential, Environment or activation changes.


## CodeRabbit follow-up — retained release evidence before production mutation

- Finding 4898791968 addressed for the bounded 30-day publication receipt window. Before host mutation the protected promotion job authenticates the exact original candidate and successful original bundle job, verifies the downloaded bundle and signed provenance, and uploads candidate and available client bundle copies with 90-day retention under the exact promotion run/attempt. Authenticated API readback requires at least 31 days remaining and exact artifact identity; the original release attempt is reverified after copying. If a previously successful original bundle is unavailable, fail before host mutation; an unsuccessful bundle build keeps the existing independent server-only path. The optional retained-manifest request field must match the independently signed PROD subject before execution and on receipt retry; verify the returned digest as well. Coordinate gateway/host rollout update before activation.
- Publication uses the retained candidate and bundle, requiring successful custody steps, original source/runtime and bundle job metadata, latest release/promotion attempts and all previous manifest/provenance checks. Expired original ZIPs no longer block a valid retained publication. Missing or expired retained copies, deleted original run/job metadata and superseded attempts still fail closed. No old receipt or arbitrary new build is substituted. Retention is bounded Actions custody, not indefinite/off-host archiving. Repo retention ceiling read back as 90 days; no live settings or artifacts changed.
- The protected job deadline is now 130 minutes to cover the added copy/verification steps (60-minute summed preflight ceilings, 57-minute host step, five-minute receipt upload, eight-minute margin). The existing host work/recovery and SSH limits are unchanged. These remain provisional engineering budgets, not measured production RTO.
- 138 infrastructure tests, 23 release automation tests, actionlint, actual isolated SSH boundary E2E and six root-container promotion request tests passed. New API regressions use synthetic authenticated run/artifact state, including expired original ZIPs, missing/changed retained bytes, short retention and stale attempts. The real isolated Docker promotion/receipt-retry section passed with distinct fixture signatures and an earlier cached application image; the original image, data and live VPS were not used. Only the prefix of the full production E2E through the successful promotion/receipt retry was executed locally; later recovery/restore sections remain unverified for this head. Named lab resources verified absent. No live hosted retention upload, attestation verification, release publication or deployment was dispatched.
- Original CodeRabbit review now 22/24 addressed locally, one partially (actual exact-main Environment policies pending), one remains (4898791960 exact release source binding). Exact-head hosted CI/Security/full E2E and independent review remain mandatory. No VPS, registry, release, credential, Environment or activation changes.


## CodeRabbit follow-up — exact release dispatch correlation (partial)

- Finding 4898791960 is partially addressed. GitHub REST workflow dispatch API version 2026-03-10 returns workflow_run_id (see https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event). The manager now passes the resolved immutable tag commit as expected_source_sha, uses only the returned ID, and validates repository, workflow path, event, main branch, exact reserved commit and attempt before watching and after completion. Refuse non-commit tag targets, malformed dispatch responses, mismatched runs, superseded attempts and non-successful completion. The release validates the explicit source input and gates CI/Security on successful tag admission. No latest-run heuristic for candidate dispatch remains; the separate Release PR status flow is unchanged.
- Historical source selection is NOT solved: the selected release source must still equal the main dispatch SHA. The existing provenance verification binds both source-digest and signer-digest to that SHA and requires refs/heads/main. A historical checkout alone would make this contract inaccurate. A complete design needs explicit separate authenticated workflow and build-source identities, exact source checkouts in all CI/Security/build jobs, independently verified source binding for OCI and client artifacts, and compatible candidate/run/attempt/host evidence validation. Preserve the current refusal until this migration is reviewed and tested. Never move an immutable version tag or use an unprotected workflow ref as a workaround.
- Regression exercised the exact extracted workflow shell with synthetic GitHub responses, including an unrelated manager SHA, wrong dispatch IDs/source/path/branch/attempt, failed or superseded completion. The original implementation failed the new regression. Real temporary Git tests confirm reserved SHA input and dispatch/tag equality; all 24 release automation, 138 infrastructure and 32 licensing tests, actionlint and diff checks passed. Actual hosted release dispatch and attestation remain untested; no production/release workflow dispatch executed.
- Original review now 22/24 addressed locally, two partially (exact source binding and live exact-main Environment policies). Full exact-head CI/Security/E2E, independent review and live operational acceptance remain required. No VPS, registry, release, credential, Environment or activation changes.


## 2026-12-12 16:01 UTC — upstream sync and live readiness recheck

- Integrated current upstream `main` commit `47b1f48c782248dd570e461707fe7318e3472b98` into isolated PR worktree `/data/Dev/hypercord-env-main-47b1-20261212`; local merge commit `8f29321d0e831cdc2f782cb3e8f63a595e0f758c`. No push yet. Targeted upstream #170 WebSocket regressions passed (5 tests); deployment infrastructure 138/138, release automation 24/24, licensing 32/32, Terraform import 8/8 and Actionlint passed. A full `go test ./internal/ws` local attempt hit its 10-minute package timeout while SQLite WAL `fsync` was running inside the existing large MCP commit-authority fixture. This is a local timeout, not a failing assertion; targeted upstream regressions passed and hosted CI for the pre-merge head had passed. Require hosted CI on the merged SHA.
- Read back `development`, `staging`, `production-promotion`, and `release-publication`: all previously had `protected_branches=true`, which the code deliberately rejects. Updated only their deployment branch policy to `protected_branches=false`, `custom_branch_policies=true`, and exactly one branch rule `main`. Required reviewers (`Forexpuk`, `nexxrt`), self-review prevention and disabled administrator bypass were preserved. The repository `main-protection` ruleset is active. The exact `candidate_evidence.py environment` API verifier now passes for all four. No Environment secrets, activation variables, reviewer lists or other Environments changed.
- DNS for `dev.hc.nexxrt.com` and `stage.hc.nexxrt.com` now resolves to the same VPS A record via Cloudflare, Google and the VPS resolver. Both HTTP endpoints redirect to HTTPS, but both TLS handshakes fail with an internal TLS alert. Existing production `hc.nexxrt.com` and `orch.nexxrt.com` return HTTP/2 200 with valid TLS 1.3. The root-owned live Caddyfile remains at the reviewed SHA and contains no DEV/STAGE site blocks; the ingress overlay is not installed. No host files or services changed.
- SSH as `hcadmin` works using the pinned admin key. The VPS is 1 vCPU / 1,967 MiB RAM / 7.2 GiB root free. The isolated backup-verification system unit is failed (exit 1); unprivileged view does not expose the cause. Docker socket denies `hcadmin`. The local Secret Service helper reports no stored sudo credential, so root-only Docker, backup and journal inspection cannot yet proceed. Do not infer or reuse a password from chat or memory.
- The PR branch is behind the updated main until the local merge is pushed. Outstanding review includes source/workflow SHA separation, publication receipt reconciliation after maintenance, external public endpoint verification before `ready`, production stop/start timeout state, release alias scan ordering, stage lease durability races, and test coverage findings. Keep deployment/publication activation variables absent and do not touch production until backup restore, capacity, TLS/ingress and exact-head CI/E2E pass.

## Follow-up — verified candidate aliases and exact lease receipts

- Release management now requires the literal lowercase opt-in `true`; reusable OCI aliases use `candidate-verified-<source-sha>` only after provenance verification and both platform vulnerability scans. Legacy source-only aliases are ignored, never rewritten. Attempt-specific builds and existing immutable release aliases retain their identity checks.
- STAGE acquire receipt now uses the SHA-256 of the exact JSON bytes serialized and durably installed by `save`, under the target lock; no post-install read. Regression verifies the lock, exact bytes and later revocation. Existing JSON representation is preserved.
- Local validation: 139 infrastructure tests (including 25 STAGE lease), 25 release automation tests, 32 licensing tests, Actionlint and diff check passed. Real disposable registry/BuildKit E2E passed on both platforms, including distinct retry bytes, legacy alias preservation, digest reuse and atomic conflict rejection. Hosted provenance and Trivy were not exercised in that lab. Log `/data/Dev/hypercord-main47b1-final-registry-20261212.log`, SHA-256 `a08332f92627e6afb9f6dd6d12df78b70f1e4d134d461fa059d29bff90e391ea`.
- Main advanced again to `40eab78898960d8e0ba9bdc11739d0c30e8538a9` (#173 upload lifecycle barriers). Synchronize without discarding reviewed changes; require hosted checks for final head. Historical release source binding, receipt reconciliation and remaining independent review are not complete. Public PROD reports 2.4.0 while the reviewed source VERSION is 2.3.0; reconcile actual installed image identity and upgrade policy before any activation. A monotonic version admission check has not yet been implemented. No VPS or release activation changes.
- Integrated #173 in merge `608af587a4e09c9f5523aef55f6f31dbd1f87842`. All deployment/workflow/test/infra blobs unchanged relative to the tested pre-merge tree. Repeated 139 infrastructure and 25 release automation tests plus Actionlint and diff check passed. Five targeted upload-lifecycle API regressions and one server cleanup regression passed on the merged source. Full hosted gates and independent review remain required. Push only as a non-force fast-forward after checking both remote refs.


## Follow-up — production forward-version admission

- Public PROD previously reported 2.4.0 while repository VERSION was 2.3.0. This observation alone does not establish the immutable deployed image identity. Before pending state, backup or production stop, compare the exact observed predecessor image OCI version label with the already STAGE-accepted candidate image label and authenticated release tag under both locks. Require canonical numeric three-component labels, reject missing/malformed labels, mismatched tag and decreasing version. Allow equal versions subject to the existing digest, release alias and independent approval checks. No change to signed subject schema, receipt retry or pre-start recovery of the previous instance. Do not treat metadata comparison as proof of the actual binary or migration compatibility.
- Regression checks verify refusal before any Docker mutation or pending record and numeric version ordering (including 2.9.9 to 2.10.0), malformed labels, missing labels and tag mismatch. All 141 infrastructure tests passed. Real disposable Docker metadata test used derived images with synthetic version labels (log `/data/Dev/hypercord-forward-version-docker-20261212.log`, SHA-256 `376579183b0c3bedc47fce0db9493582073af43b026af07c090a814edc680967`). Actual signed production promotion/receipt retry E2E prefix passed on cached application image 1.1.0, including existing recovery scenarios through successful promotion (log `/data/Dev/hypercord-forward-version-promotion-20261212.log`, SHA-256 `0c77672909713a67e9e4e5146605a6fbd81cffde83944713f1c2fa00c2220cb4`, fixture suffix `27cba50bde172848` absent). No full subsequent restore/failure E2E run or live version verification; no VPS or registry mutation.
- Historical source/workflow binding remains incomplete; actual PROD image identity, backup restore, DEV/STAGE TLS and independent review remain blockers. Keep activation disabled. Main advanced to `86139f226423b83ef5554ab6788648cb81268c5c` (#177 voice key acceptance); merge without discarding reviewed changes.
- Integrated #177 without conflicts in `81a16f3ed517e765da1071e448b5c1cbf8add7cd`. Validated deployment, CI and infrastructure blobs unchanged by the merge; repeated 141 infrastructure and 25 release automation tests and all-workflow Actionlint passed. The new web regressions were not run locally because this isolated worktree lacks node_modules; exact-head hosted web CI is required. No runtime source, host configuration or activation changes beyond the specified integration.


## Follow-up — preserve prior promotion observations across maintenance

- Before periodic maintenance writes pending state or stops any contour, retain the complete previous deployment record in private deployment history. Link it from the maintenance snapshot and pending/recovered/current deployment record through prior_maintenance_record_id. Sync the parent directory of deployment-history on every retention attempt, including retry after mkdir/sync failure. Refuse maintenance before Docker mutation if retention fails. Existing ready receipt policy is unchanged: a restarted production instance cannot replay an old ready receipt. This preserves evidence for future independently authorized reconciliation; it does not implement that reconciliation protocol or grant historical evidence current authority.
- Three new regression cases were red before correction (missing prior history on stop, no retention-failure refusal, missing parent fsync). All 144 infrastructure and 25 release automation tests passed after correction. Extended full production E2E assertions for DEV failed/successful maintenance, PROD and STAGE. Targeted actual Docker promotion/receipt retry and offline PROD maintenance passed with earlier cached app image 1.1.0, genuine distinct fixture signatures and synthetic app data. Prior ready observation survived, same container restarted, prior rollback archive remained, and old receipt was refused. Log `/data/Dev/hypercord-maintenance-history-docker-20261212.log`, SHA-256 `9bd30e75fde1051239a2ecbc3d18e5b74bff1cdaf34409b903e18352e3ddd887`. All named fixture containers/networks/volumes for suffix `616e6e71bc996ba8` verified absent. The targeted run used the existing pinned local backup image and stopped after PROD maintenance; the later full DEV/STAGE maintenance and restore assertions remain for exact-head hosted CI. No live VPS, release, registry or activation change.

## Follow-up — STAGE history parent directory durability

- Fixed the corresponding STAGE history directory retry gap. The parent directory must be synced on each `_ensure_history_directory` invocation, after the existing type, owner and mode checks, including when a prior directory creation succeeded but its sync failed. Preserve the existing no-clobber exact-byte history contract, lease lock and admission checks. No change to release authorization or receipt semantics.
- New regression injects a parent-directory fsync failure on two successive replacement attempts. Old code failed because the second attempt wrote history before syncing the parent. Corrected code leaves the prior lease bytes and inode unchanged and the history directory empty on both failures, then archives the exact old bytes and replaces the lease after successful retry. Red log `/data/Dev/hypercord-stage-parent-sync-red-20261212.log`. All 145 infrastructure tests, 26 STAGE lease tests (also in isolated root container), 25 release automation tests and diff checks passed. This is filesystem fault injection, not a physical power-loss durability test. The complete Docker/hosted E2E and independent review remain required. No VPS, registry, release or activation changes.

## Follow-up — final STAGE review validity and alias retry guidance

- Addressed review 4899290369: after the last STAGE observation, verify that the confirmed lease equals the one used for evidence verification and sample the clock again before returning the review result. Existing independent signatures and custody checks remain unchanged. The real OpenSSH fixture with a controlled clock passes just before expiration and refuses at and after expiration; both refusal assertions failed on the previous implementation. This is a cooperative userspace validity check, not an atomic guarantee against scheduling delays after return. Existing production admission and freshness checks still apply.
- Addressed documentation review 4899478419: distinguish a failed fresh attempt without permanent aliases from a retry with an existing verified candidate/version/commit alias. Existing aliases must agree and their digest is reverified/rescanned without rebuild or overwrite. Removed duplicate sentence. No change to release workflow behavior.
- All 146 infrastructure tests, 27 STAGE lease tests (also in isolated root container), 25 release automation tests and diff checks passed. Red log `/data/Dev/hypercord-stage-completion-time-red-20261212.log`. Full exact-head hosted CI/Security and independent review remain mandatory; prior head checks still queued. Historical source binding, publication reconciliation and live backup/TLS readiness remain unresolved. No VPS, registry, release, credential or activation changes.

## Follow-up — distinguish pre-launch budget refusal from uncertain execution

- Addressed review 4899290350. The Docker wrapper emits a specific `DockerLaunchRefused` only for budget admission refusal before invoking subprocess.run. The production transaction catches that exception only around candidate Compose startup and uses the existing exact-predecessor recovery within its separate budget. Subprocess timeout and all other possibly submitted failures retain the conservative recovery fence and candidate reference. No new approval, recovery authority, deadline extension, or rollback after potential candidate execution.
- Red/green regression executes the actual Production.compose and Docker wrapper with controlled time and synthetic subprocess/observation results: pre-launch refusal previously entered the wrong branch; corrected code invokes only exact predecessor recovery and persists aborted. Submitted timeout still persists recovery-required and never starts the predecessor. All 148 infrastructure tests (15 production rollout), 25 release automation tests and diff checks passed. Red log `/data/Dev/hypercord-launch-boundary-red-20261212.log`.
- Added real production-rollout E2E regression injecting budget expiry after the final approval check. Targeted E2E prefix passed on the earlier cached application image 1.1.0, using distinct actual OpenSSH fixture signatures, real disposable Docker networks/volumes and offline backup. Confirmed unchanged predecessor container ID and image digest, healthy previous instance, retained backup, and unchanged DEV/STAGE instance identities. Log `/data/Dev/hypercord-launch-boundary-docker-20261212.log`, SHA-256 `c5eb4f02f4ac0ccd5f8c610e084b22ccce5a4cccea22c71f91c4031df14edf92`. All named fixture containers/networks/volumes for suffix `7008765c50ebc5be` absent. Cached pinned backup image used; stopped after the new regression, not full exact-head E2E. Real submitted timeout was not induced; that branch is covered by the synthetic process test. Hosted CI/Security, independent review, public endpoint readiness, historical source binding, publication reconciliation and live backup restore remain open. No live VPS, registry, release or activation changes.
