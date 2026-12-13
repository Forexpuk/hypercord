# Bundle revision rollback guard and authenticated snapshot — 2026-12-13

## Reason

Revision CAS in the current application is insufficient if an older image can reuse the persistent SQLite volume. An older image ignores the new request field and may update ciphertext or register a PQC public key without advancing `bundle_revision`. A later re-upgrade could then accept a stale client's expected revision and overwrite newer key material. The public prelogin endpoint must also not disclose the cumulative bundle-write counter.

## Store and database guard

- Preserved the transaction-scoped SQLite CAS guard: the `BEFORE UPDATE` trigger requires a matching row in `bundle_revision_write_authorizations` and exactly one revision increment; the `AFTER UPDATE` trigger consumes the authorization.
- Any change to `enc_key_bundle`, `bundle_version`, `sync_key`, `kdf_salt` or `pqc_kem_pubkey` without that authorization is rejected. Legacy application images cannot create the authorization row and therefore fail closed at the database boundary.
- The guard table and both triggers are installed/verified during store migration before the server starts accepting requests. Startup also treats any persisted one-shot authorization row as rollback/restore residue, invalidates all snapshots and rebuilds the authorization table before serving traffic.
- On startup, the store verifies the authorization table and both trigger definitions. If any element is missing or incomplete (for example after restoring a pre-guard volume), it advances all user revisions, rotates a cryptographically random 128-bit restore generation and reinstalls the guards in one SQLite transaction. This invalidates snapshots that may have been used by an unguarded writer, even if a restored numeric revision collides with one previously observed by a client.
- Every CAS permit is bound to both the expected numeric revision and the current restore generation. The generation is checked inside the same SQLite transaction as the write; stale generations are rejected even when the numeric revision matches.
- `UpdateUserBundleVersionWithRevision` performs strict CAS when an expected revision is supplied. For legacy callers that omit it, the new server serializes the write against the current database revision and advances the counter, preserving the old API contract without claiming stale-client protection. `UpdateUserBundleVersion` remains a functional revisionless compatibility wrapper; new internal callers should use the revision-aware method.
- Added `Store.InvalidateBundleRevisionsAfterRestore` and `hypercord-server --invalidate-bundle-revisions-after-restore`. The offline command runs normal migrations first, repairs a missing/altered guard, clears stale one-shot authorizations, advances every user's revision and rotates the restore generation even when the restored backup already contains valid guards.
- The deployment image declares its bundle-guard capability in OCI metadata. Deployment refuses images below guard version 2 before downtime; automatic rollback is allowed only to a compatible image. If the previous image cannot enforce the guard, the failed container is removed and the service remains stopped for operator recovery rather than reopening an unsafe write path.

## API and client

- CAS-aware Web bundle writes and v1→v2 migration include `expected_bundle_revision` and `expected_bundle_revision_generation`; stale revision or generation returns 409 with the current pair. Revisionless bundle PUTs remain accepted for older clients and advance the revision atomically, but they do not detect stale client snapshots. PQC enrollment always requires its source revision.
- Added authenticated `GET /api/users/me/bundle` returning ciphertext, format version, KDF salt, current revision, restore generation and explicit `bundle_cas_version=2` capability from the authenticated account.
- Removed `bundle_revision` from unauthenticated `GET /api/auth/prelogin`; login responses and authenticated status/snapshot endpoints retain it.
- Web legacy migration, room-key CAS writes and PQC enrollment preflight the authenticated snapshot/capability before sending a mutation. If an older application image lacks the endpoint/marker, the client refuses to write. Lost-response reconciliation fetches the authenticated snapshot instead of calling prelogin.
- Web room-key reconciliation installs only a bundle revision newer than the active session, retries transient transport/HTTP failures with bounded exponential backoff, and re-runs reconciliation when browser connectivity returns. It retains the original caller room-key delta across retries so a concurrently enrolled ML-KEM seed from the authenticated latest snapshot is preserved without being mistaken for caller-modified account key material. Deterministic authorization and validation failures are not retried.
- PQC enrollment verifies that the first authenticated bundle snapshot preserves every room key already accepted by the active session before the first write. Exact idempotent PQC retries must also carry the current restore generation; a pre-restore retry is rejected even if the restored public key and ciphertext happen to match byte-for-byte.

## Verification

- Store regression simulates a legacy image write (including a writer that increments the revision without checking it) against the installed trigger and confirms it is rejected.
- Store rollback regression drops the guard, simulates a legacy write, reruns migrations and verifies all revisions are advanced before the guard is restored; a pre-rollback snapshot is then rejected.
- Store restore regression confirms `InvalidateBundleRevisionsAfterRestore` advances revisions and rotates the generation even while the trigger is present; a request using the old generation is rejected while a request with the same numeric revision and new generation is accepted only when its exact state is still current.
- PQC store/API regressions confirm an exact retry from a pre-restore generation is rejected, including when the restored public key and ciphertext are identical; an exact retry using the current generation remains read-only and idempotent.
- System `call_ended` messages are checked against the current room-key epoch in the same transaction as insertion; exact pre-rotation retries remain idempotent. An epoch-leading MCP room-key index keeps the maximum-epoch check bounded as grant history grows.
- API E2E confirms CAS writes reject stale revisions, legacy revisionless writes remain compatible and advance the counter, a later CAS client detects that legacy write, authenticated bundle snapshot works, unauthenticated snapshot is rejected, and prelogin does not expose the revision/capability.
- PQC API E2E confirms stale enrollment conflict, exact-payload idempotence and atomic revision advancement.

## Operational requirement

Application-image rollback is supported only when the previous image advertises guard version 2 or newer: the database trigger remains on the persistent volume and blocks legacy bundle/PQC writes. A rollback to an older image is deliberately refused and leaves the service stopped. Database restore is a separate operation and must run the one-shot maintenance command from a CAS-aware image before the service is started; this rotates the restore generation as well as advancing numeric revisions. The SQL script remains available only as a low-level option for databases whose CAS authorization table is already present; backups that predate the guard must use the CLI so it can repair the schema before invalidation. The future private `hypercord-operations` repository must include this step in its restore workflow and retain evidence of completion.


## Verification continuation — 2026-12-13

- Go module: `go test -parallel=1 ./... -count=1 -timeout=360s` and `go vet ./...` passed across all 21 packages. Targeted race-enabled CAS/PQC store and API tests passed.
- Web: `npm test` passed (86 Vitest files, 643 tests; 57 Node security tests), `npm run typecheck`, `npm run build`, and the license inventory tests passed. `npm audit --audit-level=high` reported zero vulnerabilities. `npm run license:collect` found 13 browser packages and no missing license metadata or notices.
- Repository policy checks: Python licensing (11), Android notice collection (11), and OCI platform verification (17) tests passed.
- Android: strict dependency verification, `:app:lintDebug`, `:app:testDebugUnitTest`, and `:app:assembleDebug` passed. Linux: `cargo test --locked` passed (8 unit tests and 1 CLI integration test).
- Live Firefox + server E2E passed both browser scenarios. The test proxy committed the encrypted-bundle PUT, dropped its HTTP response, then dropped the first authenticated reconciliation GET response; both clients recovered through bounded room-key synchronization retry and installed the committed key before sending. PQC enrollment response-loss recovery also passed. MCP, Kanban, Web protocol, typing-indicator, and modular-chunk E2E passed.
- `TestWebBrowserSmokeEdgeE2E` was skipped because `msedge.exe` is unavailable on the Linux test host. Windows-native execution remains covered by the Windows CI job, not by this local run.
- No product version bump or release was produced by this maintenance change.


## Latest verification — 2026-12-13

- Final local Go working tree: `TMPDIR=/dev/shm go test -parallel=1 ./... -count=1 -timeout=360s` passed across all 21 packages; `go vet ./...` and `gofmt -l .` passed. Race-enabled Store regressions for restore generation/rollback/PQC exact retry and the API PQC E2E passed.
- Web working tree: TypeScript typecheck, 85 Vitest files / 627 tests, 57 Node security tests and Next.js production build passed. `npm audit --audit-level=high` reported 0 vulnerabilities.
- Deployment rollback suite `bash deploy/tests/remote-deploy.test.sh` passed, including rejection of an unsupported new image before downtime and refusal to restart an unsupported rollback image. `bash -n` passed for both changed deployment scripts.
- `gitleaks dir --no-banner --redact .` scanned the working tree and reported no leaks. `git diff --check` passed. The release-automation metadata suite passed all 15 tests after updating its OCI source-label assertion to the canonical `Forexpuk/hypercord` source and checking the new CAS-guard label. ShellCheck is not installed on this host.
- Real Firefox + Go server E2E passed `fresh` and `offline-migrated-monitor`; MCP, Kanban, Web protocol, typing-indicator and modular-chunk scenarios passed. Edge smoke was skipped because Microsoft Edge is unavailable on the Linux host.
- GitHub CI for the previous pushed head passed the Go, Web, Android, Windows, Linux, container, integration, quality and security gates. The CodeRabbit check failed before review execution because its trial quota was exhausted; it is not one of the main ruleset's required checks. The new commit must receive fresh CI after push and be up to date with `main` before merge.
- No release or product version bump was produced.
