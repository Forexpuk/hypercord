package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"hypercord/server/internal/modules"
)

const fixtureWebhookLimit = 256 * 1024

func TestWebhookResponseValidation(t *testing.T) {
	exact := `{"ok":true}` + strings.Repeat(" ", fixtureWebhookLimit-len(`{"ok":true}`))
	for _, tc := range []struct {
		name, body string
		status     int
		wantErr    bool
	}{
		{"valid", `{"value":42}`, 200, false},
		{"empty", "", 200, false},
		{"no content", "", 204, false},
		{"exact limit", exact, 200, false},
		{"oversize valid prefix", exact + "x", 200, true},
		{"oversize whitespace", exact + " ", 200, true},
		{"invalid JSON", "{", 200, true},
		{"trailing value", `{}{}`, 200, true},
		{"array", "[]", 200, true},
		{"null", "null", 200, true},
		{"scalar", "true", 200, true},
		{"whitespace only", " ", 200, true},
		{"invalid UTF-8", "{\"value\":\"\xff\"}", 200, true},
		{"non-success", `{"ok":true}`, 503, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			resp := &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(tc.body)), ContentLength: -1}
			got, err := readModuleWebhookResponse(resp)
			if (err != nil) != tc.wantErr || (tc.wantErr && got != nil) {
				t.Fatalf("unexpected result: error=%v wantError=%v", err, tc.wantErr)
			}
			if !tc.wantErr && got == nil {
				t.Fatal("missing response object")
			}
			if tc.name == "valid" && got["value"] != float64(42) {
				t.Fatal("valid object changed")
			}
			if tc.name == "empty" || tc.name == "no content" {
				if got["ok"] != true || got["status"] != tc.status {
					t.Fatal("empty compatibility changed")
				}
			}
		})
	}
}

// Real inbound HTTP, SQLite, registry and a local TLS peer. The test substitutes
// the outbound connection boundary only; production egress restrictions remain.
func TestWebhookResponseHTTP(t *testing.T) {
	srv, h := newTestServer(t, 10)
	admin := createTestSession(t, srv, "response-admin", "admin")
	member := createTestSession(t, srv, "response-member", "member")
	const valid = `{"value":"fixture"}`
	exact := valid + strings.Repeat(" ", fixtureWebhookLimit-len(valid))
	peer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/valid":
			io.WriteString(w, valid)
		case "/empty":
			w.WriteHeader(http.StatusNoContent)
		case "/exact":
			io.WriteString(w, exact)
		case "/oversize":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(200)
			w.(http.Flusher).Flush()
			io.WriteString(w, exact)
			io.WriteString(w, "x")
		case "/malformed":
			io.WriteString(w, `{"value":`)
		case "/truncated":
			w.Header().Set("Content-Length", "100")
			io.WriteString(w, valid)
		default:
			w.WriteHeader(http.StatusBadGateway)
		}
	}))
	defer peer.Close()
	outbound := peer.Client()
	outbound.Timeout = 5 * time.Second
	srv.modules.SetWebhookCaller(func(ctx context.Context, _ string, body map[string]any, _ map[string]string) (map[string]any, error) {
		payload, ok := body["payload"].(map[string]any)
		if !ok {
			t.Error("missing action payload")
			return nil, io.ErrUnexpectedEOF
		}
		route, _ := payload["fixture"].(string)
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, peer.URL+"/"+route, nil)
		if err != nil {
			return nil, err
		}
		resp, err := outbound.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		return readModuleWebhookResponse(resp)
	})
	ts := httptest.NewServer(h)
	defer ts.Close()
	client := &http.Client{Timeout: 10 * time.Second}
	request := func(t *testing.T, path, token string, body any, want int) map[string]any {
		t.Helper()
		data, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, ts.URL+path, bytes.NewReader(data))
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
		if res.StatusCode != want {
			t.Fatalf("HTTP %s got %d, want %d", path, res.StatusCode, want)
		}
		var out map[string]any
		if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	manifest := modules.Manifest{ID: "community.response-fixture", Name: "Response fixture", Version: "1.0.0", Kind: modules.KindServer, APIVersion: modules.CoreAPIVersion,
		Permissions: []modules.Permission{modules.PermServerWebhook},
		Entrypoints: modules.Entrypoints{Server: &modules.ServerEntrypoint{Actions: []string{"notify"}, WebhookURL: "https://example.com/fixture"}}}
	request(t, "/api/modules", admin, manifest, http.StatusCreated)
	path := "/api/modules/" + manifest.ID + "/actions/notify"
	request(t, path, member, map[string]any{"payload": map[string]string{"fixture": "valid"}}, http.StatusForbidden)
	for _, tc := range []struct {
		route  string
		status int
	}{
		{"valid", 200}, {"empty", 200}, {"exact", 200}, {"oversize", 500}, {"malformed", 500}, {"truncated", 500}, {"non-success", 500}, {"valid", 200},
	} {
		t.Run(tc.route, func(t *testing.T) {
			result := request(t, path, admin, map[string]any{"payload": map[string]string{"fixture": tc.route}}, tc.status)
			if tc.status == 500 && (result["ok"] == true || result["error"] != "module operation failed") {
				t.Fatal("invalid result was reported as success or leaked details")
			}
			if tc.status == 200 {
				got, ok := result["result"].(map[string]any)
				if !ok {
					t.Fatal("missing result")
				}
				if tc.route == "empty" {
					if got["ok"] != true || got["status"] != float64(204) {
						t.Fatal("empty response changed")
					}
				} else if got["value"] != "fixture" {
					t.Fatal("valid response changed")
				}
			}
		})
	}
}
