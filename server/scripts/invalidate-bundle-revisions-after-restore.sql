-- Optional low-level alternative for a restored database whose CAS schema is present.
-- Stop every server process before running this transaction. Prefer the current
-- server image's --invalidate-bundle-revisions-after-restore command: it also
-- repairs/verifies the authorization table and triggers for older backups.
BEGIN IMMEDIATE;
CREATE TEMP TABLE _bundle_revision_restore_assertion (
  ok INTEGER NOT NULL CHECK (ok = 1)
);
DELETE FROM bundle_revision_write_authorizations;
UPDATE users
SET bundle_revision = COALESCE(bundle_revision, 1) + 1;
UPDATE server_meta
SET value = lower(hex(randomblob(16)))
WHERE name = 'bundle_revision_generation';
INSERT INTO _bundle_revision_restore_assertion (ok) VALUES (changes());
DROP TABLE _bundle_revision_restore_assertion;
COMMIT;
