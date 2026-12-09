package store

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"hypercord/server/internal/modules"
)

func TestMonitorBootstrapRetainsHistoricalSettings(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	row := seedMonitorMigration(t, st)
	ctx := context.Background()
	admin := modules.Actor{UserID: "synthetic-admin", Role: "admin"}
	reg := modules.NewRegistry(st, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	assertRaw := func(want string) {
		t.Helper()
		got, err := st.GetModule(oldMonitorID)
		if err != nil || got.SettingsJSON != want {
			t.Fatal("stored historical settings changed")
		}
	}
	assertProjection := func(interval float64, enabled bool) {
		t.Helper()
		got, err := reg.Get(oldMonitorID)
		if err != nil || got.Enabled != enabled || got.Settings["poll_interval_sec"] != interval ||
			got.Settings["show_ssh_counter"] != false || len(got.Settings) != 2 {
			t.Fatal("unexpected normalized public monitor state")
		}
		adm, err := reg.GetAdmin(oldMonitorID)
		if err != nil || !reflect.DeepEqual(adm.Settings, got.Settings) {
			t.Fatal("historical settings exposed via admin projection")
		}
	}
	assertRaw(row.SettingsJSON)
	assertProjection(17, false)
	for _, enabled := range []bool{true, false} {
		if _, err := reg.SetEnabled(ctx, oldMonitorID, enabled, admin); err != nil {
			t.Fatal(err)
		}
		assertRaw(row.SettingsJSON)
		assertProjection(17, enabled)
	}
	if _, err := reg.UpdateSettings(oldMonitorID, map[string]any{"historical": "overwrite"}, admin); !errors.Is(err, modules.ErrInvalidSettings) {
		t.Fatalf("unknown incoming setting accepted: %v", err)
	}
	assertRaw(row.SettingsJSON)
	if _, err := reg.UpdateSettings(oldMonitorID, map[string]any{"poll_interval_sec": float64(23)}, admin); err != nil {
		t.Fatal(err)
	}
	assertProjection(23, false)
	updated, err := st.GetModule(oldMonitorID)
	if err != nil {
		t.Fatal(err)
	}
	var before, after map[string]json.RawMessage
	if err := json.Unmarshal([]byte(row.SettingsJSON), &before); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(updated.SettingsJSON), &after); err != nil {
		t.Fatal(err)
	}
	if string(after["poll_interval_sec"]) != "23" || string(after["show_ssh_counter"]) != string(before["show_ssh_counter"]) ||
		string(after["historical"]) != string(before["historical"]) {
		t.Fatal("untouched historical value changed")
	}
	// The original fixture contains a large number, which must not be rounded.
	if string(after["historical"]) != `{"n":9007199254740993}` {
		t.Fatal("historical integer lost precision")
	}
	reg = modules.NewRegistry(st, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	assertRaw(updated.SettingsJSON)
	assertProjection(23, false)
}

func TestMonitorBootstrapRetainsUnreadableSettings(t *testing.T) {
	for _, raw := range []string{`{"broken"`, `null`, `[]`, `{"poll_interval_sec":5,"poll_interval_sec":12}`} {
		t.Run(raw, func(t *testing.T) {
			st, err := Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = st.Close() })
			row := seedMonitorMigration(t, st)
			row.SettingsJSON = raw
			if err := st.UpsertModule(row); err != nil {
				t.Fatal(err)
			}
			reg := modules.NewRegistry(st, nil)
			ctx := context.Background()
			if err := reg.Bootstrap(ctx); err != nil {
				t.Fatal(err)
			}
			admin := modules.Actor{UserID: "synthetic-admin", Role: "admin"}
			if _, err := reg.SetEnabled(ctx, oldMonitorID, false, admin); err != nil {
				t.Fatal(err)
			}
			if _, err := reg.UpdateSettings(oldMonitorID, map[string]any{"poll_interval_sec": 12}, admin); !errors.Is(err, modules.ErrInvalidSettings) {
				t.Fatalf("ambiguous settings edit accepted: %v", err)
			}
			stored, err := st.GetModule(oldMonitorID)
			if err != nil || stored.SettingsJSON != raw {
				t.Fatal("unreadable original settings overwritten")
			}
		})
	}
}

func TestPendingMonitorIdentityDoesNotReseedOrGrantAuthority(t *testing.T) {
	for _, both := range []bool{false, true} {
		name := "unrecognized-target"
		if both {
			name = "collision"
		}
		t.Run(name, func(t *testing.T) {
			st, err := Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = st.Close() })
			old := seedMonitorMigration(t, st)
			ctx := context.Background()
			if err := st.RenameBuiltinModuleIdentity(ctx, old, newMonitorID); err != nil {
				t.Fatal(err)
			}
			if both {
				if err := st.UpsertModule(old); err != nil {
					t.Fatal(err)
				}
			} else {
				row, err := st.GetModule(newMonitorID)
				if err != nil {
					t.Fatal(err)
				}
				// Canonical but different manifest is not approved for activation.
				var m modules.Manifest
				if err := json.Unmarshal([]byte(row.ManifestJSON), &m); err != nil {
					t.Fatal(err)
				}
				m.Name = "Unreviewed monitor"
				raw, err := json.Marshal(m)
				if err != nil {
					t.Fatal(err)
				}
				row.ManifestJSON = string(raw)
				if err := st.UpsertModule(row); err != nil {
					t.Fatal(err)
				}
			}
			before := readMonitorMigrationData(t, st)
			reg := modules.NewRegistry(st, nil)
			// A real registered handler must not run while transition pending.
			reg.RegisterBuiltinHandler(oldMonitorID, &monitorDenyHandler{t})
			if err := reg.Bootstrap(ctx); err != nil {
				t.Fatal(err)
			}
			for _, id := range []string{oldMonitorID, newMonitorID} {
				if reg.IsEnabled(id) {
					t.Fatal("pending identity enabled")
				}
				if _, err := reg.Get(id); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatalf("pending identity projected: %v", err)
				}
				if _, err := reg.SetEnabled(ctx, id, true, modules.Actor{Role: "admin"}); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatalf("pending identity can be enabled: %v", err)
				}
				if _, err := reg.InvokeAction(ctx, id, "metrics.snapshot", nil, modules.Actor{Role: "member"}); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatalf("pending identity action reachable: %v", err)
				}
			}
			if !reg.IsEnabled(modules.BuiltinWhiteboardID) || !reg.IsEnabled(modules.BuiltinKanbanID) || !reg.IsEnabled(modules.BuiltinMCPID) {
				t.Fatal("unrelated modules unavailable")
			}
			filter := func(rows [][]string) [][]string {
				var out [][]string
				for _, row := range rows {
					if row[0] == oldMonitorID || row[0] == newMonitorID {
						out = append(out, row)
					}
				}
				return out
			}
			if !reflect.DeepEqual(filter(before), filter(readMonitorMigrationData(t, st))) {
				t.Fatal("pending monitor records were changed or reseeded")
			}
			// A second independent startup must not seed either identity.
			restarted := modules.NewRegistry(st, nil)
			if err := restarted.Bootstrap(ctx); err != nil {
				t.Fatal(err)
			}
			if restarted.IsEnabled(oldMonitorID) || restarted.IsEnabled(newMonitorID) ||
				!reflect.DeepEqual(filter(before), filter(readMonitorMigrationData(t, st))) {
				t.Fatal("second startup changed pending identities")
			}
			if !both {
				moved, err := st.GetModule(newMonitorID)
				if err != nil {
					t.Fatal(err)
				}
				if err := st.RenameBuiltinModuleIdentity(ctx, moved, oldMonitorID); err != nil {
					t.Fatal(err)
				}
				recovered := modules.NewRegistry(st, nil)
				if err := recovered.Bootstrap(ctx); err != nil {
					t.Fatal(err)
				}
				state, err := recovered.Get(oldMonitorID)
				if err != nil || state.Enabled || state.Status != "disabled" {
					t.Fatal("offline reversal did not restore disabled legacy monitor")
				}
				saved, err := st.GetModule(oldMonitorID)
				if err != nil || saved.SettingsJSON != old.SettingsJSON {
					t.Fatal("recovered startup changed retained settings")
				}
			}
		})
	}
}

type monitorDenyHandler struct{ t *testing.T }

func (h *monitorDenyHandler) OnEnable(context.Context, map[string]any) error {
	h.t.Error("pending monitor enable hook invoked")
	return nil
}
func (h *monitorDenyHandler) OnDisable(context.Context) error { return nil }
func (h *monitorDenyHandler) HandleAction(context.Context, string, map[string]any, modules.Actor) (map[string]any, error) {
	h.t.Error("pending monitor action hook invoked")
	return nil, nil
}
