package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"hypercord/server/internal/modules"
)

// Real HTTP, authorization, registry and SQLite; the outbound transport is
// replaced only at its existing dispatch boundary to detect any attempted send.
func TestWebhookSecretReadFailureHTTP(t *testing.T) {
	srv, h := newTestServer(t, 10)
	admin := createTestSession(t, srv, "hook-admin", "admin")
	member := createTestSession(t, srv, "hook-member", "member")
	ts := httptest.NewServer(h)
	defer ts.Close()
	client := &http.Client{Timeout: 5 * time.Second}
	request := func(method, path, token string, body any, want int) string {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(method, ts.URL+path, bytes.NewReader(data))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		raw, err := io.ReadAll(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		if res.StatusCode != want {
			t.Fatalf("HTTP %s %s: got %d, want %d", method, path, res.StatusCode, want)
		}
		return string(raw)
	}
	var calls atomic.Int32
	srv.modules.SetWebhookCaller(func(_ context.Context, _ string, _ map[string]any, secrets map[string]string) (map[string]any, error) {
		calls.Add(1)
		return map[string]any{"signed": secrets["webhook_secret"] == "fixture-value"}, nil
	})
	manifest := modules.Manifest{ID: "community.hook-http", Name: "Hook HTTP", Version: "1.0.0", Kind: modules.KindServer, APIVersion: modules.CoreAPIVersion,
		Permissions: []modules.Permission{modules.PermServerWebhook},
		Entrypoints: modules.Entrypoints{Server: &modules.ServerEntrypoint{Actions: []string{"notify"}, WebhookURL: "https://example.com/fixture"}}}
	request("POST", "/api/modules", admin, manifest, http.StatusCreated)
	path := "/api/modules/" + manifest.ID
	action := path + "/actions/notify"
	request("POST", action, member, map[string]any{}, http.StatusForbidden)
	if calls.Load() != 0 {
		t.Fatal("member invoked outbound dispatch")
	}
	if raw := request("POST", action, admin, map[string]any{}, http.StatusOK); !strings.Contains(raw, `"signed":false`) {
		t.Fatal("unsigned compatibility changed")
	}
	request("PUT", path+"/secrets/webhook_secret", admin, map[string]any{"value": "fixture-value"}, http.StatusOK)
	if raw := request("POST", action, admin, map[string]any{}, http.StatusOK); !strings.Contains(raw, `"signed":true`) {
		t.Fatal("configured secret not delivered")
	}
	// Rename only the synthetic database table to produce a real SELECT failure.
	if _, err := srv.store.DB.Exec("ALTER TABLE module_secrets RENAME TO test_unavailable_module_secrets"); err != nil {
		t.Fatal(err)
	}
	raw := request("POST", action, admin, map[string]any{}, http.StatusInternalServerError)
	if calls.Load() != 2 {
		t.Fatal("secret read failure reached outbound dispatch")
	}
	if !strings.Contains(raw, "module operation failed") || strings.Contains(raw, "module_secrets") || strings.Contains(raw, "fixture-value") {
		t.Fatal("internal error or secret exposed")
	}
	if _, err := srv.store.DB.Exec("ALTER TABLE test_unavailable_module_secrets RENAME TO module_secrets"); err != nil {
		t.Fatal(err)
	}
	if raw := request("POST", action, admin, map[string]any{}, http.StatusOK); !strings.Contains(raw, `"signed":true`) || calls.Load() != 3 {
		t.Fatal("dispatch did not recover")
	}
}
