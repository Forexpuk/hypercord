package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"hypercord/server/internal/modules"
)

const oldMonitorID = modules.BuiltinTamagotchiID
const newMonitorID = "builtin.server-monitor"

func seedMonitorMigration(t *testing.T, st *Store) modules.PersistedModule {
	t.Helper()
	var manifest modules.Manifest
	for _, m := range modules.BuiltinManifests() {
		if m.ID == oldMonitorID {
			manifest = m
		}
	}
	raw, err := json.Marshal(manifest)
	if err != nil || manifest.ID != oldMonitorID {
		t.Fatal("missing canonical monitor fixture")
	}
	row := modules.PersistedModule{
		ModuleID: oldMonitorID, Kind: string(manifest.Kind), Version: manifest.Version,
		Builtin: true, Enabled: false, ManifestJSON: string(raw),
		// Preserve unknown historical fields and exact original JSON bytes.
		SettingsJSON: `{ "poll_interval_sec":17,"show_ssh_counter":false,"historical":{"n":9007199254740993} }`,
		InstalledBy:  "synthetic-owner", InstalledAt: 12, UpdatedAt: 34,
	}
	if err := st.UpsertModule(row); err != nil {
		t.Fatal(err)
	}
	for _, scope := range []string{"global", "user:synthetic"} {
		if err := st.SetModuleKV(modules.KVEntry{ModuleID: oldMonitorID, Scope: scope,
			Key: "setting", Value: json.RawMessage(`{ "v": 9007199254740993 }`),
			UpdatedBy: "synthetic-actor", UpdatedAt: 56}); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.SetModuleSecret(oldMonitorID, "synthetic-name", "fixture-value", "synthetic-actor", 78); err != nil {
		t.Fatal(err)
	}
	return row
}

func readMonitorMigrationData(t *testing.T, st *Store) [][]string {
	t.Helper()
	// Compare actual persisted columns, including private value bytes only
	// within the synthetic test. Do not log them on a mismatch.
	var out [][]string
	for _, q := range []string{
		"SELECT module_id,kind,version,builtin,enabled,manifest_json,settings_json,installed_by,installed_at,updated_at FROM modules ORDER BY module_id",
		"SELECT module_id,scope,key,value_json,updated_by,updated_at FROM module_kv ORDER BY module_id,scope,key",
		"SELECT module_id,key,value,updated_by,updated_at FROM module_secrets ORDER BY module_id,key",
	} {
		rows, err := st.DB.Query(q)
		if err != nil {
			t.Fatal(err)
		}
		cols, err := rows.Columns()
		if err != nil {
			rows.Close()
			t.Fatal(err)
		}
		for rows.Next() {
			values := make([]string, len(cols))
			args := make([]any, len(cols))
			for i := range values {
				args[i] = &values[i]
			}
			if err := rows.Scan(args...); err != nil {
				rows.Close()
				t.Fatal(err)
			}
			out = append(out, values)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
	return out
}

func TestOfflineBuiltinIdentityMigrationRoundTrip(t *testing.T) {
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	initial := st
	t.Cleanup(func() { _ = initial.Close() })
	old := seedMonitorMigration(t, st)
	other := modules.Manifest{ID: "community.unrelated", Name: "Unrelated fixture", Version: "1.0.0",
		Kind: modules.KindClient, APIVersion: modules.CoreAPIVersion,
		Entrypoints: modules.Entrypoints{Client: &modules.ClientEntrypoint{Slot: "widget", ViewType: "declarative"}}}
	otherRaw, err := json.Marshal(other)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertModule(modules.PersistedModule{ModuleID: other.ID, Kind: string(other.Kind), Version: other.Version,
		ManifestJSON: string(otherRaw), SettingsJSON: `{"unrelated":true}`, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleKV(modules.KVEntry{ModuleID: other.ID, Scope: "global", Key: "k", Value: json.RawMessage(`"v"`)}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleSecret(other.ID, "fixture", "unrelated-fixture", "synthetic-actor", 99); err != nil {
		t.Fatal(err)
	}
	before := readMonitorMigrationData(t, st)
	ctx := context.Background()
	if err := st.RenameBuiltinModuleIdentity(ctx, old, newMonitorID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetModule(oldMonitorID); !errors.Is(err, modules.ErrModuleNotFound) {
		t.Fatalf("old identity still exists: %v", err)
	}
	newRow, err := st.GetModule(newMonitorID)
	if err != nil {
		t.Fatal(err)
	}
	var m modules.Manifest
	if err := json.Unmarshal([]byte(old.ManifestJSON), &m); err != nil {
		t.Fatal(err)
	}
	m.ID = newMonitorID
	raw, _ := json.Marshal(m)
	expected := old
	expected.ModuleID, expected.ManifestJSON = newMonitorID, string(raw)
	if newRow != expected {
		t.Fatal("module metadata or settings changed unexpectedly")
	}
	after := readMonitorMigrationData(t, st)
	want := make([][]string, len(before))
	for i, row := range before {
		want[i] = append([]string(nil), row...)
		if want[i][0] == oldMonitorID {
			want[i][0] = newMonitorID
		}
	}
	want[0][5] = string(raw)
	if !reflect.DeepEqual(after, want) {
		t.Fatal("owned data or audit metadata was not preserved")
	}
	// Reopening the actual database does not re-run the offline primitive.
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	st = reopened
	if !reflect.DeepEqual(readMonitorMigrationData(t, st), after) {
		t.Fatal("committed migration did not persist across reopen")
	}
	if err := st.RenameBuiltinModuleIdentity(ctx, old, newMonitorID); !errors.Is(err, modules.ErrModuleNotFound) {
		t.Fatalf("unexpected repeat result: %v", err)
	}
	if err := st.RenameBuiltinModuleIdentity(ctx, newRow, oldMonitorID); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(readMonitorMigrationData(t, st), before) {
		t.Fatal("reverse migration failed to restore exact prior state")
	}
}

func TestOfflineBuiltinIdentityMigrationDenialsAndRollback(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(*testing.T, *Store, *modules.PersistedModule, *string)
		want  error
	}{
		{"stale snapshot", func(t *testing.T, st *Store, row *modules.PersistedModule, _ *string) {
			if _, err := st.DB.Exec("UPDATE modules SET settings_json='{}' WHERE module_id=?", row.ModuleID); err != nil {
				t.Fatal(err)
			}
		}, ErrConflict},
		{"target occupied", func(t *testing.T, st *Store, row *modules.PersistedModule, target *string) {
			if _, err := st.DB.Exec(`INSERT INTO modules SELECT ?,kind,version,builtin,enabled,manifest_json,settings_json,installed_by,installed_at,updated_at FROM modules WHERE module_id=?`, *target, row.ModuleID); err != nil {
				t.Fatal(err)
			}
		}, modules.ErrModuleExists},
		{"untrusted destination", func(_ *testing.T, _ *Store, _ *modules.PersistedModule, target *string) {
			*target = "community.tamagotchi"
		}, modules.ErrBuiltinProtected},
		{"nonbuiltin source", func(_ *testing.T, _ *Store, row *modules.PersistedModule, _ *string) {
			row.Builtin = false
		}, modules.ErrBuiltinProtected},
		{"ambiguous manifest", func(_ *testing.T, _ *Store, row *modules.PersistedModule, _ *string) {
			row.ManifestJSON = " " + row.ManifestJSON
		}, modules.ErrInvalidManifest},
		{"disabled optional dependent", func(t *testing.T, st *Store, row *modules.PersistedModule, _ *string) {
			seedIdentityDependency(t, st, row.ModuleID)
		}, modules.ErrDependentActive},
		{"future target dependent", func(t *testing.T, st *Store, _ *modules.PersistedModule, target *string) {
			seedIdentityDependency(t, st, *target)
		}, modules.ErrDependentActive},
		{"corrupt dependent", func(t *testing.T, st *Store, _ *modules.PersistedModule, _ *string) {
			if err := st.UpsertModule(modules.PersistedModule{ModuleID: "community.corrupt", Kind: "client", Version: "1.0.0", ManifestJSON: "{bad", SettingsJSON: "{}"}); err != nil {
				t.Fatal(err)
			}
		}, modules.ErrInvalidManifest},
		{"unreviewed cascading child", func(t *testing.T, st *Store, row *modules.PersistedModule, _ *string) {
			if _, err := st.DB.Exec("CREATE TABLE future_child (module_id TEXT REFERENCES modules(module_id) ON UPDATE CASCADE)"); err != nil {
				t.Fatal(err)
			}
			if _, err := st.DB.Exec("INSERT INTO future_child VALUES (?)", row.ModuleID); err != nil {
				t.Fatal(err)
			}
		}, nil},
		{"unreviewed cascading grandchild", func(t *testing.T, st *Store, row *modules.PersistedModule, _ *string) {
			if _, err := st.DB.Exec(`CREATE TABLE future_grandchild (
				module_id TEXT, scope TEXT, key TEXT,
				FOREIGN KEY(module_id,scope,key) REFERENCES module_kv(module_id,scope,key) ON UPDATE CASCADE)`); err != nil {
				t.Fatal(err)
			}
			if _, err := st.DB.Exec("INSERT INTO future_grandchild VALUES (?, 'global', 'setting')", row.ModuleID); err != nil {
				t.Fatal(err)
			}
		}, nil},
		{"unexpected trigger", func(t *testing.T, st *Store, _ *modules.PersistedModule, _ *string) {
			if _, err := st.DB.Exec(`CREATE TRIGGER change_settings_after_identity AFTER UPDATE OF module_id ON modules
				BEGIN UPDATE modules SET settings_json='{}' WHERE module_id=NEW.module_id; END`); err != nil {
				t.Fatal(err)
			}
		}, nil},
		{"temporary trigger", func(t *testing.T, st *Store, _ *modules.PersistedModule, _ *string) {
			if _, err := st.DB.Exec(`CREATE TEMP TRIGGER change_temp_settings AFTER UPDATE OF module_id ON modules
				BEGIN UPDATE modules SET settings_json='{}' WHERE module_id=NEW.module_id; END`); err != nil {
				t.Fatal(err)
			}
		}, nil},
		{"secret write failure after parent and KV move", func(t *testing.T, st *Store, _ *modules.PersistedModule, _ *string) {
			// Inject a constraint at the final write rather than a trigger,
			// so the preflight succeeds and a real partial transaction fails.
			for _, q := range []string{
				`CREATE TABLE constrained_secrets (
					module_id TEXT NOT NULL REFERENCES modules(module_id) ON DELETE CASCADE
						CHECK(module_id <> 'builtin.server-monitor'),
					key TEXT NOT NULL,value TEXT NOT NULL,updated_by TEXT NOT NULL DEFAULT '',
					updated_at INTEGER NOT NULL, PRIMARY KEY(module_id,key))`,
				"INSERT INTO constrained_secrets SELECT * FROM module_secrets",
				"DROP TABLE module_secrets",
				"ALTER TABLE constrained_secrets RENAME TO module_secrets",
			} {
				if _, err := st.DB.Exec(q); err != nil {
					t.Fatal(err)
				}
			}
		}, nil},
		{"preexisting orphan", func(t *testing.T, st *Store, _ *modules.PersistedModule, _ *string) {
			for _, sql := range []string{"PRAGMA foreign_keys=OFF", "INSERT INTO module_kv(module_id,scope,key,value_json,updated_at) VALUES ('missing','global','orphan','{}',1)", "PRAGMA foreign_keys=ON"} {
				if _, err := st.DB.Exec(sql); err != nil {
					t.Fatal(err)
				}
			}
		}, nil},
		{"foreign key enforcement disabled", func(t *testing.T, st *Store, _ *modules.PersistedModule, _ *string) {
			if _, err := st.DB.Exec("PRAGMA foreign_keys=OFF"); err != nil {
				t.Fatal(err)
			}
		}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			st, err := Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			row := seedMonitorMigration(t, st)
			target := newMonitorID
			tc.setup(t, st, &row, &target)
			before := readMonitorMigrationData(t, st)
			err = st.RenameBuiltinModuleIdentity(context.Background(), row, target)
			if err == nil || (tc.want != nil && !errors.Is(err, tc.want)) {
				t.Fatalf("unexpected migration result: %v", err)
			}
			if tc.name == "secret write failure after parent and KV move" && !strings.Contains(err.Error(), "CHECK constraint failed") {
				t.Fatalf("failure did not reach actual constrained final write: %v", err)
			}
			if !reflect.DeepEqual(readMonitorMigrationData(t, st), before) {
				t.Fatal("denied or failed migration modified stored data")
			}
			for _, table := range []string{"future_child", "future_grandchild"} {
				var exists int
				if err := st.DB.QueryRow("SELECT COUNT(*) FROM sqlite_schema WHERE name=?", table).Scan(&exists); err != nil {
					t.Fatal(err)
				}
				if exists != 0 {
					var id string
					if err := st.DB.QueryRow("SELECT module_id FROM " + table).Scan(&id); err != nil || id != oldMonitorID {
						t.Fatal("unreviewed relation modified")
					}
				}
			}
			var deferred int
			if err := st.DB.QueryRow("PRAGMA defer_foreign_keys").Scan(&deferred); err != nil || deferred != 0 {
				t.Fatalf("deferred foreign key checks leaked beyond transaction: %d / %v", deferred, err)
			}
		})
	}
}

func TestOfflineBuiltinIdentityMigrationConcurrentAndCancelled(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	old := seedMonitorMigration(t, st)
	before := readMonitorMigrationData(t, st)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := st.RenameBuiltinModuleIdentity(ctx, old, newMonitorID); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled call returned %v", err)
	}
	if !reflect.DeepEqual(readMonitorMigrationData(t, st), before) {
		t.Fatal("cancelled call changed data")
	}
	results := make(chan error, 2)
	start := make(chan struct{})
	for i := 0; i < 2; i++ {
		go func() {
			<-start
			results <- st.RenameBuiltinModuleIdentity(context.Background(), old, newMonitorID)
		}()
	}
	close(start)
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	if a != nil || !errors.Is(b, modules.ErrModuleNotFound) {
		t.Fatalf("expected one successful rename and one missing source, got %v / %v", a, b)
	}
	moved, err := st.GetModule(newMonitorID)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.RenameBuiltinModuleIdentity(context.Background(), moved, oldMonitorID); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(readMonitorMigrationData(t, st), before) {
		t.Fatal("concurrent callers duplicated or changed owned data")
	}
}

func seedIdentityDependency(t *testing.T, st *Store, id string) {
	t.Helper()
	m := modules.Manifest{ID: "community.dependent", Name: "Synthetic dependency", Version: "1.0.0",
		Kind: modules.KindClient, APIVersion: modules.CoreAPIVersion,
		Dependencies: []modules.Dependency{{ID: id, Optional: true}},
		Entrypoints:  modules.Entrypoints{Client: &modules.ClientEntrypoint{Slot: "widget", ViewType: "declarative"}}}
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpsertModule(modules.PersistedModule{ModuleID: m.ID, Kind: string(m.Kind), Version: m.Version,
		ManifestJSON: string(raw), SettingsJSON: "{}", Enabled: false}); err != nil {
		t.Fatal(fmt.Errorf("seed dependent: %w", err))
	}
}
