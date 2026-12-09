# Offline monitor migration staging command

This experimental operator command stages an identity move on an **existing,
closed, standalone SQLite snapshot**, not the active service database. It is
not a startup migration, API endpoint, deployment automation or full-service
backup utility. It must not be used until the target release and maintenance
procedure have been reviewed.

Build from the reviewed server source:

```sh
cd server
go build -o monitor-migrate ./cmd/monitor-migrate
```

With the service and all writers stopped and fenced against restart, prepare
and verify a consistent SQLite snapshot (for example using SQLite's VACUUM
INTO on the stopped database). Use a private, trusted directory, and secure
the complete service backup separately. The input file must be a regular
standalone rollback-journal SQLite database with no WAL, SHM or journal
sidecars. A copy of the main file of a WAL database is not sufficient.

Run the plan first:

```sh
./monitor-migrate --source /private/snapshot.db --operation forward
```

The plan actually runs the identity transaction on a disposable copy. It
prints a JSON receipt without settings, secret values or arbitrary SQL
errors. Review the identities, enabled state and source SHA-256. The plan
does not persist a staged result.

To stage the reviewed operation, supply the source hash reported by the plan
and a **new, nonexistent** output directory under a private trusted parent:

```sh
./monitor-migrate --source /private/snapshot.db --operation forward \
  --apply --expect-sha256 REVIEWED_LOWERCASE_SHA256 \
  --output /private/new-stage
```

A successful command creates a mode-0700 directory containing:

- `backup.db`: a byte-identical copy of the input snapshot.
- `hypercord.db`: the staged database with the moved monitor identity.
- `result.json`: the successful operation receipt, including source and
  staged SHA-256 digests.

Files are created with mode 0600. The source file is never opened for writing.
The command does not install the staged database, restart the service or
grant any authority to the external pet. A successful exit and matching
receipt/file digests are required before considering the output usable. Do
not use an incomplete directory left by process termination. The receipt is
a local verification record, not a signature or deployment authorization.

The command accepts only the exact bundled monitor manifests for the
reviewed forward/reverse pair. It rejects identity collisions, stale source
hash, dependent declarations, unexpected schema relationships/triggers and
integrity failures. It does not initialize or upgrade the database schema.
The closed-snapshot contract is mandatory; hash rechecks are not a process
lock and do not guarantee exclusion of concurrent writers.

To preserve post-cutover changes during rollback, take a **new** consistent
snapshot of the stopped canonical database and repeat the plan/apply sequence
with `--operation reverse`. Do not reuse the original pre-cutover snapshot
unless the recovery point intentionally discards later changes. A previously
staged backup is not a complete service backup: external files, keys and
configuration require independent recovery validation. Do not start an
unverified old server on a canonical database. After staging, verify the
compatible release in isolation before any separately approved installation.

## Packaged command

The candidate release workflow builds Linux amd64 and arm64 binaries named
`hypercord-monitor-migrate-linux-amd64` and
`hypercord-monitor-migrate-linux-arm64` for the immutable versioned release.
Check the published release's SHA256SUMS and applicable build provenance
before use. The matching server container includes
`/app/hypercord-monitor-migrate`; its ordinary server entrypoint is unchanged.
Use a release matching the reviewed monitor manifest and maintenance policy.
This describes the packaging contract, not a claim that a release has
already been published.

The container CI exercises the actual packaged operator command on private
synthetic snapshots, with the network disabled, read-only root filesystem,
no capabilities and a non-root user. Never bind an active service data
directory as the migration source. The output must go to a new private
directory writable by the selected container user. No new service
permissions are required for an offline copy.

Current scope: Linux amd64/arm64 packaging candidate, synthetic SQLite and
reviewed monitor manifest versions only. Full service backup and recovery,
deployment authorization and arbitrary old-version migration are separate
gates.
