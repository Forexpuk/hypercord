package store

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"hypercord/server/internal/modules"
)

func TestCanonicalMonitorRuntimeAfterOfflineMove(t *testing.T) {
	for _, enabled := range []bool{false, true} {
		name := "disabled"
		if enabled {
			name = "enabled"
		}
		t.Run(name, func(t *testing.T) {
			st, err := Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = st.Close() })
			old := seedMonitorMigration(t, st)
			old.Enabled = enabled
			if err := st.UpsertModule(old); err != nil {
				t.Fatal(err)
			}
			ctx := context.Background()
			if err := st.RenameBuiltinModuleIdentity(ctx, old, newMonitorID); err != nil {
				t.Fatal(err)
			}
			moved, err := st.GetModule(newMonitorID)
			if err != nil {
				t.Fatal(err)
			}
			children := func() [][]string {
				var out [][]string
				for _, row := range readMonitorMigrationData(t, st) {
					if row[0] == newMonitorID && len(row) != 10 {
						out = append(out, row)
					}
				}
				return out
			}
			before := children()
			for i := 0; i < 2; i++ {
				reg := modules.NewRegistry(st, nil)
				if err := reg.Bootstrap(ctx); err != nil {
					t.Fatal(err)
				}
				if _, err := reg.Get(oldMonitorID); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatal("legacy runtime owner exists")
				}
				s, err := reg.Get(newMonitorID)
				if err != nil || s.Enabled != enabled || !s.Builtin || s.Manifest.ID != newMonitorID || s.Manifest.Entrypoints.Client.BuiltinView != "server-monitor" {
					t.Fatal("canonical runtime absent or incompatible")
				}
				if _, err := reg.RequirePermission(oldMonitorID, modules.PermTelemetryRead); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatal("internal legacy alias grants authority")
				}
				if enabled {
					if _, err := reg.RequirePermission(newMonitorID, modules.PermTelemetryRead); err != nil {
						t.Fatal(err)
					}
				}
				if err := reg.Uninstall(ctx, newMonitorID, modules.Actor{Role: "admin"}); !errors.Is(err, modules.ErrBuiltinProtected) {
					t.Fatal("canonical owner removable")
				}
				saved, err := st.GetModule(newMonitorID)
				if err != nil || saved.SettingsJSON != old.SettingsJSON || saved.InstalledBy != moved.InstalledBy || saved.InstalledAt != moved.InstalledAt || saved.Enabled != enabled {
					t.Fatal("canonical seed lost persisted state")
				}
				if !reflect.DeepEqual(children(), before) {
					t.Fatal("owned data changed")
				}
				if _, err := st.GetModule(oldMonitorID); !errors.Is(err, modules.ErrModuleNotFound) {
					t.Fatal("old row reseeded")
				}
				// Canonical state retains identical server actions and permission list.
				var original modules.Manifest
				if err := json.Unmarshal([]byte(old.ManifestJSON), &original); err != nil {
					t.Fatal(err)
				}
				if !reflect.DeepEqual(s.Manifest.Permissions, original.Permissions) || !reflect.DeepEqual(s.Manifest.Entrypoints.Server, original.Entrypoints.Server) {
					t.Fatal("canonical manifest expands authority")
				}
			}
		})
	}
}
