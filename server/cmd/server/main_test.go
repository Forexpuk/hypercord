package main

import (
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	"hypercord/server/internal/store"
)

func TestCleanupExpiredArtifactsRemovesBlobAndChunksAndRejectsTraversal(t *testing.T) {
	dataDir := t.TempDir()
	id := uuid.NewString()
	blobDir := filepath.Join(dataDir, "blobs", id[:2])
	uploadDir := filepath.Join(dataDir, "uploads", id)
	if err := os.MkdirAll(blobDir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(uploadDir, 0o700); err != nil {
		t.Fatal(err)
	}
	blobPath := filepath.Join(blobDir, id)
	chunkPath := filepath.Join(uploadDir, "0.chunk")
	if err := os.WriteFile(blobPath, []byte("blob"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(chunkPath, []byte("chunk"), 0o600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(dataDir, "outside.txt")
	if err := os.WriteFile(outside, []byte("preserve"), 0o600); err != nil {
		t.Fatal(err)
	}

	cleanupExpiredArtifacts(dataDir, []string{id, "../../outside.txt"}, slog.Default())
	for _, path := range []string{blobPath, chunkPath} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("expired artifact still exists at %s (err=%v)", path, err)
		}
	}
	if _, err := os.Stat(outside); err != nil {
		t.Fatalf("invalid blob ID caused deletion outside storage root: %v", err)
	}
}

func TestCleanupExpiredSharedMediaArtifactsRemovesOnlyValidMediaIDs(t *testing.T) {
	dataDir := t.TempDir()
	mediaDir := filepath.Join(dataDir, "shared_media")
	if err := os.MkdirAll(mediaDir, 0o700); err != nil {
		t.Fatal(err)
	}
	id := uuid.NewString() + ".mp3"
	mediaPath := filepath.Join(mediaDir, id)
	if err := os.WriteFile(mediaPath, []byte("expired"), 0o600); err != nil {
		t.Fatal(err)
	}
	outside := filepath.Join(dataDir, "outside.txt")
	if err := os.WriteFile(outside, []byte("preserve"), 0o600); err != nil {
		t.Fatal(err)
	}

	removed := cleanupExpiredSharedMediaArtifacts(dataDir, []string{id, "../../outside.txt", uuid.NewString() + ".exe"}, slog.Default())
	if len(removed) != 1 || removed[0] != id {
		t.Fatalf("cleanup removed IDs = %v; want only %q", removed, id)
	}
	if _, err := os.Stat(mediaPath); !os.IsNotExist(err) {
		t.Fatalf("expired media file still exists (err=%v)", err)
	}
	if _, err := os.Stat(outside); err != nil {
		t.Fatalf("invalid media ID caused deletion outside storage root: %v", err)
	}

	// Failed deletion must not cause the caller to delete the DB record; the
	// next cleanup cycle must still be able to retry this identifier.
	stuckID := uuid.NewString() + ".mp3"
	stuckPath := filepath.Join(mediaDir, stuckID)
	if err := os.Mkdir(stuckPath, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(stuckPath, "keep"), []byte("preserve"), 0o600); err != nil {
		t.Fatal(err)
	}
	if removed := cleanupExpiredSharedMediaArtifacts(dataDir, []string{stuckID}, slog.Default()); len(removed) != 0 {
		t.Fatalf("failed filesystem cleanup reported IDs as removed: %v", removed)
	}
	if _, err := os.Stat(filepath.Join(stuckPath, "keep")); err != nil {
		t.Fatalf("failed cleanup destroyed retryable filesystem data: %v", err)
	}
}

func TestReconcilePendingBlobDeletionsStopsOnQueueCompletionError(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	id := uuid.NewString()
	if err := st.CreateBlob(store.Blob{BlobID: id, UploaderUserID: "u1", Size: 1, Status: "complete", ChunkCount: 1, CreatedAt: 1}); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteBlob(id); err != nil {
		t.Fatal(err)
	}
	blobDir := filepath.Join(dir, "blobs", id[:2])
	if err := os.MkdirAll(blobDir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(blobDir, id), []byte("blob"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`CREATE TRIGGER reject_blob_deletion_queue_clear BEFORE DELETE ON blob_deletion_queue BEGIN SELECT RAISE(FAIL, 'injected queue delete failure'); END`); err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	go func() {
		reconcilePendingBlobDeletions(st, slog.Default())
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("reconciliation spun after a persistent queue completion error")
	}
	pending, err := st.ListPendingBlobDeletions(10)
	if err != nil || len(pending) != 1 || pending[0] != id {
		t.Fatalf("failed queue completion should remain retryable: %v err=%v", pending, err)
	}
	if _, err := os.Stat(filepath.Join(blobDir, id)); !os.IsNotExist(err) {
		t.Fatalf("filesystem cleanup did not remove blob: %v", err)
	}

	if _, err := st.DB.Exec(`DROP TRIGGER reject_blob_deletion_queue_clear`); err != nil {
		t.Fatal(err)
	}
	reconcilePendingBlobDeletions(st, slog.Default())
	pending, err = st.ListPendingBlobDeletions(10)
	if err != nil || len(pending) != 0 {
		t.Fatalf("retry should clear queue after database recovers: %v err=%v", pending, err)
	}
}

func TestCleanupInterruptedChunkStagingPreservesUnrelatedArtifacts(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "uploads")
	if err := cleanupInterruptedChunkStaging(dir); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(root, 0700); err != nil {
		t.Fatal(err)
	}
	id := uuid.NewString()
	stale := filepath.Join(root, ".staging-"+id+"-0-12345.part")
	preserve := []string{filepath.Join(root, ".staging-unrelated.part"), filepath.Join(root, "keep.part"), filepath.Join(root, ".staging-"+id+"-bad-123.part")}
	for _, name := range append([]string{stale}, preserve...) {
		if err := os.WriteFile(name, []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	active := filepath.Join(root, id)
	if err := os.Mkdir(active, 0700); err != nil {
		t.Fatal(err)
	}
	chunk := filepath.Join(active, "0.part")
	if err := os.WriteFile(chunk, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	preserve = append(preserve, chunk)
	if err := cleanupInterruptedChunkStaging(dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(stale); !os.IsNotExist(err) {
		t.Fatalf("staging remains: %v", err)
	}
	for _, name := range preserve {
		if _, err := os.Stat(name); err != nil {
			t.Fatal(err)
		}
	}
	if err := cleanupInterruptedChunkStaging(dir); err != nil {
		t.Fatal(err)
	}
}

func TestRunMigrationsOnlyInstallsTOTPResetCodePolicy(t *testing.T) {
	dataDir := t.TempDir()
	st, err := store.Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	if err := runMigrationsOnly(dataDir); err != nil {
		t.Fatalf("runMigrationsOnly() error = %v", err)
	}
	st, err = store.Open(dataDir)
	if err != nil {
		t.Fatalf("reopen migrated store: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	var guardCount int
	if err := st.DB.QueryRow(`
		SELECT COUNT(*) FROM sqlite_master
		WHERE type = 'trigger'
		  AND name IN ('enforce_temp_totp_reset_code_update', 'enforce_temp_totp_reset_code_insert')
	`).Scan(&guardCount); err != nil {
		t.Fatalf("query TOTP reset-code policy triggers: %v", err)
	}
	if guardCount != 2 {
		t.Fatalf("TOTP reset-code policy trigger count = %d, want 2", guardCount)
	}
}

func TestRunMigrationsOnlyRequiresExistingDatabase(t *testing.T) {
	dataDir := t.TempDir()
	if err := runMigrationsOnly(dataDir); err == nil {
		t.Fatal("migrate-only accepted a missing database")
	}
	if _, err := os.Stat(filepath.Join(dataDir, "hypercord.db")); !os.IsNotExist(err) {
		t.Fatalf("migrate-only created or unexpectedly found a database: stat error=%v", err)
	}
}

func TestRunMigrationsOnlyRejectsEmptyDatabase(t *testing.T) {
	dataDir := t.TempDir()
	dbPath := filepath.Join(dataDir, "hypercord.db")
	if err := os.WriteFile(dbPath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := runMigrationsOnly(dataDir); err == nil {
		t.Fatal("migrate-only accepted an empty database file")
	}
	info, err := os.Stat(dbPath)
	if err != nil {
		t.Fatalf("empty database file was removed: %v", err)
	}
	if info.Size() != 0 {
		t.Fatalf("migrate-only initialized the empty database: size=%d", info.Size())
	}
}
