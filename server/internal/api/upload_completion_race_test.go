package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func initTestChunkUpload(t *testing.T, handler http.Handler, token string, size int64) string {
	t.Helper()
	res := doJSON(t, handler, http.MethodPost, "/api/files", token, map[string]any{
		"size":        size,
		"chunk_count": 1,
	})
	if res.Code != http.StatusCreated {
		t.Fatalf("init upload failed: %d %s", res.Code, res.Body.String())
	}
	var body struct {
		UploadID string `json:"upload_id"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil || body.UploadID == "" {
		t.Fatalf("invalid init response: %s", res.Body.String())
	}
	return body.UploadID
}

func TestStaleChunkWriterRejectedAfterCompletion(t *testing.T) {
	srv, handler := newTestServer(t, 4)
	token := createTestSession(t, srv, "chunk-race-user", "member")
	ts := httptest.NewServer(handler)
	defer ts.Close()

	const size = 64
	uploadID := initTestChunkUpload(t, handler, token, size)
	validData := bytes.Repeat([]byte("A"), size)
	staleDataFirst := bytes.Repeat([]byte("Z"), size/2)
	staleDataRest := bytes.Repeat([]byte("Z"), size-len(staleDataFirst))

	// Upload initial valid chunk 0.
	putReq, err := http.NewRequest(http.MethodPut, ts.URL+"/api/files/"+uploadID+"/chunks/0", bytes.NewReader(validData))
	if err != nil {
		t.Fatal(err)
	}
	putReq.Header.Set("Authorization", "Bearer "+token)
	putRes, err := http.DefaultClient.Do(putReq)
	if err != nil {
		t.Fatal(err)
	}
	putRes.Body.Close()
	if putRes.StatusCode != http.StatusOK {
		t.Fatalf("initial chunk status=%d", putRes.StatusCode)
	}

	// Start a concurrent stale chunk writer that clears initial validation and blocks mid-stream.
	pr, pw := io.Pipe()
	type chunkOutcome struct {
		status int
		err    error
	}
	chunkDone := make(chan chunkOutcome, 1)
	go func() {
		req, reqErr := http.NewRequest(http.MethodPut, ts.URL+"/api/files/"+uploadID+"/chunks/0", pr)
		if reqErr != nil {
			chunkDone <- chunkOutcome{err: reqErr}
			return
		}
		req.Header.Set("Authorization", "Bearer "+token)
		res, doErr := http.DefaultClient.Do(req)
		if doErr != nil {
			chunkDone <- chunkOutcome{err: doErr}
			return
		}
		_ = res.Body.Close()
		chunkDone <- chunkOutcome{status: res.StatusCode}
	}()

	// Writing the first half unblocks once handleUploadChunk enters io.Copy after passing initial checks.
	if _, err := pw.Write(staleDataFirst); err != nil {
		t.Fatal(err)
	}

	// Complete upload cleanly while stale chunk writer is mid-body.
	completeRes := doJSON(t, handler, http.MethodPost, "/api/files/"+uploadID+"/complete", token, nil)
	if completeRes.Code != http.StatusOK {
		t.Fatalf("complete failed: %d %s", completeRes.Code, completeRes.Body.String())
	}

	// Now unblock the stale chunk writer: its chunk rename MUST be rejected with 409 Conflict.
	if _, err := pw.Write(staleDataRest); err != nil {
		t.Fatal(err)
	}
	if err := pw.Close(); err != nil {
		t.Fatal(err)
	}
	out := <-chunkDone
	if out.err != nil {
		t.Fatalf("stale chunk request error: %v", out.err)
	}
	if out.status != http.StatusConflict {
		t.Fatalf("stale chunk upload status=%d, want 409 Conflict", out.status)
	}

	// Downloaded file must match initial validData, and uploads directory must stay cleaned up.
	dl := doRaw(t, handler, http.MethodGet, "/api/files/"+uploadID, token, nil)
	if dl.Code != http.StatusOK || !bytes.Equal(dl.Body.Bytes(), validData) {
		t.Fatalf("downloaded blob mismatch: status=%d len=%d", dl.Code, dl.Body.Len())
	}
	uploadDir := filepath.Join(srv.store.DataDir, "uploads", uploadID)
	if _, err := os.Stat(uploadDir); !os.IsNotExist(err) {
		t.Fatalf("expected upload staging dir %s to remain removed, stat err=%v", uploadDir, err)
	}
}

func TestConcurrentCompleteUploadSingleWinner(t *testing.T) {
	srv, handler := newTestServer(t, 4)
	token := createTestSession(t, srv, "complete-race-user", "member")

	const size = 64
	uploadID := initTestChunkUpload(t, handler, token, size)
	validData := bytes.Repeat([]byte("B"), size)
	chunkRes := doRaw(t, handler, http.MethodPut, "/api/files/"+uploadID+"/chunks/0", token, validData)
	if chunkRes.Code != http.StatusOK {
		t.Fatalf("chunk upload status=%d %s", chunkRes.Code, chunkRes.Body.String())
	}

	const workers = 4
	start := make(chan struct{})
	codes := make([]int, workers)
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		idx := i
		go func() {
			defer wg.Done()
			<-start
			res := doJSON(t, handler, http.MethodPost, "/api/files/"+uploadID+"/complete", token, nil)
			codes[idx] = res.Code
		}()
	}
	close(start)
	wg.Wait()

	okCount, nonOkCount := 0, 0
	for _, code := range codes {
		if code == http.StatusOK {
			okCount++
		} else {
			nonOkCount++
		}
	}
	if okCount != 1 || nonOkCount != workers-1 {
		t.Fatalf("concurrent completion statuses=%v, want 1 OK and %d rejections", codes, workers-1)
	}
	dl := doRaw(t, handler, http.MethodGet, "/api/files/"+uploadID, token, nil)
	if dl.Code != http.StatusOK || !bytes.Equal(dl.Body.Bytes(), validData) {
		t.Fatalf("downloaded blob mismatch after concurrent complete: status=%d", dl.Code)
	}
}

func TestDeleteFileWaitsForInFlightChunkCommit(t *testing.T) {
	srv, handler := newTestServer(t, 4)
	token := createTestSession(t, srv, "chunk-delete-race-user", "member")
	uploadID := initTestChunkUpload(t, handler, token, 64)

	// Hold the same per-upload read barrier used by a chunk writer after it has
	// passed validation. A delete must not remove its directory or DB row until
	// that commit section has exited.
	lock, release := srv.acquireUploadLock(uploadID)
	lock.RLock()
	deleteDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		deleteDone <- doJSON(t, handler, http.MethodDelete, "/api/files/"+uploadID, token, nil)
	}()
	select {
	case res := <-deleteDone:
		t.Fatalf("delete passed an in-flight chunk barrier: %d %s", res.Code, res.Body.String())
	case <-time.After(50 * time.Millisecond):
	}
	lock.RUnlock()
	release()

	select {
	case res := <-deleteDone:
		if res.Code != http.StatusOK {
			t.Fatalf("delete status=%d body=%s", res.Code, res.Body.String())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("delete did not complete after chunk barrier released")
	}
	if _, err := srv.store.GetBlob(uploadID); err == nil {
		t.Fatal("deleted upload metadata remained in store")
	}
}

func TestDeleteAllWaitsForInFlightUploadLifecycle(t *testing.T) {
	srv, handler := newTestServer(t, 4)
	token := createTestSession(t, srv, "delete-all-race-user", "admin")
	if uploadID := initTestChunkUpload(t, handler, token, 64); uploadID == "" {
		t.Fatal("upload initialization returned an empty id")
	}

	srv.uploadLifecycleMu.RLock()
	deleteDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		deleteDone <- doJSON(t, handler, http.MethodDelete, "/api/files", token, nil)
	}()
	select {
	case res := <-deleteDone:
		t.Fatalf("delete-all passed an in-flight upload lifecycle barrier: %d %s", res.Code, res.Body.String())
	case <-time.After(50 * time.Millisecond):
	}
	srv.uploadLifecycleMu.RUnlock()
	select {
	case res := <-deleteDone:
		if res.Code != http.StatusOK {
			t.Fatalf("delete-all status=%d body=%s", res.Code, res.Body.String())
		}
	case <-time.After(2 * time.Second):
		t.Fatal("delete-all did not complete after lifecycle barrier released")
	}
}
