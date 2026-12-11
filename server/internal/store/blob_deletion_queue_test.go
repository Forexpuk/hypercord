package store

import (
	"slices"
	"testing"
)

func TestBlobDeletionQueueDurabilityAcrossReopen(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}

	exp := int64(100)
	for _, b := range []Blob{
		{BlobID: "blob-del-admin", UploaderUserID: "u1", Size: 10, Status: "complete", ChunkCount: 1, CreatedAt: 1},
		{BlobID: "blob-del-user", UploaderUserID: "u1", Size: 10, Status: "complete", ChunkCount: 1, CreatedAt: 2},
		{BlobID: "blob-exp", UploaderUserID: "u1", Size: 10, Status: "complete", ChunkCount: 1, CreatedAt: 3, ExpiresAt: &exp},
		{BlobID: "blob-all", UploaderUserID: "u2", Size: 10, Status: "complete", ChunkCount: 1, CreatedAt: 4},
	} {
		if err := st.CreateBlob(b); err != nil {
			t.Fatal(err)
		}
	}

	if err := st.DeleteBlob("blob-del-admin"); err != nil {
		t.Fatal(err)
	}
	if err := st.DeleteBlobForUser("blob-del-user", "u1"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.CleanupExpired(200); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DeleteAllBlobs(); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen DB to verify durable queue survival across restart.
	st2, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st2.Close()

	pending, err := st2.ListPendingBlobDeletions(100)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(pending)
	want := []string{"blob-all", "blob-del-admin", "blob-del-user", "blob-exp"}
	if !slices.Equal(pending, want) {
		t.Fatalf("pending blob deletions = %v, want %v", pending, want)
	}

	if err := st2.CompletePendingBlobDeletion("blob-exp"); err != nil {
		t.Fatal(err)
	}
	pending2, err := st2.ListPendingBlobDeletions(100)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(pending2)
	want2 := []string{"blob-all", "blob-del-admin", "blob-del-user"}
	if !slices.Equal(pending2, want2) {
		t.Fatalf("pending after completion = %v, want %v", pending2, want2)
	}
}
