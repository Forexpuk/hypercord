package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"hypercord/server/internal/modules"
	"hypercord/server/internal/store"
)

func seedSnapshot(t *testing.T, mutate func(*store.Store, modules.PersistedModule)) string {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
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
	row := modules.PersistedModule{ModuleID: manifest.ID, Kind: string(manifest.Kind), Version: manifest.Version,
		Builtin: true, Enabled: false, ManifestJSON: string(raw), SettingsJSON: `{"poll_interval_sec":17,"show_ssh_counter":false,"historical":9007199254740993}`,
		InstalledBy: "synthetic-owner", InstalledAt: 12, UpdatedAt: 34}
	if err := st.UpsertModule(row); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleKV(modules.KVEntry{ModuleID: row.ModuleID, Scope: "global", Key: "fixture", Value: json.RawMessage(`{"n":9007199254740993}`), UpdatedAt: 56}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetModuleSecret(row.ModuleID, "fixture", "synthetic-private-value", "synthetic", 78); err != nil {
		t.Fatal(err)
	}
	if mutate != nil {
		mutate(st, row)
	}
	path := filepath.Join(t.TempDir(), "closed.db")
	if _, err := st.DB.Exec("VACUUM INTO ?", path); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func invoke(t *testing.T, args ...string) receipt {
	t.Helper()
	var output bytes.Buffer
	if err := run(context.Background(), args, &output); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(output.String(), "synthetic-private-value") || strings.Contains(output.String(), "historical") {
		t.Fatal("sensitive settings exposed in receipt")
	}
	var result receipt
	if err := json.Unmarshal(output.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result
}
func contents(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
func assertPrivate(t *testing.T, path string, want os.FileMode) {
	t.Helper()
	info, err := os.Stat(path)
	if err != nil || info.Mode().Perm() != want {
		t.Fatalf("incorrect mode for staged artifact: %v", err)
	}
}
func assertRow(t *testing.T, dbPath, id string, enabled bool, interval string) {
	t.Helper()
	// Open a separate copy with actual Store.Open; no output hash changes.
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "hypercord.db"), contents(t, dbPath), 0600); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	reg := modules.NewRegistry(st, nil)
	if err := reg.Bootstrap(context.Background()); err != nil {
		t.Fatal(err)
	}
	row, err := st.GetModule(id)
	if err != nil || row.Enabled != enabled || row.InstalledBy != "synthetic-owner" || row.InstalledAt != 12 {
		t.Fatal("persisted monitor state lost")
	}
	var settings map[string]json.RawMessage
	if err := json.Unmarshal([]byte(row.SettingsJSON), &settings); err != nil || string(settings["historical"]) != "9007199254740993" || string(settings["poll_interval_sec"]) != interval {
		t.Fatal("settings lost")
	}
	if reg.MonitorOwner() != id {
		t.Fatal("unexpected runtime owner")
	}
	secrets, err := st.GetModuleSecrets(id)
	if err != nil || secrets["fixture"] != "synthetic-private-value" {
		t.Fatal("owned secret lost")
	}
	other := modules.BuiltinTamagotchiID
	if id == other {
		other = modules.BuiltinServerMonitorID
	}
	if _, err := st.GetModule(other); !errors.Is(err, modules.ErrModuleNotFound) {
		t.Fatal("duplicate monitor")
	}
}

func TestMonitorMigratePlanApplyReverse(t *testing.T) {
	src := seedSnapshot(t, nil)
	original := contents(t, src)
	plan := invoke(t, "--source", src, "--operation", "forward")
	if plan.Applied || plan.Enabled || plan.SourceIdentity != modules.BuiltinTamagotchiID || plan.TargetIdentity != modules.BuiltinServerMonitorID || plan.StagedSHA256 != "" {
		t.Fatal("incorrect plan")
	}
	output := filepath.Join(t.TempDir(), "new-output")
	applied := invoke(t, "--source", src, "--operation", "forward", "--apply", "--expect-sha256", plan.SourceSHA256, "--output", output)
	if !applied.Applied || applied.SourceSHA256 != plan.SourceSHA256 || !digestPattern.MatchString(applied.StagedSHA256) {
		t.Fatal("incorrect apply receipt")
	}
	assertPrivate(t, output, 0700)
	for _, file := range []string{"backup.db", "hypercord.db", "result.json"} {
		assertPrivate(t, filepath.Join(output, file), 0600)
	}
	if !bytes.Equal(contents(t, src), original) || !bytes.Equal(contents(t, filepath.Join(output, "backup.db")), original) {
		t.Fatal("source or backup changed")
	}
	var stored receipt
	if err := json.Unmarshal(contents(t, filepath.Join(output, "result.json")), &stored); err != nil || !reflect.DeepEqual(stored, applied) {
		t.Fatal("receipt mismatch")
	}
	stage := filepath.Join(output, "hypercord.db")
	digest, err := hashFile(context.Background(), stage)
	if err != nil || digest != applied.StagedSHA256 {
		t.Fatal("staged hash mismatch")
	}
	assertRow(t, stage, modules.BuiltinServerMonitorID, false, "17")
	// Simulate post-cutover startup and settings edit on a separate service
	// copy, then produce a fresh standalone snapshot for reversal.
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "hypercord.db"), contents(t, stage), 0600); err != nil {
		t.Fatal(err)
	}
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	reg := modules.NewRegistry(st, nil)
	ctx := context.Background()
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	admin := modules.Actor{UserID: "synthetic-admin", Role: "admin"}
	if _, err := reg.UpdateSettings(modules.BuiltinServerMonitorID, map[string]any{"poll_interval_sec": float64(29)}, admin); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.SetEnabled(ctx, modules.BuiltinServerMonitorID, true, admin); err != nil {
		t.Fatal(err)
	}
	latest := filepath.Join(t.TempDir(), "current.db")
	if _, err := st.DB.Exec("VACUUM INTO ?", latest); err != nil {
		t.Fatal(err)
	}
	latestBytes := contents(t, latest)
	reverse := invoke(t, "--source", latest, "--operation", "reverse")
	if !reverse.Enabled || reverse.SourceIdentity != modules.BuiltinServerMonitorID {
		t.Fatal("reverse plan used stale state")
	}
	reverseOut := filepath.Join(t.TempDir(), "reverse")
	invoke(t, "--source", latest, "--operation", "reverse", "--apply", "--expect-sha256", reverse.SourceSHA256, "--output", reverseOut)
	assertRow(t, filepath.Join(reverseOut, "hypercord.db"), modules.BuiltinTamagotchiID, true, "29")
	if !bytes.Equal(contents(t, latest), latestBytes) || !bytes.Equal(contents(t, filepath.Join(reverseOut, "backup.db")), latestBytes) {
		t.Fatal("reverse source or backup changed")
	}
	if actual, err := hashFile(ctx, stage); err != nil || actual != applied.StagedSHA256 {
		t.Fatal("later operation changed prior result")
	}
}

func TestMonitorMigrateRefusesUnsafeInputs(t *testing.T) {
	src := seedSnapshot(t, nil)
	plan := invoke(t, "--source", src, "--operation", "forward")
	original := contents(t, src)
	for _, tc := range []struct {
		name string
		args func(string) []string
	}{
		{"missing confirmation", func(out string) []string {
			return []string{"--source", src, "--operation", "forward", "--apply", "--output", out}
		}},
		{"wrong digest", func(out string) []string {
			return []string{"--source", src, "--operation", "forward", "--apply", "--expect-sha256", strings.Repeat("0", 64), "--output", out}
		}},
		{"plan with output", func(out string) []string { return []string{"--source", src, "--operation", "forward", "--output", out} }},
		{"wrong operation", func(out string) []string {
			return []string{"--source", src, "--operation", "rename", "--apply", "--expect-sha256", plan.SourceSHA256, "--output", out}
		}},
		{"wrong source identity", func(out string) []string {
			return []string{"--source", src, "--operation", "reverse", "--apply", "--expect-sha256", plan.SourceSHA256, "--output", out}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out := filepath.Join(t.TempDir(), "result")
			var buf bytes.Buffer
			if err := run(context.Background(), tc.args(out), &buf); err == nil {
				t.Fatal("unsafe operation accepted")
			}
			if buf.Len() != 0 {
				t.Fatal("failure emitted success receipt")
			}
			if _, err := os.Stat(out); !os.IsNotExist(err) {
				t.Fatal("failure left usable output")
			}
			if !bytes.Equal(original, contents(t, src)) {
				t.Fatal("failure changed source")
			}
		})
	}
	t.Run("existing destination", func(t *testing.T) {
		out := t.TempDir()
		sentinel := filepath.Join(out, "keep")
		if err := os.WriteFile(sentinel, []byte("existing"), 0600); err != nil {
			t.Fatal(err)
		}
		if err := run(context.Background(), []string{"--source", src, "--operation", "forward", "--apply", "--expect-sha256", plan.SourceSHA256, "--output", out}, &bytes.Buffer{}); err == nil {
			t.Fatal("existing directory accepted")
		}
		if string(contents(t, sentinel)) != "existing" {
			t.Fatal("existing output changed")
		}
	})
	t.Run("sidecar", func(t *testing.T) {
		if err := os.WriteFile(src+"-wal", []byte("fixture"), 0600); err != nil {
			t.Fatal(err)
		}
		defer os.Remove(src + "-wal")
		if err := run(context.Background(), []string{"--source", src, "--operation", "forward"}, &bytes.Buffer{}); err == nil {
			t.Fatal("sidecar accepted")
		}
	})
	t.Run("symlink", func(t *testing.T) {
		link := filepath.Join(t.TempDir(), "link.db")
		if err := os.Symlink(src, link); err != nil {
			t.Skip("symlink unavailable")
		}
		if err := run(context.Background(), []string{"--source", link, "--operation", "forward"}, &bytes.Buffer{}); err == nil {
			t.Fatal("symlink accepted")
		}
	})
	t.Run("missing and corrupt", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "bad.db")
		for i := 0; i < 2; i++ {
			if err := run(context.Background(), []string{"--source", path, "--operation", "forward"}, &bytes.Buffer{}); err == nil {
				t.Fatal("invalid source accepted")
			}
			if i == 0 {
				if err := os.WriteFile(path, bytes.Repeat([]byte{1}, 200), 0600); err != nil {
					t.Fatal(err)
				}
			}
		}
	})
	t.Run("cancelled", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		if err := run(ctx, []string{"--source", src, "--operation", "forward"}, &bytes.Buffer{}); err == nil {
			t.Fatal("cancelled plan accepted")
		}
	})
}

func TestMonitorMigratePlanRunsRealTransactionPreflight(t *testing.T) {
	for _, tc := range []struct {
		name   string
		mutate func(*store.Store, modules.PersistedModule)
	}{
		{"target collision", func(st *store.Store, row modules.PersistedModule) {
			row.ModuleID = modules.BuiltinServerMonitorID
			if err := st.UpsertModule(row); err != nil {
				t.Fatal(err)
			}
		}},
		{"unreviewed manifest", func(st *store.Store, row modules.PersistedModule) {
			var m modules.Manifest
			if err := json.Unmarshal([]byte(row.ManifestJSON), &m); err != nil {
				t.Fatal(err)
			}
			m.Name = "different"
			raw, err := json.Marshal(m)
			if err != nil {
				t.Fatal(err)
			}
			row.ManifestJSON = string(raw)
			if err := st.UpsertModule(row); err != nil {
				t.Fatal(err)
			}
		}},
		{"dependent module", func(st *store.Store, row modules.PersistedModule) {
			m := modules.Manifest{ID: "community.dependent", Name: "fixture", Version: "1.0.0", Kind: modules.KindClient, APIVersion: modules.CoreAPIVersion,
				Dependencies: []modules.Dependency{{ID: row.ModuleID, Optional: true}}, Entrypoints: modules.Entrypoints{Client: &modules.ClientEntrypoint{Slot: "widget", ViewType: "declarative"}}}
			raw, err := json.Marshal(m)
			if err != nil {
				t.Fatal(err)
			}
			if err := st.UpsertModule(modules.PersistedModule{ModuleID: m.ID, Kind: string(m.Kind), Version: m.Version, ManifestJSON: string(raw), SettingsJSON: "{}"}); err != nil {
				t.Fatal(err)
			}
		}},
		{"unexpected trigger", func(st *store.Store, _ modules.PersistedModule) {
			if _, err := st.DB.Exec("CREATE TRIGGER unexpected AFTER UPDATE OF module_id ON modules BEGIN SELECT 1; END"); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			source := seedSnapshot(t, tc.mutate)
			before := contents(t, source)
			var buf bytes.Buffer
			if err := run(context.Background(), []string{"--source", source, "--operation", "forward"}, &buf); err == nil {
				t.Fatal("plan accepted denied transaction")
			}
			if buf.Len() != 0 || !bytes.Equal(before, contents(t, source)) {
				t.Fatal("denied plan altered source or emitted receipt")
			}
		})
	}
}
