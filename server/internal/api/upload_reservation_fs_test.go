package api

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCreateUploadFilesystemFailureDoesNotReserve(t *testing.T) {
	srv, h := newTestServer(t, 1)
	token := createTestSession(t, srv, "fs-unavailable", "admin")
	root := filepath.Join(srv.store.DataDir, "uploads")
	if err := os.Remove(root); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(root, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	// Observe normal reservation attempts without altering their outcome.
	if _, err := srv.store.DB.Exec(`CREATE TABLE reservation_observations (id TEXT); CREATE TRIGGER observe_reservation AFTER INSERT ON blobs BEGIN INSERT INTO reservation_observations VALUES (NEW.blob_id); END;`); err != nil {
		t.Fatal(err)
	}
	res := doJSON(t, h, http.MethodPost, "/api/files", token, map[string]any{"size": 1, "chunk_count": 1})
	if res.Code != http.StatusInternalServerError {
		t.Fatalf("filesystem unavailable: status=%d body=%s", res.Code, res.Body.String())
	}
	var attempts int
	if err := srv.store.DB.QueryRow(`SELECT COUNT(*) FROM reservation_observations`).Scan(&attempts); err != nil {
		t.Fatal(err)
	}
	if attempts != 0 {
		t.Fatalf("filesystem failure must precede reservation, got %d attempts", attempts)
	}
	used, err := srv.store.TotalBlobBytesAt(time.Now().Unix())
	if err != nil || used != 0 {
		t.Fatalf("unexpected reservation: %d bytes, err=%v", used, err)
	}
}

func TestCreateUploadQuotaFailureLeavesNoDirectory(t *testing.T) {
	srv, h := newTestServer(t, 1)
	token := createTestSession(t, srv, "quota-rejected", "admin")
	srv.cfg.StorageQuotaBytes = 1
	res := doJSON(t, h, http.MethodPost, "/api/files", token, map[string]any{"size": 2, "chunk_count": 1})
	if res.Code != http.StatusInsufficientStorage {
		t.Fatalf("quota rejection: status=%d body=%s", res.Code, res.Body.String())
	}
	entries, err := os.ReadDir(filepath.Join(srv.store.DataDir, "uploads"))
	if err != nil || len(entries) != 0 {
		t.Fatalf("unexpected upload artifacts: %v err=%v", entries, err)
	}
	used, err := srv.store.TotalBlobBytesAt(time.Now().Unix())
	if err != nil || used != 0 {
		t.Fatalf("unexpected reservation: %d bytes, err=%v", used, err)
	}
}
