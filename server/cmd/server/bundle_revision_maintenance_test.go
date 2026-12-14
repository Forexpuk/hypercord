package main

import (
	"os"
	"path/filepath"
	"testing"

	"hypercord/server/internal/store"
)

func TestInvalidateBundleRevisionsAfterRestoreRepairsGuardAndInvalidatesSnapshots(t *testing.T) {
	dataDir := t.TempDir()
	st, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateUserByAdmin(2, store.User{
		UserID:         "restore-user",
		Username:       "restore-user",
		Role:           "member",
		KdfSalt:        "restore-salt",
		AuthPubkey:     make([]byte, 32),
		IdentityPubkey: make([]byte, 32),
		BundleVersion:  2,
		EncKeyBundle:   `{"v":2,"before_restore":true}`,
	}, store.Device{DeviceID: "restore-device", UserID: "restore-user"}, nil); err != nil {
		t.Fatal(err)
	}
	before, err := st.GetUserByID("restore-user")
	if err != nil {
		t.Fatal(err)
	}
	// Simulate restoring a pre-CAS backup and then allowing an older image to
	// write the encrypted bundle before the current image is started.
	if _, err := st.DB.Exec(`DROP TRIGGER users_bundle_revision_write_guard`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`DROP TRIGGER users_bundle_revision_write_authorization_cleanup`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET enc_key_bundle = ? WHERE user_id = ?`, `{"v":2,"legacy_rollback_write":true}`, "restore-user"); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	if err := invalidateBundleRevisionsAfterRestore(dataDir); err != nil {
		t.Fatal(err)
	}

	reopened, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	after, err := reopened.GetUserByID("restore-user")
	if err != nil {
		t.Fatal(err)
	}
	if after.EncKeyBundle != `{"v":2,"legacy_rollback_write":true}` {
		t.Fatalf("restore maintenance unexpectedly changed the encrypted bundle: %q", after.EncKeyBundle)
	}
	if after.BundleRevision != before.BundleRevision+2 {
		t.Fatalf("bundle revision after guard repair and restore invalidation=%d, want %d", after.BundleRevision, before.BundleRevision+2)
	}
	if _, err := reopened.DB.Exec(`UPDATE users SET enc_key_bundle = ?, bundle_revision = bundle_revision + 1 WHERE user_id = ?`, `{"v":2,"stale_legacy_write":true}`, "restore-user"); err == nil {
		t.Fatal("restored database accepted a legacy writer after maintenance")
	}
}

func TestInvalidateBundleRevisionsAfterRestoreRequiresExistingDatabase(t *testing.T) {
	if err := invalidateBundleRevisionsAfterRestore(t.TempDir()); err == nil {
		t.Fatal("maintenance command accepted a missing database and could create an empty store")
	}
}

func TestInvalidateBundleRevisionsAfterRestoreRejectsEmptyDatabase(t *testing.T) {
	dataDir := t.TempDir()
	dbPath := filepath.Join(dataDir, "hypercord.db")
	if err := os.WriteFile(dbPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := invalidateBundleRevisionsAfterRestore(dataDir); err == nil {
		t.Fatal("restore maintenance accepted an empty database file")
	}
	info, err := os.Stat(dbPath)
	if err != nil {
		t.Fatalf("empty database file was removed: %v", err)
	}
	if info.Size() != 0 {
		t.Fatalf("restore maintenance initialized the empty database: size=%d", info.Size())
	}
}
