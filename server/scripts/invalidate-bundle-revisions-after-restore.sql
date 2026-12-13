-- Optional low-level alternative for a restored database whose CAS authorization
-- table is already present. The service must be stopped while this runs.
-- For backups that predate the CAS guard, use the current server image's
-- --invalidate-bundle-revisions-after-restore command instead; it repairs and
-- verifies the authorization table and triggers before invalidating snapshots.
BEGIN IMMEDIATE;
DELETE FROM bundle_revision_write_authorizations;
UPDATE users
SET bundle_revision = COALESCE(bundle_revision, 1) + 1;
COMMIT;
