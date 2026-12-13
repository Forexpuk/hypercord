# Bundle revision rollback guard and authenticated snapshot — 2026-12-13

## Reason

Revision CAS in the current application is insufficient if an older image can reuse the persistent SQLite volume. An older image ignores the new request field and may update ciphertext or register a PQC public key without advancing `bundle_revision`. A later re-upgrade could then accept a stale client's expected revision and overwrite newer key material. The public prelogin endpoint must also not disclose the cumulative bundle-write counter.

## Store and database guard

- Preserved the transaction-scoped SQLite CAS guard: the `BEFORE UPDATE` trigger requires a matching row in `bundle_revision_write_authorizations` and exactly one revision increment; the `AFTER UPDATE` trigger consumes the authorization.
- Any change to `enc_key_bundle`, `bundle_version`, `sync_key`, `kdf_salt` or `pqc_kem_pubkey` without that authorization is rejected. Legacy application images cannot create the authorization row and therefore fail closed at the database boundary.
- The guard table and both triggers are installed/verified during store migration before the server starts accepting requests. Startup also treats any persisted one-shot authorization row as rollback/restore residue, invalidates all snapshots and rebuilds the authorization table before serving traffic.
- On startup, the store verifies the authorization table and both trigger definitions. If any element is missing or incomplete (for example after restoring a pre-guard volume), it advances all user revisions and reinstalls the guards in one SQLite transaction. This invalidates snapshots that may have been used by an unguarded writer.
- `UpdateUserBundleVersionWithRevision` performs strict CAS when an expected revision is supplied. For legacy callers that omit it, the new server serializes the write against the current database revision and advances the counter, preserving the old API contract without claiming stale-client protection. `UpdateUserBundleVersion` remains a functional revisionless compatibility wrapper; new internal callers should use the revision-aware method.
- Added `Store.InvalidateBundleRevisionsAfterRestore` and `hypercord-server --invalidate-bundle-revisions-after-restore`. The offline command runs normal migrations first, repairs a missing/altered guard, then invalidates every user's revision even when the restored backup already contains valid guards.

## API and client

- CAS-aware Web bundle writes and v1→v2 migration include `expected_bundle_revision`; stale values return 409 with the current revision. Revisionless bundle PUTs remain accepted for older clients and advance the revision atomically, but they do not detect stale client snapshots. PQC enrollment always requires its source revision.
- Added authenticated `GET /api/users/me/bundle` returning ciphertext, format version, KDF salt, current revision and explicit `bundle_cas_version=1` capability from the authenticated account.
- Removed `bundle_revision` from unauthenticated `GET /api/auth/prelogin`; login responses and authenticated status/snapshot endpoints retain it.
- Web legacy migration, room-key CAS writes and PQC enrollment preflight the authenticated snapshot/capability before sending a mutation. If an older application image lacks the endpoint/marker, the client refuses to write. Lost-response reconciliation fetches the authenticated snapshot instead of calling prelogin.
- Web room-key reconciliation installs only a bundle revision newer than the active session, retries transient transport/HTTP failures with bounded exponential backoff, and re-runs reconciliation when browser connectivity returns. Deterministic authorization and validation failures are not retried. This prevents a lost post-commit response followed by a failed reconciliation read from silently leaving the active device on an older room-key bundle.

## Verification

- Store regression simulates a legacy image write (including a writer that increments the revision without checking it) against the installed trigger and confirms it is rejected.
- Store rollback regression drops the guard, simulates a legacy write, reruns migrations and verifies all revisions are advanced before the guard is restored; a pre-rollback snapshot is then rejected.
- Store restore regression confirms `InvalidateBundleRevisionsAfterRestore` advances revisions even while the trigger is present.
- API E2E confirms CAS writes reject stale revisions, legacy revisionless writes remain compatible and advance the counter, a later CAS client detects that legacy write, authenticated bundle snapshot works, unauthenticated snapshot is rejected, and prelogin does not expose the revision/capability.
- PQC API E2E confirms stale enrollment conflict, exact-payload idempotence and atomic revision advancement.

## Operational requirement

Application-image rollback is supported: the database trigger remains on the persistent volume and blocks legacy bundle/PQC writes. Database restore is a separate operation and must run the one-shot maintenance command from a CAS-aware image before the service is started. The SQL script remains available only as a low-level option for databases whose CAS authorization table is already present; backups that predate the guard must use the CLI so it can repair the schema before invalidation. The future private `hypercord-operations` repository must include this step in its restore workflow and retain evidence of completion.
