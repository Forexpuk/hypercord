# Encrypted off-site deployment archive copies

## Scope and recovery objectives

This opt-in procedure copies an existing, consistent offline deployment archive into a restic repository. It does not read a live SQLite database, stop containers, modify deployment, delete local backups, initialize an unknown repository automatically, or prune remote snapshots. The local deployment archive is still the primary input. A successful transfer is not proof of a successful disaster recovery.

Deployment archives are currently created only during deployments. A daily transfer cannot provide a 24-hour recovery point objective when no new source archive is created. Establish a separate consistent snapshot schedule and an approved maintenance window or an application-aware online backup design before committing to an RPO. Monitor the age of the source archive, latest verified off-site snapshot and last successful restore drill; alert on missed targets or failures.

The archive covers the application data volume, not the complete host. Separately protect the matching release/image digest, deployment configuration, environment and Firebase credentials, Caddy/TURN state, deployment keys and host configuration according to their sensitivity and recovery requirements. Do not copy secret files into Git, logs or plaintext storage. Ensure application E2EE recovery material is handled according to the existing security model.

## Provisioning (operator action)

- Install a supported, maintained restic package from a trusted source on the backup host. The helper is tested locally with restic 0.18.1. See the [restic manual](https://restic.readthedocs.io/en/stable/).
- Provision a separate storage account or backup server outside the production failure domain. Prefer an append-only REST repository or independently enforced retention/immutable storage. Ordinary SFTP alone does not prevent deletion by a compromised production credential. Keep retention/prune credentials separate and do not configure automated `forget` or `prune` on production.
- Verify the storage endpoint and SSH host key out of band when using SFTP, use a dedicated account/key, and require strict host-key checking. Never use an embedded password in the repository URL.
- Store the repository location and randomly generated repository password in separate owner-only files in a private root-owned directory. Escrow the password and independent recovery credentials outside production; losing them can make recovery impossible. Do not print these files or place them in Git.
- Initialize the explicitly selected new repository once using the backup identity. Verify the destination before any upload. Example commands below assume a root shell, the default deployment directory and a previously provisioned repository file at `/etc/hypercord-backup/repository` (e.g. `sftp:hypercord-backup:/srv/backup/hypercord`) and password file at `/etc/hypercord-backup/password`, both mode `0600`. The corresponding SSH configuration and pinned host key must already exist. These are placeholders, not actual production credentials or destinations.

```bash
umask 077
restic --no-cache --repository-file /etc/hypercord-backup/repository \
  --password-file /etc/hypercord-backup/password init
```

Run `init` only for a new repository, never as an automated error recovery action. Check the existing repository instead when reusing one.

## Transfer an existing archive

Select the exact verified archive name from `/opt/hypercord/backups` (do not infer freshness from the name alone). Directory mode must be `0700`; the archive must be owned by the invoking operator (root in production), mode `0600`. Use an approved checkout of the helper, kept root-owned and non-writable by other users. The application/deployment directories and lock must remain trusted and root-controlled.

```bash
bash /path/to/approved/deploy/offsite-backup.sh \
  /opt/hypercord hypercord-data-YYYYMMDDTHHMMSSZ.tar.gz \
  /etc/hypercord-backup/repository /etc/hypercord-backup/password
```

Replace `YYYYMMDDTHHMMSSZ` with the actual archive timestamp.

For the STAGE-gated production transaction, the archive is instead named
`data-<eight-character-suffix>.tar.gz` and the private
`/etc/hypercord/production/promotion.json` backup record contains its
relative path, SHA-256 and (for newly generated archives) capture timestamp.
Supply the exact archive basename and recorded 64-character lowercase
hexadecimal SHA-256 as the fifth argument. The new name format requires
that checksum; the legacy timestamp format remains compatible with four
arguments. The checksum is checked on the staged copy before any restic
upload. Select the actual record under trusted operator custody; do not
compute a new checksum of an unknown archive to bypass this verification.
This helper is still scoped to the production application directory and
its existing `deploy/.deploy.lock`; it is not a shared-contour backup
scheduler. The helper acquires the existing deployment lock in shared non-blocking mode, stages a private stable copy (reflink when supported), releases the deployment lock before network I/O, validates the tar archive, and invokes restic with the archive on stdin. Allow enough local space for one extra archive when reflinks are unavailable. A deployment attempting to start during the short staging operation may fail its non-blocking lock and must be retried. No archive is deleted by the helper. Any non-zero restic status is a failure, including partial backups; do not mark the archive as protected on such a result. Interrupted temporary staging directories must be inspected and removed only when no backup process uses them.

Schedule repeated transfers only after provisioning the destination and agreeing on source snapshot freshness, monitoring and recovery objectives. Avoid overlapping scheduled runs and do not put remote retention/prune credentials on the source host.

## Verify and restore on an independent recovery host

With the independently escrowed repository credentials, list the snapshots, identify the exact successful snapshot ID, and run a full data check according to your verification schedule (full checks consume storage bandwidth):

```bash
umask 077
restic --no-cache --repository-file /etc/hypercord-backup/repository \
  --password-file /etc/hypercord-backup/password snapshots --tag hypercord-data
restic --no-cache --repository-file /etc/hypercord-backup/repository \
  --password-file /etc/hypercord-backup/password check --read-data
```

Select the exact snapshot and archive name. Restore only into a new private working directory, never directly into the live application volume. Example (replace the values before running):

```bash
umask 077
recovery=$(mktemp -d)
snapshot=REPLACE_WITH_EXACT_SNAPSHOT_ID
archive=hypercord-data-YYYYMMDDTHHMMSSZ.tar.gz
restic --no-cache --repository-file /etc/hypercord-backup/repository \
  --password-file /etc/hypercord-backup/password dump "$snapshot" "/$archive" \
  > "$recovery/$archive.part" &&
tar -tzf "$recovery/$archive.part" >/dev/null &&
mv -- "$recovery/$archive.part" "$recovery/$archive"
```

Inspect archive entries before extraction; do not extract untrusted archives as root. On an isolated recovery host, restore into a fresh volume using the matching application version, verify SQLite integrity, attachments and application workflows, and measure recovery time. Preserve the current production volume and follow a separately approved rollback/cutover procedure before any live restore. Keep the recovered files private and clean them up securely according to the data retention policy.

## Regression test

`bash deploy/tests/offsite-backup.test.sh` uses a disposable local restic repository, synthetic SQLite data and a binary attachment, not production credentials or data. It verifies a full repository read, byte-identical archive recovery, SQLite integrity and content, attachment recovery, and failure on an unavailable repository, wrong password, unsafe archive permissions, a concurrent deployment, a symlink archive and corrupt gzip. It also verifies the newer archive name and mandatory recorded SHA-256, with real byte-identical recovery and full repository check. The test does not verify the actual off-site endpoint, transport configuration, remote retention or full application disaster recovery.
