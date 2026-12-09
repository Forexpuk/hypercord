package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"hypercord/server/internal/modules"
)

// Exercise the actual offline recovery boundary, including the canonical
// manifest persisted by a successful boot and changes made after cutover.
func TestMonitorCutoverRecoveryAfterCanonicalBoot(t *testing.T) {
	for _, initialEnabled := range []bool{false, true} {
		name := "initially-disabled"
		if initialEnabled {
			name = "initially-enabled"
		}
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			dir := t.TempDir()
			st, err := Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = st.Close() }()
			original := seedMonitorMigration(t, st)
			original.Enabled = initialEnabled
			if err := st.UpsertModule(original); err != nil {
				t.Fatal(err)
			}
			// Add an unrelated real module and its data to detect broad updates.
			unrelated := modules.Manifest{ID: "community.recovery-fixture", Name: "Unrelated fixture", Version: "1.0.0", Kind: modules.KindClient, APIVersion: modules.CoreAPIVersion,
				Entrypoints: modules.Entrypoints{Client: &modules.ClientEntrypoint{Slot: "widget", ViewType: "declarative"}}}
			raw, err := json.Marshal(unrelated)
			if err != nil {
				t.Fatal(err)
			}
			if err := st.UpsertModule(modules.PersistedModule{ModuleID: unrelated.ID, Kind: string(unrelated.Kind), Version: unrelated.Version, ManifestJSON: string(raw), SettingsJSON: "{}", Enabled: false}); err != nil {
				t.Fatal(err)
			}
			if err := st.SetModuleKV(modules.KVEntry{ModuleID: unrelated.ID, Scope: "global", Key: "fixture", Value: json.RawMessage(`{"unchanged":true}`)}); err != nil {
				t.Fatal(err)
			}
			before := readMonitorMigrationData(t, st)

			// SQLite itself snapshots the committed database, including WAL content.
			// The destination is inside a fresh private test directory, not the live DB.
			backupDir := t.TempDir()
			backup := filepath.Join(backupDir, "snapshot.db")
			if _, err := st.DB.ExecContext(ctx, "VACUUM INTO ?", backup); err != nil {
				t.Fatal(err)
			}
			if err := os.Chmod(backup, 0600); err != nil {
				t.Fatal(err)
			}
			assertRecoveryDBIntegrity(t, backup)
			backupBytes, err := os.ReadFile(backup)
			if err != nil {
				t.Fatal(err)
			}

			if err := st.RenameBuiltinModuleIdentity(ctx, original, newMonitorID); err != nil {
				t.Fatal(err)
			}
			reg := modules.NewRegistry(st, nil)
			if err := reg.Bootstrap(ctx); err != nil {
				t.Fatal(err)
			}
			canonical, err := reg.Get(newMonitorID)
			if err != nil || canonical.Enabled != initialEnabled || canonical.Manifest.Entrypoints.Client.BuiltinView != "server-monitor" {
				t.Fatal("canonical startup did not preserve original authority")
			}
			admin := modules.Actor{UserID: "synthetic-admin", Role: "admin"}
			if _, err := reg.UpdateSettings(newMonitorID, map[string]any{"poll_interval_sec": float64(29)}, admin); err != nil {
				t.Fatal(err)
			}
			if _, err := reg.SetEnabled(ctx, newMonitorID, !initialEnabled, admin); err != nil {
				t.Fatal(err)
			}
			current, err := st.GetModule(newMonitorID)
			if err != nil {
				t.Fatal(err)
			}
			var settings map[string]json.RawMessage
			if err := json.Unmarshal([]byte(current.SettingsJSON), &settings); err != nil {
				t.Fatal(err)
			}
			if string(settings["historical"]) != `{"n":9007199254740993}` || string(settings["poll_interval_sec"]) != "29" {
				t.Fatal("canonical edit lost stored settings")
			}
			// Check latest committed state, not the stale pre-cutover snapshot.
			expected := current
			expected.ModuleID = oldMonitorID
			var m modules.Manifest
			if err := json.Unmarshal([]byte(current.ManifestJSON), &m); err != nil {
				t.Fatal(err)
			}
			m.ID = oldMonitorID
			raw, err = json.Marshal(m)
			if err != nil {
				t.Fatal(err)
			}
			expected.ManifestJSON = string(raw)
			postEdit := readMonitorMigrationData(t, st)
			if err := st.Close(); err != nil {
				t.Fatal(err)
			}
			st, err = Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			if err := st.RenameBuiltinModuleIdentity(ctx, current, oldMonitorID); err != nil {
				t.Fatal(err)
			}
			reversed, err := st.GetModule(oldMonitorID)
			if err != nil || reversed != expected {
				t.Fatal("reverse move did not retain latest committed row")
			}
			// Every recorded value except identity and manifest ID is preserved before
			// bootstrap (which normally refreshes manifest metadata and timestamps).
			want := make([][]string, 0, len(postEdit))
			for _, row := range postEdit {
				clone := append([]string(nil), row...)
				if clone[0] == newMonitorID {
					clone[0] = oldMonitorID
					if len(clone) == 10 {
						clone[5] = expected.ManifestJSON
					}
				}
				want = append(want, clone)
			}
			if !reflect.DeepEqual(readMonitorMigrationData(t, st), want) {
				t.Fatal("reverse move changed unrelated or owned rows")
			}
			legacy := modules.NewRegistry(st, nil)
			if err := legacy.Bootstrap(ctx); err != nil {
				t.Fatal(err)
			}
			restored, err := legacy.Get(oldMonitorID)
			if err != nil || restored.Enabled == initialEnabled || restored.Settings["poll_interval_sec"] != float64(29) {
				t.Fatal("legacy startup lost post-cutover changes")
			}
			if _, err := legacy.Get(newMonitorID); !errors.Is(err, modules.ErrModuleNotFound) {
				t.Fatal("duplicate runtime identity after reversal")
			}
			saved, err := st.GetModule(oldMonitorID)
			if err != nil || saved.SettingsJSON != current.SettingsJSON || saved.InstalledBy != original.InstalledBy || saved.InstalledAt != original.InstalledAt {
				t.Fatal("legacy startup lost retained data")
			}

			// Disaster restore is distinct from reversal: restore to another data
			// directory and prove that the original snapshot, not later edits, returns.
			restoreDir := t.TempDir()
			if err := os.WriteFile(filepath.Join(restoreDir, "hypercord.db"), backupBytes, 0600); err != nil {
				t.Fatal(err)
			}
			recovered, err := Open(restoreDir)
			if err != nil {
				t.Fatal(err)
			}
			defer recovered.Close()
			if !reflect.DeepEqual(readMonitorMigrationData(t, recovered), before) {
				t.Fatal("backup restore differs from pre-cutover rows")
			}
			recoveredRegistry := modules.NewRegistry(recovered, nil)
			if err := recoveredRegistry.Bootstrap(ctx); err != nil {
				t.Fatal(err)
			}
			recoveredState, err := recoveredRegistry.Get(oldMonitorID)
			if err != nil || recoveredState.Enabled != initialEnabled || recoveredState.Settings["poll_interval_sec"] != float64(17) {
				t.Fatal("restored snapshot did not start in original state")
			}
			recoveredRow, err := recovered.GetModule(oldMonitorID)
			if err != nil || recoveredRow.SettingsJSON != original.SettingsJSON {
				t.Fatal("restored snapshot lost historical settings")
			}
			if _, err := recovered.GetModule(newMonitorID); !errors.Is(err, modules.ErrModuleNotFound) {
				t.Fatal("canonical identity present in pre-cutover snapshot")
			}
			finalBackup, err := os.ReadFile(backup)
			if err != nil || !reflect.DeepEqual(finalBackup, backupBytes) {
				t.Fatal("restore modified original backup")
			}
		})
	}
}

func assertRecoveryDBIntegrity(t *testing.T, path string) {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var result string
	if err := db.QueryRow("PRAGMA integrity_check").Scan(&result); err != nil || result != "ok" {
		t.Fatal("backup integrity check failed")
	}
	rows, err := db.Query("PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if rows.Next() || rows.Err() != nil {
		t.Fatal("backup foreign key check failed")
	}
}
