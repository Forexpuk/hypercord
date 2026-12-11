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
