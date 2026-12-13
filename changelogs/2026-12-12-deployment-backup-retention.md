# Deployment Backup Retention — 2026-12-12

## Reason

The deployment script previously pruned local backup archives by age after a successful health check. A successful new deployment does not establish that the older archive is no longer needed for forensic review, migration compatibility or recovery from a later-discovered defect. An implicit 14-day policy was not backed by a verified off-site retention schedule or owner-approved recovery objective.

## Changes

- Removed automatic age-based backup pruning from `deploy/remote-deploy.sh`.
- Removed `HYPERCORD_BACKUP_RETENTION_DAYS` from the deployment configuration example and its implicit default.
- Preserved prior archives after both successful and failed deployment/rollback paths.
- Documented that local backups accumulate until a separately reviewed retention and recovery policy exists; operators must monitor free space and must not delete archives solely by age.

## Verification

- `bash deploy/tests/remote-deploy.test.sh`: PASS; asserts prior backups remain after successful deployment and failed deployment/rollback.
- Shell syntax and ShellCheck 0.10.0: PASS.
- Encrypted off-site backup/restore fixture: PASS; encryption, repository check, byte-identical archive restore, SQLite integrity and attachment recovery.

## Operational limitations

- No automatic local backup retention window is currently enforced. Disk usage can grow until an owner-approved manual retention process is implemented.
- GitHub Actions artifact `retention-days` values remain active; this change does not disable GitHub's platform expiry.
- No live VPS, backup destination or production data was modified. A remote backup inventory and RPO/RTO acceptance still require the actual host and storage endpoint.
