package main

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"

	"hypercord/server/internal/store"
)

func seedBlobAndDiskFiles(t *testing.T, st *store.Store, blobID string, expiresAt *int64) (string, string) {
	t.Helper()
	if err := st.CreateBlob(store.Blob{
		BlobID:         blobID,
		UploaderUserID: "u-test",
		Size:           128,
		Status:         "complete",
		ChunkCount:     1,
		CreatedAt:      1,
		ExpiresAt:      expiresAt,
	}); err != nil {
		t.Fatal(err)
	}
	blobDir := filepath.Join(st.DataDir, "blobs", blobID[:2])
	uploadDir := filepath.Join(st.DataDir, "uploads", blobID)
	if err := os.MkdirAll(blobDir, 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(uploadDir, 0o700); err != nil {
		t.Fatal(err)
	}
	blobPath := filepath.Join(blobDir, blobID)
	chunkPath := filepath.Join(uploadDir, "0.chunk")
	if err := os.WriteFile(blobPath, []byte("cipher-blob"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(chunkPath, []byte("chunk"), 0o600); err != nil {
		t.Fatal(err)
	}
	return blobPath, chunkPath
}

func TestBlobDeletionCrashRecoveryAndFailedUnlinkRetry(t *testing.T) {
	dir := t.TempDir()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	exp := int64(100)
	expiredID := uuid.NewString()
	deletedID := uuid.NewString()
	blobExpPath, chunkExpPath := seedBlobAndDiskFiles(t, st, expiredID, &exp)
	blobDelPath, chunkDelPath := seedBlobAndDiskFiles(t, st, deletedID, nil)

	// Simulate metadata deletion committing right before process crash/stop (before disk unlink).
	if _, err := st.CleanupExpired(200); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteBlob(deletedID); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen DB on startup and reconcile: orphaned files MUST be rediscovered and removed.
	st2, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()

	runExpiredCleanup(st2, log)
	for _, p := range []string{blobExpPath, chunkExpPath, blobDelPath, chunkDelPath} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("orphan file survived startup reconciliation: %s (err=%v)", p, err)
		}
	}
	pending, err := st2.ListPendingBlobDeletions(100)
	if err != nil || len(pending) != 0 {
		t.Fatalf("expected empty pending blob queue after recovery, got %v err=%v", pending, err)
	}

	// Verify failed unlink stays queued and succeeds on subsequent retry.
	stuckID := uuid.NewString()
	stuckExp := int64(100)
	if err := st2.CreateBlob(store.Blob{
		BlobID:         stuckID,
		UploaderUserID: "u-test",
		Size:           64,
		Status:         "complete",
		ChunkCount:     1,
		CreatedAt:      1,
		ExpiresAt:      &stuckExp,
	}); err != nil {
		t.Fatal(err)
	}
	// Make blobs/<xx>/<stuckID> a non-empty directory so os.Remove deterministically fails.
	stuckDir := filepath.Join(st2.DataDir, "blobs", stuckID[:2], stuckID)
	if err := os.MkdirAll(stuckDir, 0o750); err != nil {
		t.Fatal(err)
	}
	keepFile := filepath.Join(stuckDir, "locked-child")
	if err := os.WriteFile(keepFile, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	runExpiredCleanup(st2, log)
	pendingAfterFail, err := st2.ListPendingBlobDeletions(100)
	if err != nil || len(pendingAfterFail) != 1 || pendingAfterFail[0] != stuckID {
		t.Fatalf("expected stuck blob ID %q to remain queued after failed unlink, got %v err=%v", stuckID, pendingAfterFail, err)
	}

	// Unblock disk removal and verify next cleanup pass clears both filesystem and queue.
	if err := os.Remove(keepFile); err != nil {
		t.Fatal(err)
	}
	runExpiredCleanup(st2, log)
	if _, err := os.Stat(stuckDir); !os.IsNotExist(err) {
		t.Fatalf("expected unblocked blob artifact to be removed, stat err=%v", err)
	}
	pendingAfterRetry, err := st2.ListPendingBlobDeletions(100)
	if err != nil || len(pendingAfterRetry) != 0 {
		t.Fatalf("expected empty queue after retry cleanup, got %v err=%v", pendingAfterRetry, err)
	}
}
