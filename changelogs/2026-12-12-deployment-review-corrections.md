# Deployment review corrections — 2026-12-12

- Use the already-pulled immutable candidate during legacy startup; avoid a second registry request during downtime.
- Clear a pre-start recovery marker only after successful recovery of the verified previous image; retain the fence if the restart, health, identity or marker verification fails. Do not restart the old binary after possible candidate execution.
- Require trusted regular files for both backup dependencies of the production entry point and keep the documented installation list and isolated SSH test fixture aligned.
- Verified failing-before/passing-after shell and Python regressions, 106 nonproduction tests, ShellCheck and disposable SSH E2E. No live deployment was performed.

## Follow-up

- Keep successful candidate execution distinct from pre-start recovery even on SIGTERM during completion bookkeeping.
- Refuse a missing cached backup utility during production downtime instead of attempting a registry pull. Strengthen production free-space policy coverage.
- Local shell and Python suites passed. The disposable Docker promotion and restore sections passed before the command timeout; complete exact-head CI remains required.

## Durable history and publication refs

- Sync exact-match history retries and fetch the observed main history before release ancestry verification; preserve immutable history and rolling-ref checks.
- Extend runtime-candidate, legacy probe and root/non-root ownership regression coverage.
- Document the exact selected-main Environment policy and the observed provisioning mismatch; live policy reconciliation remains pending.
- 109 nonproduction tests and 19 root-container STAGE history tests passed; the two new functional regressions failed before correction.


## Disposable lab cleanup

- Preserve the original E2E failure and independently attempt all existing fixture cleanup actions; fail successful tests if cleanup fails.
- Three isolated helper unit tests passed. Full Docker E2E and repository suite remain pending because the Linux tunnel became unavailable.


## Lease replacement consistency

- Defer archival until replacement validation succeeds, preserve archived expired records across a failed replacement save and revocation, and compute acquisition receipt digests under the target lock.
- Four isolated contract tests passed with exact source extracts and real temporary files/flock; full repository integration and Docker E2E remain pending on hosted CI.


## Periodic restore cleanup follow-up

- Extend independent cleanup to periodic restore fixtures and explicitly close SQLite verification connections. The regression uses actual SQLite/archive bytes and synthetic Docker failures.
- Full local infrastructure suite: 116 tests passed; root-container STAGE suite: 22 passed; four cleanup tests passed with ResourceWarning treated as an error. Real Docker E2E remains pending.


## Incomplete upload retry

- Recover known empty GitHub starter assets left by failed uploads, with fresh identity verification and unchanged stable asset integrity checks. Reject changed or malformed placeholders and incomplete already-published stable releases. Do not mutate release assets concurrently outside the serialized publisher.
- 25 publication, 120 infrastructure and 21 release automation tests passed; the API tests use synthetic state and no actual release assets were modified.


## Reusable candidate provenance gate

- Keep fresh images under distinct run/attempt tags until trusted provenance verification; only then assign the permanent candidate tag. Recheck all permanent aliases and refuse conflicts, preserving prior attempts and the existing attestation policy.
- Real local registry/Buildx E2E and 22 release automation tests passed. Local testing exercises the exact tag steps, not GitHub attestation authentication. No live registry or release changes.


## Exact ingress baseline byte identities

- Admit only the enumerated LF and exact CRLF equivalent of the reviewed live-baseline fixture. Remove test-time hash substitution; refuse mixed line endings and changed bytes.
- All 120 infrastructure tests passed, including 10 ingress tests. Both CLI outputs matched byte-for-byte; pinned Caddy accepted the generated configuration in an isolated container. No live ingress changes or live routing acceptance claimed.


## Consistent signed STAGE review snapshots

- Parse, verify and hash the same bounded review bytes, use the same parsed evidence bytes for digest validation, and bind the STAGE policy digest to its parsed snapshot. Check private file metadata on the open descriptor and reject symlinks.
- Genuine OpenSSH fixture signature and single-read regression passed, together with 24 STAGE tests in both local and disposable root environments and 122 infrastructure tests. Synthetic application state; no live deployment acceptance claimed.


## Exact pre-start recovery

- Resume the captured DEV/STAGE container without Compose recreation after a pre-start failure. Verify identity and health; retain recovery-required on policy drift. Preserve existing post-start failure fencing.
- Real disposable Docker red/green regression and unchanged-policy recovery passed after correction; all 122 infrastructure tests passed. Cached application image and synthetic data only; full exact-head hosted E2E remains pending.


## Backup container lifecycle

- Explicitly create and run the pinned backup utility as an identified disposable container; verify the attempt identity before removal and confirm cleanup. Recheck exclusive PROD volume attachment before restarting the stopped writer.
- Real timeout reproduction, cleanup and subsequent successful capture passed after correction, as did 124 infrastructure tests. Daemon outage and delayed create completion are not fully tested; overall transaction deadline and full exact-head E2E remain pending. No live data or service changed.


## Production transaction deadline and recovery reserve

- Bound production command execution and streamed evidence checks by a monotonic 40-minute work budget, preserve a distinct recovery window within the 50-minute host budget, and place the 55-minute SSH and 70-minute job deadlines outside it. Reserve time for backup cleanup. Persist recovery-required if recovery expires; no asynchronous interruption of state writes.
- 127 infrastructure, 22 release automation, 24 root-container STAGE tests, actual isolated SSH boundary and disposable Docker shared-budget backup cleanup passed. The limits are provisional, not measured production RTO or a hard guarantee against stalled kernel/daemon operations. Full exact-head production E2E remains pending.


## Final production approval freshness

- Bind the production signature and digest to the same parsed bytes; recheck current approval identity and validity after signature verification and immediately before submitting candidate startup. Preserve existing pre-start recovery if authorization expires or changes.
- Three timing/identity tests passed locally and in a root fixture, including genuine OpenSSH signature verification; all 130 infrastructure and 22 release automation tests passed. Controlled-clock orchestration uses synthetic Docker dependencies; full exact-head production E2E remains pending.


## Preserved ingress isolation

- Apply the same edge-network denial to the two preserved HTTPS sites before their existing handlers and reject site-name collisions. Retain original permitted-peer routing and exact baseline validation.
- All 131 infrastructure tests, real isolated preserved-site Caddy regression and existing three-contour ingress smoke passed. Added the preserved-site test to CI. Synthetic upstreams and an earlier cached application image were used; no live ingress change or acceptance is claimed.


## Bounded custody of accepted release evidence

- Retain the authenticated candidate and verified successful client bundle in the exact promotion attempt before production mutation; require readback of identity and retention covering the publication receipt window. Bind the optional retained manifest to the independently signed host subject and receipt. Preserve server-only promotion after an unsuccessful client bundle build; a successful but unavailable bundle fails preflight.
- Publication reads the retained copies, with original run/job and latest-attempt checks and existing manifest/provenance verification. No indefinite retention or recovery from deleted run metadata claimed.
- 138 infrastructure and 23 release automation tests, isolated SSH boundary and the real Docker promotion/receipt-retry prefix passed. Hosted retention upload and full exact-head E2E remain pending. No live deployment or release changed.


## Exact release dispatch correlation

- Use the returned GitHub dispatch run ID and explicit reserved source SHA, verify the trusted workflow identity and successful initial attempt before accepting completion. Run reusable CI/Security only after tag admission.
- 24 release automation, 138 infrastructure and 32 licensing tests and actionlint passed. Historical source selection remains incomplete; the existing source/signer equality contract continues to fail closed. No live release dispatch or deployment.


## Upstream and live readiness reconciliation

- Merged current upstream `main` into an isolated PR worktree and passed targeted WebSocket regressions, 138 deployment tests, 24 release automation tests, 32 licensing tests, 8 Terraform import tests and Actionlint. The full local WebSocket package exceeded its 10-minute test timeout during SQLite WAL fsync; no assertion failure was observed. Hosted CI on the merged SHA is still required.
- Corrected the four GitHub deployment/publication Environment branch policies to Selected branches and tags with exactly `main`; preserved reviewers, no-self-review and no-admin-bypass. The code's live Environment verifier passed for all four.
- Public DNS now resolves DEV/STAGE through two public resolvers and the VPS resolver. HTTPS is still broken for both new names (TLS internal alert); the live Caddyfile is unchanged and does not contain DEV/STAGE routes. Production and orchestration TLS remain healthy.
- VPS unprivileged SSH confirms 1 vCPU, 1,967 MiB RAM, 7.2 GiB free; isolated backup verification remains failed and Docker/root logs are inaccessible because no sudo credential is currently stored in the local Secret Service helper. No host mutation, deployment or release activation.

- Require literal lowercase release-management opt-in. Assign the new reusable candidate alias only after provenance and both platform scans; leave the legacy alias untouched. Local registry E2E confirms fresh retry bytes and immutable alias conflict rejection; hosted scan and attestation remain required.
- Bind the STAGE acquisition receipt to the exact serialized, durably saved lease bytes rather than rereading the file after installation. 139 infrastructure, 25 release automation and 32 licensing tests passed.

## Production forward-version admission

- Refuse a lower or unidentifiable image version before production mutation; require candidate version to match its authenticated release tag and retain existing independent approval and immutable digest constraints. Equal versions remain permitted under existing gates. Existing exact predecessor recovery is unaffected.
- 141 infrastructure tests, real isolated Docker version metadata comparison and the signed promotion/receipt-retry prefix passed. Synthetic labels and cached app image were used; no live image identity or migration compatibility acceptance claimed.

## Maintenance evidence custody

- Preserve the prior deployment observation before periodic maintenance and link the private history record from snapshot and deployment state. Persist the history directory entry on each attempt and refuse downtime when history retention fails. Old promotion receipts remain historical evidence only.
- 144 infrastructure tests and 25 release automation tests passed. Real isolated signed promotion and PROD maintenance confirmed retained evidence, same-container restart and old-receipt refusal; later full maintenance/restore E2E remains pending.

- Sync the STAGE history parent directory on both initial creation and retry before replacing an expired or revoked lease. Regression confirms two successive injected sync failures preserve the previous lease and a subsequent successful retry retains exact old bytes. 145 infrastructure, 26 root-container STAGE and 25 release automation tests passed.

- Recheck the STAGE lease identity and expiration after the final observation before returning review acceptance. Clarify immutable alias retry behavior: existing agreed aliases are rescanned, not rebuilt. 146 infrastructure, 27 root-container STAGE and 25 release automation tests passed.

- Distinguish Docker budget admission refusal before process creation from a possibly submitted candidate operation. Recover the exact predecessor only in the former case, preserving existing fencing for all uncertain execution failures. 148 infrastructure and 25 release automation tests passed; the targeted real isolated Docker recovery regression passed using a cached application image. Full exact-head E2E remains required.

## Public HTTPS acceptance

- Require canonical production HTTPS health and expected version before recording ready and on exact receipt retry. Independently verify from the runner before evidence upload; require the successful step during publication. Preserve existing post-execution recovery fencing.
- 152 infrastructure and 25 release automation tests, actual local TLS verification, and targeted isolated Docker failure/retry prefixes passed. Full exact-head E2E and live route acceptance remain required.

- Preserve the original production reference and recovery-required fence after an unconfirmed predecessor stop; do not automatically restart or begin backup/promotion while the daemon outcome is uncertain. Distinguish confirmed stop and pre-submission refusal from an ambiguous failure. All 153 infrastructure and 25 release automation tests passed; the new isolated Docker scenario uses a real completed stop with injected lost acknowledgement, and is included in CI. Full exact-head E2E and real daemon late-completion timing remain unverified.

- Refuse a known main/tag mismatch before candidate dispatch; independently verify the actual release checkout and canonical tag at admission. Record the returned run ID for diagnostics while retaining strict post-dispatch identity checks. Five regression failures reproduced on old code; 153 infrastructure and 25 release automation tests and Actionlint passed. Historical source selection is still unsupported; the source/workflow binding migration remains open.

## Public health verifier argument regression
- Assert exact candidate platform image ID (distinct from the OCI index and predecessor), no verifier call before candidate execution, and exact target/image on receipt retry. No runtime changes.
- 153 infrastructure tests and 25 release automation tests passed; both isolated incorrect-input mutations failed as expected. Full disposable Docker promotion and restore E2E passed on the cached 1.1.0 fixture image, with named resources removed. Hosted exact-head and VPS acceptance remain pending.

## Release source checkout continuity
- Export the admitted Git tree identity and check the exact clean commit/tree in seven direct release jobs and all sixteen source-consuming reusable CI/Security job definitions. Preserve the existing same-dispatch-SHA policy, ordinary CI behavior and fail-closed aggregate gates.
- 27 release automation, 153 infrastructure, 32 licensing, 14 version metadata and one file-mode test passed. Both new coverage regressions failed on their respective previous implementations. Actionlint, offline pinned zizmor at the configured threshold, parsed workflow preservation and diff check passed. Hosted reusable workflow execution and historical-source attestation migration remain pending.

## Periodic maintenance stop acknowledgement
- A failed or unconfirmed Docker stop now persists a recovery fence instead of entering automatic same-container restart; the previous record remains archived. A subsequent maintenance attempt refuses until operator reconciliation. Applies to all three contours; acknowledged-stop backup recovery unchanged.
- 154 infrastructure and 25 release automation tests passed; all 12 new negative cases failed before correction. Actual disposable Docker lost-acknowledgement E2E passed on cached application image 1.1.0. No live VPS test or mutation.

## Client manifest original attestation identity
- Bind verified client-manifest provenance at retention and publication to the original candidate release run and attempt through the GitHub-issued certificate invocation URI. Refuse missing/mismatched identity without fallback; preserve immutable OCI reuse and existing source/signer policy.
- 158 infrastructure and 27 release automation tests, actionlint, Bash syntax and diff check passed; actual workflow shell steps exercised with local bundle fixtures and synthetic CLI output. Hosted attestation validation and historical-source protocol remain pending.

## Fresh OCI attestation invocation
- Require a newly built OCI digest's verified attestation certificate to match the exact build run and attempt; fail closed on invalid fresh/reuse disposition. Preserve immutable reuse and its existing source/signer provenance checks, without rewriting the original invocation.
- 160 infrastructure, 27 release automation, six focused provenance tests, actionlint, Bash syntax and diff check passed. Ten previous-code regression failures reproduced. Actual hosted attestation verification and the versioned historical-source protocol remain pending.

## Versioned OCI build invocation custody
- Candidate and client manifest schema 2 retain the verified OCI build invocation independently of the acceptance attempt, with exact downstream re-verification and no legacy fallback. Reuse refuses conflicting returned certificate invocation identities. Coordinate runner/host schema upgrade and obtain fresh approval before activation; no historical source enabled.
- 163 infrastructure and 27 release automation tests passed; actual disposable DEV/STAGE rollout/restore and SSH/sudo boundary E2E passed. Corrected an earlier PROD E2E test variable shadowing bug; corrected full PROD and stop-uncertainty reruns remain unverified due to intermittent pinned utility pull failures. Hosted attestation compatibility and full exact-head gates remain pending.

## Mandatory signed release source binding
- Require GitHub SLSA and an exact custom source-binding predicate for each fresh/reused OCI subject and client manifest, with the original certificate invocation and trusted current-source workflow identity. Refuse missing/conflicting binding; no re-attestation of reuse or historical-source admission yet.
- Fix schema-2 identity propagation in the real local registry E2E, including original build identity across acceptance attempts. 166 infrastructure, 27 release automation tests, actual local multiarch registry E2E and real hosted nonrelease online dual-predicate fixture passed. Real release OCI/client issuance and exact-head hosted gates remain pending.

## Explicit source/workflow identity custody
- Schema 3 carries the selected source SHA, acceptance workflow SHA and original OCI build workflow SHA separately. Require explicit identities at provenance verification and preserve them through signed acceptance and publication. Historical admission remains closed; legacy schema records are historical evidence only.
- 168 infrastructure and 27 release automation tests passed; actual DEV/STAGE/PROD, stop-uncertainty, SSH/sudo and registry E2E passed. Real hosted split-SHA online verification passed for a synthetic nonrelease file. Real release and live VPS acceptance remain pending.

## Explicit checkout roles
- Admit and propagate distinct source/workflow commit and tree fields; bind each reusable CI/Security and release job to its intended checkout role. Runtime acceptance and workflow/SARIF policy checks use trusted workflow identity. Historical source admission remains closed until mixed source/policy and credential-bearing builds are isolated.
- 168 infrastructure, 28 release automation, actionlint and real nonrelease reusable/direct hosted Linux/Windows checkout fixtures passed. Actual release and historical build/scan execution remain unverified.

## Client build/signing isolation
- Split unsigned Android/Windows build jobs from fresh trusted signing runners. Require exact same-run artifact ID, raw ZIP SHA-256 and expected regular files before signing; preserve final attempt-qualified artifacts and licensing notices. Reject incomplete signing configuration, verify signatures, and keep historical admission closed.
- 168 infrastructure, 29 release automation, five custody tests, actionlint and real hosted isolated synthetic artifact handoff passed. Actual Android APK signing with disposable key passed locally and hosted; Windows optional unsigned and partial-configuration refusal passed hosted. Actual configured Authenticode signing/timestamp and real application release acceptance remain pending.

## Isolated source SBOM custody
- Source SBOM generation runs with read-only checkout and no signing/attestation/registry privileges. Trusted publication preparation receives the exact same-attempt artifact ID and checks its SHA-256 and expected CycloneDX file before custody. Downstream requires successful producer and transfer steps. No legacy fallback or historical admission.
- 171 infrastructure, 28 release automation tests, actionlint, actual pinned Trivy scan/transfer and synthetic hosted artifact ID transfer passed. Fixed disposable scanner cache ownership and confirmed cleanup. Full release and live VPS remain unverified.

## Isolated OCI build and privileged registry custody
- Read-only alias planning, credential-free OCI archive export and trusted publication runner. Exact same-attempt raw artifact custody, bounded graph/label/evidence validation and safe OCI layout reconstruction before registry login; pinned regctl is scanned under the existing vulnerability policy, copies without changing the index digest. Reuse preserves original evidence; no historical admission or fallback.
- 171 infrastructure, 42 release/signing/OCI, 35 licensing tests, actual registry E2E, hosted synthetic authenticated OCI transfer and hosted copier security gate passed. Full real release and live VPS remain unverified.

## Trusted release scanner policy
- Gitleaks and YARA-X run trusted policy against separately verified source; release Gitleaks refuses unapproved ignore file and inline suppressions. Exact public RFC vector exception and one redacted historical synthetic OCI fixture finding, with no broad exemptions. Other Security jobs unchanged and historical admission still closed.
- 171 infrastructure, 43 release/signing/OCI, 35 licensing and seven Gitleaks tests, actual Gitleaks source/history and YARA-X scans, hosted separate checkout and ordinary-event fixtures passed. Full hosted release scan, remaining Security policy separation and VPS acceptance remain unverified.

## Independent clean-source scanner gate
- Require a separate clean-source Trivy vulnerability/misconfiguration check in Security alongside existing resolved-dependency scans. Explicit source scanner configuration, read-only source mounts and separate report directories; preserve license cache access, existing check/artifact names and historical source refusal.
- 171 infrastructure, 45 release/signing/OCI, 35 licensing and seven Gitleaks tests passed. Actual hosted clean scan, two 944-component SBOMs and source-only license report passed. Local scanner passed, but auxiliary cross-report `bom-ref` comparison failed because the pinned writer generates UUID references; no semantic equality claim. Full resolved license scan and real release remain unverified.

## CodeQL SARIF gate correctness
- Correct query-pack extension rule resolution and fail-closed report validation. Require all four successful language reports, strict archive digest verification and exact release-attempt artifacts; log counts without duplicating finding details. Existing threshold, queries and scanner unchanged.
- 12 SARIF, 171 infrastructure, 45 release/signing/OCI, 35 licensing and seven Gitleaks tests passed. Reprocessing two actual hosted SARIF sets exposes six previously uncounted high-severity scanner findings per run. Review and remediation required before merge. No historical admission or real release.

## Web CodeQL remediation
- Harden package notice/manifest file custody; preserve localization filename selection without ambiguous regex; parse media-preview URL components and restrict provider-specific classification. Four web results addressed in code, no findings suppressed. Android findings remain open.
- Nine license inventory, 630 web unit, 57 Node security, 35 licensing policy tests, typecheck, production build, real license collection and 178 Firefox client-flow checks passed. Exact-head CodeQL clearance remains pending.

## Origin-scoped Android bridge v3
- Replace the origin-blind native interface with exact-origin/main-frame, document-bound asynchronous native messaging; retain installed v2 APK compatibility in the web bundle, require server-first v3 migration, and await native acknowledgements without automatic duplicate writes. No CodeQL exception introduced.
- 28 Android unit tests, strict lint/build, 637 web unit and 57 Node security tests, typecheck, production build and 178 Firefox client-flow checks passed. Actual isolated offline Android WebView transport fixture passed twice and was removed. Full native app operations and exact-head CodeQL remain unverified. Previous four JS/TS findings cleared by actual hosted SARIF recheck; previous Java analysis failed to resolve dependencies due Maven HTTP 429.

## Original OCI attempt custody
- Independently discover and authenticate the original OCI workflow via exact completed Actions attempt and publisher steps; pin both cryptographic predicates to the discovered workflow SHA before accepting reuse. Historical admission remains closed, no digest-only fallback.
- 176 infrastructure, 45 release, 35 licensing, 12 SARIF and seven Gitleaks tests passed. Real hosted nonrelease cross-run attestation/metadata fixture passed; no actual release OCI verified. Prior exact-head CodeQL now reports one remaining contextual WebView JavaScript rule, no suppression.

## Explicit release dispatch reservations
- Pin the release manager policy checkout to its workflow commit and independently reserve the selected source and observed release workflow SHA. Require an exact paired reservation when supplied; historical admission still refused. No change to release or activation permissions.
- 176 infrastructure, 46 release, 35 licensing, 12 SARIF and seven Gitleaks tests passed. Actual hosted read-only checkout/admission fixture passed; no actual release dispatched.

## CI OCI selected-source revision
- Both CI container builds now use the selected source revision, check exact HEAD and tracked source integrity, and verify revision labels in both platform configs and the loaded image. Historical admission remains closed.
- 176 infrastructure, 47 release, 18 OCI platform, 35 licensing, 12 SARIF and seven Gitleaks tests passed. Actual isolated dual-platform build/reload and rejection cases passed; final repeat exit 0 with verified cleanup. Full application and hosted release builds remain unverified.

## CodeQL release report custody
- Require exact source/workflow SHA and tree, run/attempt, language and SHA-256 report identity for each release SARIF artifact. Preserve raw report bytes and existing severity threshold; reject legacy or mismatched evidence. Ordinary CI unchanged; historical admission still refused.
- 14 SARIF, 176 infrastructure, 47 release, 35 licensing and seven Gitleaks tests passed. Exact producer/gate exercised on copies of actual retained reports; the existing finding remains blocking. Hosted synthetic producer fixture passed on Linux and Windows. No fresh full CodeQL analysis or independent proof of source execution.

## Security dependency inventory lifecycle boundary
- Disable npm lifecycle execution only in dependency and licence inventory jobs, explicitly retain development dependencies, and recheck selected HEAD and tracked source integrity before Trivy scans. Application build/test unchanged.
- 176 infrastructure, 48 release, 14 SARIF, 35 licensing and seven Gitleaks tests passed. Actual isolated npm lifecycle regression, identical package graph and 123 manifest digests, identical 180 Web licence records and npm audit exit 0 confirmed. Remaining source-tool execution isolation and historical admission are not complete.

## Selected Git version metadata validation
- Trusted release admission checker validates exact selected commit/tree/tag using bounded regular Git metadata blobs, without executing selected source code or changing the trusted checkout. Existing version policy and historical admission refusal retained.
- 15 version, 49 release, 176 infrastructure, 14 SARIF, 35 licensing and seven Gitleaks tests passed. Actual earlier compatible Git tree accepted; incompatible old metadata, incorrect tag and incorrect tree refused. No real release dispatched.

## Current-instance publication authorization primitive
- Add separately signed private current-production observation bound to exact public promotion evidence, workflow run/attempt/purpose, and successful maintenance history. Refuse stale approval after restart; verify fresh independent review without redeployment. No workflow integration or live authority changes yet.
- 180 infrastructure and 49 release tests passed. Full actual isolated three-contour Docker E2E passed, including denial of pre-maintenance authorization and acceptance of a freshly signed observation. No real release publication.

## Restricted publication verification and persistent hold
- Require fresh independently signed current production authorization through a separate observation-only SSH boundary before both publication jobs. Persistent operator-owned hold fences supported production promotion and maintenance until explicit reconciliation; recreation invalidates previous signatures. No live provisioning or activation.
- 185 infrastructure, 49 release, 15 version, 14 SARIF, 35 licensing and seven Gitleaks tests passed; actual isolated sshd/sudo suite and complete three-contour Docker E2E passed. Actual configured host/remote publication acceptance remains outstanding.

## Exact publication receipts and runner SSH refusal coverage
- Refuse JSON scalar-type substitutions in the publication receipt, including nested invocation identities. Extend the isolated SSH suite with the actual runner transport for both publication purposes, host-key and client-identity failures, and pre-transport context refusals.
- 186 infrastructure and 49 release tests passed; the actual isolated SSH refusal suite passed. Successful integrated verification against running production-like infrastructure remains untested.

## Explicit Docker image identity store contract
- Refuse unsupported Docker image stores before DEV/STAGE/PROD target access instead of conflating OCI manifest and config digests. Preserve existing signed evidence and identity checks; no automatic daemon changes.
- 188 infrastructure and 49 release tests and actual full three-contour Docker E2E passed. Actual fresh Ubuntu guest classic Docker install preserved packages, exact config digest and application HTTP/DB health. Positive full publication gateway acceptance remains outstanding.
- Exact host guard tested against actual fresh classic and default containerd-backed Docker 29 guests: supported store accepted, unsupported store refused.

## Configured publication gateway and CI runtime store preparation
- Build actual current 2.3.0 app and verify configured isolated VM gateway with actual immutable pull, TLS health, OpenSSH signatures, both restricted runner purposes and negative invocation/approval/hold cases. Synthetic release metadata; no live or external publication.
- Prepare classic Docker store only on empty disposable GitHub-hosted CI/candidate-runtime runners before workload or credentials; preserve unrelated configuration and rollback on failure. Actual isolated containerd-to-classic switch and idempotence passed; six additional tests, 188 infrastructure and 49 release tests passed. New hosted CI acceptance pending.
