package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"hypercord/server/internal/auth"
	"hypercord/server/internal/config"
	"hypercord/server/internal/modules"
	"hypercord/server/internal/store"
	"hypercord/server/internal/ws"
)

func TestMonitorBootstrapCompatibilityHTTP(t *testing.T) {
	for _, pending := range []bool{false, true} {
		name := "legacy"
		if pending {
			name = "pending"
		}
		t.Run(name, func(t *testing.T) {
			st, err := store.Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = st.Close() })
			var manifest modules.Manifest
			for _, m := range modules.BuiltinManifests() {
				if m.ID == modules.BuiltinTamagotchiID {
					manifest = m
				}
			}
			raw, err := json.Marshal(manifest)
			if err != nil {
				t.Fatal(err)
			}
			row := modules.PersistedModule{ModuleID: manifest.ID, Kind: string(manifest.Kind),
				Version: manifest.Version, Builtin: true, Enabled: false,
				ManifestJSON: string(raw), SettingsJSON: `{"poll_interval_sec":17,"show_ssh_counter":false,"historical":"private-fixture"}`}
			if err := st.UpsertModule(row); err != nil {
				t.Fatal(err)
			}
			if pending {
				if err := st.RenameBuiltinModuleIdentity(context.Background(), row, "builtin.server-monitor"); err != nil {
					t.Fatal(err)
				}
			}
			log := slog.New(slog.NewTextHandler(io.Discard, nil))
			hub := ws.NewHub(st, log)
			t.Cleanup(hub.CloseSFU)
			srv := NewServer(config.Config{DataDir: st.DataDir, MaxUsers: 4, MaxBots: 2},
				st, auth.NewManager(), hub, log)
			admin := createTestSession(t, srv, "monitor-admin", "admin")
			member := createTestSession(t, srv, "monitor-member", "member")
			httpServer := httptest.NewServer(srv.Routes())
			t.Cleanup(httpServer.Close)
			request := func(method, path, token string, body any, status int) []byte {
				t.Helper()
				var payload bytes.Buffer
				if body != nil {
					if err := json.NewEncoder(&payload).Encode(body); err != nil {
						t.Fatal(err)
					}
				}
				req, err := http.NewRequest(method, httpServer.URL+path, &payload)
				if err != nil {
					t.Fatal(err)
				}
				req.Header.Set("Content-Type", "application/json")
				if token != "" {
					req.Header.Set("Authorization", "Bearer "+token)
				}
				resp, err := httpServer.Client().Do(req)
				if err != nil {
					t.Fatal(err)
				}
				defer resp.Body.Close()
				data, err := io.ReadAll(resp.Body)
				if err != nil {
					t.Fatal(err)
				}
				if resp.StatusCode != status {
					t.Fatalf("%s %s: got %d want %d", method, path, resp.StatusCode, status)
				}
				if strings.Contains(string(data), "private-fixture") || strings.Contains(string(data), `"historical"`) {
					t.Fatal("historical settings exposed via HTTP")
				}
				return data
			}
			checkStatus := func(enabled bool) {
				t.Helper()
				data := request(http.MethodGet, "/api/status", member, nil, http.StatusOK)
				var result map[string]any
				if err := json.Unmarshal(data, &result); err != nil || result["tamagotchi_enabled"] != enabled {
					t.Fatal("legacy status flag differs from effective monitor authority")
				}
			}
			old := "/api/modules/" + modules.BuiltinTamagotchiID
			newID := "/api/modules/builtin.server-monitor"
			request(http.MethodGet, "/api/modules", "", nil, http.StatusUnauthorized)
			request(http.MethodGet, "/api/modules", member, nil, http.StatusOK)
			checkStatus(false)
			if pending {
				for _, path := range []string{old, newID} {
					request(http.MethodGet, path, member, nil, http.StatusNotFound)
					request(http.MethodGet, path+"/admin", admin, nil, http.StatusNotFound)
					request(http.MethodPatch, path+"/state", admin, map[string]any{"enabled": true}, http.StatusNotFound)
					request(http.MethodPost, path+"/actions/metrics.snapshot", member, nil, http.StatusNotFound)
					request(http.MethodGet, path+"/secrets", admin, nil, http.StatusNotFound)
				}
				if _, err := st.GetModule(modules.BuiltinTamagotchiID); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatal("legacy identity recreated")
				}
				saved, err := st.GetModule("builtin.server-monitor")
				if err != nil || saved.Enabled || saved.SettingsJSON != row.SettingsJSON {
					t.Fatal("pending row changed")
				}
			} else {
				request(http.MethodGet, old, member, nil, http.StatusOK)
				request(http.MethodGet, old+"/admin", admin, nil, http.StatusOK)
				request(http.MethodPatch, old+"/state", member, map[string]any{"enabled": true}, http.StatusForbidden)
				request(http.MethodPost, old+"/actions/metrics.snapshot", member, nil, http.StatusServiceUnavailable)
				request(http.MethodPatch, old+"/state", admin, map[string]any{"enabled": true}, http.StatusOK)
				checkStatus(true)
				request(http.MethodPost, old+"/actions/metrics.snapshot", member, nil, http.StatusOK)
				request(http.MethodPost, old+"/actions/undeclared_op", admin, nil, http.StatusForbidden)
				request(http.MethodPatch, old+"/state", admin, map[string]any{"enabled": false}, http.StatusOK)
				checkStatus(false)
				saved, err := st.GetModule(modules.BuiltinTamagotchiID)
				if err != nil || saved.Enabled || saved.SettingsJSON != row.SettingsJSON {
					t.Fatal("legacy toggle changed historical settings")
				}
			}
		})
	}
}
