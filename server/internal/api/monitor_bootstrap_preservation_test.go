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
	"reflect"
	"strings"
	"testing"

	"hypercord/server/internal/auth"
	"hypercord/server/internal/config"
	"hypercord/server/internal/modules"
	"hypercord/server/internal/store"
	"hypercord/server/internal/ws"
)

func TestMonitorBootstrapCompatibilityHTTP(t *testing.T) {
	for _, name := range []string{"legacy", "pending", "canonical-disabled", "canonical-enabled"} {
		pending := name == "pending"
		migrated := strings.HasPrefix(name, "canonical-")
		initialEnabled := name == "canonical-enabled"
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
				Version: manifest.Version, Builtin: true, Enabled: initialEnabled,
				ManifestJSON: string(raw), SettingsJSON: `{"poll_interval_sec":17,"show_ssh_counter":false,"historical":"private-fixture"}`}
			if err := st.UpsertModule(row); err != nil {
				t.Fatal(err)
			}
			if pending || migrated {
				if err := st.SetModuleSecret(row.ModuleID, "fixture", "synthetic-monitor-secret", "synthetic", 12); err != nil {
					t.Fatal(err)
				}
				if err := st.RenameBuiltinModuleIdentity(context.Background(), row, "builtin.server-monitor"); err != nil {
					t.Fatal(err)
				}
				if pending {
					if err := st.UpsertModule(row); err != nil {
						t.Fatal(err)
					}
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
				if strings.Contains(string(data), "private-fixture") || strings.Contains(string(data), `"historical"`) ||
					(strings.Contains(string(data), "synthetic-monitor-secret") && !(token == admin && strings.HasSuffix(path, "/secrets") && status == http.StatusOK)) {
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
			checkStatus(initialEnabled)
			if migrated {
				const canonical = "builtin.server-monitor"
				legacyID := modules.BuiltinTamagotchiID
				if _, err := srv.modules.Get(legacyID); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatal("duplicate legacy runtime entry")
				}
				canonicalState, err := srv.modules.Get(canonical)
				if err != nil || canonicalState.Enabled != initialEnabled || !canonicalState.Builtin ||
					!reflect.DeepEqual(canonicalState.Manifest.Permissions, manifest.Permissions) ||
					!reflect.DeepEqual(canonicalState.Manifest.Entrypoints.Server, manifest.Entrypoints.Server) {
					t.Fatal("canonical registry authority differs from legacy")
				}
				for _, discovery := range []struct{ path, id string }{
					{"/api/modules", legacyID}, {"/api/modules?monitor_identity=canonical", canonical},
				} {
					var result struct {
						Modules []modules.ModuleState `json:"modules"`
					}
					if err := json.Unmarshal(request(http.MethodGet, discovery.path, member, nil, http.StatusOK), &result); err != nil {
						t.Fatal(err)
					}
					n := 0
					for _, m := range result.Modules {
						if m.ModuleID == legacyID || m.ModuleID == canonical {
							n++
							if m.ModuleID != discovery.id || m.Manifest.ID != discovery.id || m.Enabled != initialEnabled {
								t.Fatal("incorrect discovery identity")
							}
						}
					}
					if n != 1 {
						t.Fatal("discovery must have exactly one monitor")
					}
				}
				checkView := func(path, id string, enabled bool) {
					t.Helper()
					for _, endpoint := range []struct{ suffix, token string }{{"", member}, {"/admin", admin}} {
						var result struct {
							Module modules.ModuleState `json:"module"`
						}
						if err := json.Unmarshal(request(http.MethodGet, path+endpoint.suffix, endpoint.token, nil, http.StatusOK), &result); err != nil {
							t.Fatal(err)
						}
						if result.Module.ModuleID != id || result.Module.Manifest.ID != id || result.Module.Enabled != enabled {
							t.Fatal("incorrect monitor view")
						}
					}
				}
				checkView(old, legacyID, initialEnabled)
				checkView(newID, canonical, initialEnabled)
				for _, path := range []string{old, newID} {
					request(http.MethodPatch, path+"/state", member, map[string]any{"enabled": true}, http.StatusForbidden)
					request(http.MethodPut, path+"/settings", member, map[string]any{"settings": map[string]any{"poll_interval_sec": 22}}, http.StatusForbidden)
					request(http.MethodGet, path+"/secrets", member, nil, http.StatusForbidden)
					var secretReply struct {
						ModuleID string            `json:"module_id"`
						Secrets  map[string]string `json:"secrets"`
					}
					if err := json.Unmarshal(request(http.MethodGet, path+"/secrets", admin, nil, http.StatusOK), &secretReply); err != nil ||
						secretReply.ModuleID != strings.TrimPrefix(path, "/api/modules/") ||
						secretReply.Secrets["fixture"] != "synthetic-monitor-secret" {
						t.Fatal("admin secret compatibility mismatch")
					}
					request(http.MethodPost, path+"/actions/metrics.snapshot", "", nil, http.StatusUnauthorized)
					request(http.MethodDelete, path, admin, nil, http.StatusForbidden)
					code := http.StatusServiceUnavailable
					if initialEnabled {
						code = http.StatusOK
					}
					request(http.MethodPost, path+"/actions/metrics.snapshot", member, nil, code)
				}
				request(http.MethodPatch, old+"/state", admin, map[string]any{"enabled": true}, http.StatusOK)
				checkStatus(true)
				checkView(newID, canonical, true)
				for _, path := range []string{old, newID} {
					request(http.MethodPost, path+"/actions/metrics.snapshot", member, nil, http.StatusOK)
					request(http.MethodPost, path+"/actions/undeclared_op", admin, nil, http.StatusForbidden)
					request(http.MethodGet, path+"/kv", admin, nil, http.StatusForbidden)
					request(http.MethodPost, path+"/events", admin, map[string]any{"topic": "mod.monitor.fixture"}, http.StatusForbidden)
					var status struct {
						ModuleID string `json:"module_id"`
						Result   struct {
							ModuleID string `json:"module_id"`
						} `json:"result"`
					}
					if err := json.Unmarshal(request(http.MethodPost, path+"/actions/status", member, nil, http.StatusOK), &status); err != nil {
						t.Fatal(err)
					}
					want := strings.TrimPrefix(path, "/api/modules/")
					if status.ModuleID != want || status.Result.ModuleID != want {
						t.Fatal("action identity mismatch")
					}
				}
				request(http.MethodPut, old+"/settings", admin, map[string]any{"settings": map[string]any{"poll_interval_sec": 22}}, http.StatusOK)
				checkView(newID, canonical, true)
				request(http.MethodPatch, newID+"/state", admin, map[string]any{"enabled": false}, http.StatusOK)
				checkStatus(false)
				checkView(old, legacyID, false)
				request(http.MethodPost, old+"/actions/metrics.snapshot", member, nil, http.StatusServiceUnavailable)
				request(http.MethodPost, newID+"/actions/metrics.snapshot", member, nil, http.StatusServiceUnavailable)
				saved, err := st.GetModule(canonical)
				if err != nil || saved.Enabled || !strings.Contains(saved.SettingsJSON, `"historical":"private-fixture"`) || !strings.Contains(saved.SettingsJSON, `"poll_interval_sec":22`) {
					t.Fatal("canonical persisted settings not preserved")
				}
				if _, err := st.GetModule(legacyID); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatal("legacy row recreated")
				}
				secrets, err := st.GetModuleSecrets(canonical)
				if err != nil || secrets["fixture"] != "synthetic-monitor-secret" {
					t.Fatal("canonical owned data changed")
				}
				return
			}
			if pending {
				for _, path := range []string{old, newID} {
					request(http.MethodGet, path, member, nil, http.StatusNotFound)
					request(http.MethodGet, path+"/admin", admin, nil, http.StatusNotFound)
					request(http.MethodPatch, path+"/state", admin, map[string]any{"enabled": true}, http.StatusNotFound)
					request(http.MethodPost, path+"/actions/metrics.snapshot", member, nil, http.StatusNotFound)
					request(http.MethodGet, path+"/secrets", admin, nil, http.StatusNotFound)
				}
				legacy, err := st.GetModule(modules.BuiltinTamagotchiID)
				if err != nil || legacy != row {
					t.Fatal("colliding legacy row changed")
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
