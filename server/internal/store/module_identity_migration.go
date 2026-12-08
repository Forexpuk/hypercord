package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"hypercord/server/internal/modules"
)

// RenameBuiltinModuleIdentity is an offline migration primitive. Call only
// with the registry stopped, on an explicitly selected database after backup.
// It is not a startup migration, API action, or module capability. The caller
// must separately arrange compatible manifests/handlers, clients, and rollout.
// It changes only the persisted identity; all other row values and owned data
// remain unchanged. The expected row is an optimistic concurrency precondition.
func (s *Store) RenameBuiltinModuleIdentity(ctx context.Context, expected modules.PersistedModule, targetID string) error {
	if !expected.Builtin || !strings.HasPrefix(expected.ModuleID, "builtin.") ||
		!strings.HasPrefix(targetID, "builtin.") || targetID == expected.ModuleID {
		return modules.ErrBuiltinProtected
	}
	var manifest modules.Manifest
	if err := json.Unmarshal([]byte(expected.ManifestJSON), &manifest); err != nil {
		return modules.ErrInvalidManifest
	}
	// The legacy registry writes canonical typed manifests. Reject ambiguous,
	// unknown, or noncanonical fields rather than silently discarding them.
	canonical, err := json.Marshal(manifest)
	if err != nil || string(canonical) != expected.ManifestJSON ||
		!manifest.Builtin || manifest.ID != expected.ModuleID ||
		string(manifest.Kind) != expected.Kind || manifest.Version != expected.Version {
		return modules.ErrInvalidManifest
	}
	if err := modules.ValidateManifest(manifest); err != nil {
		return err
	}
	manifest.ID = targetID
	if err := modules.ValidateManifest(manifest); err != nil {
		return err
	}
	targetRaw, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	// Foreign keys must remain enforced; defer only their checking until the
	// parent and all children have moved. Never delete the parent (CASCADE).
	var foreignKeys int
	if err := tx.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&foreignKeys); err != nil {
		return err
	}
	if foreignKeys != 1 {
		return errors.New("module identity migration requires foreign key enforcement")
	}
	if _, err := tx.ExecContext(ctx, "PRAGMA defer_foreign_keys = ON"); err != nil {
		return err
	}
	var current modules.PersistedModule
	var builtin, enabled int
	err = tx.QueryRowContext(ctx, `SELECT module_id, kind, version, builtin, enabled,
		manifest_json, settings_json, installed_by, installed_at, updated_at
		FROM modules WHERE module_id = ?`, expected.ModuleID).
		Scan(&current.ModuleID, &current.Kind, &current.Version, &builtin, &enabled,
			&current.ManifestJSON, &current.SettingsJSON, &current.InstalledBy,
			&current.InstalledAt, &current.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return modules.ErrModuleNotFound
	}
	if err != nil {
		return err
	}
	current.Builtin, current.Enabled = builtin != 0, enabled != 0
	if current != expected || builtin != 1 || (enabled != 0 && enabled != 1) {
		return ErrConflict
	}
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM modules WHERE module_id = ?", targetID).Scan(&count); err != nil {
		return err
	}
	if count != 0 {
		return modules.ErrModuleExists
	}
	// Refuse automatic rebinding of any dependent manifest, even optional or
	// disabled ones. A dependency is a contract, not just a foreign key.
	rows, err := tx.QueryContext(ctx, "SELECT module_id, manifest_json FROM modules WHERE module_id <> ?", expected.ModuleID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var id, raw string
		var m modules.Manifest
		if err := rows.Scan(&id, &raw); err != nil {
			rows.Close()
			return err
		}
		if err := json.Unmarshal([]byte(raw), &m); err != nil || m.ID != id {
			rows.Close()
			return fmt.Errorf("%w: cannot inspect dependency manifest %q", modules.ErrInvalidManifest, id)
		}
		for _, dep := range m.Dependencies {
			if dep.ID == expected.ModuleID || dep.ID == targetID {
				rows.Close()
				return fmt.Errorf("%w: identity referenced by %q", modules.ErrDependentActive, id)
			}
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	// Refuse unreviewed FK topology, including future ON UPDATE CASCADE
	// relationships. Only the two currently owned tables may be moved.
	if err := checkModuleMigrationTopology(ctx, tx); err != nil {
		return err
	}
	if err := checkModuleMigrationForeignKeys(ctx, tx); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, "UPDATE modules SET module_id = ?, manifest_json = ? WHERE module_id = ?", targetID, string(targetRaw), expected.ModuleID)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return ErrConflict
	}
	for _, query := range []string{
		"UPDATE module_kv SET module_id = ? WHERE module_id = ?",
		"UPDATE module_secrets SET module_id = ? WHERE module_id = ?",
	} {
		if _, err := tx.ExecContext(ctx, query, targetID, expected.ModuleID); err != nil {
			return err
		}
	}
	if err := checkModuleMigrationForeignKeys(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

func checkModuleMigrationForeignKeys(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return err
	}
	defer rows.Close()
	if rows.Next() {
		return errors.New("module identity migration detected foreign key violation")
	}
	return rows.Err()
}

func checkModuleMigrationTopology(ctx context.Context, tx *sql.Tx) error {
	// A custom trigger can change data outside the expected identity columns
	// without violating an FK. Do not execute it as part of this migration.
	var triggers int
	if err := tx.QueryRowContext(ctx, `SELECT
		(SELECT COUNT(*) FROM sqlite_schema WHERE type='trigger' AND tbl_name IN ('modules','module_kv','module_secrets')) +
		(SELECT COUNT(*) FROM sqlite_temp_schema WHERE type='trigger' AND tbl_name IN ('modules','module_kv','module_secrets'))`).Scan(&triggers); err != nil {
		return err
	}
	if triggers != 0 {
		return errors.New("unreviewed module identity migration trigger")
	}
	rows, err := tx.QueryContext(ctx, `SELECT s.name, f."table", f."from", f."to", f.on_update, f.on_delete
		FROM sqlite_schema AS s, pragma_foreign_key_list(s.name) AS f
		WHERE s.type = 'table' AND f."table" IN ('modules', 'module_kv', 'module_secrets')`)
	if err != nil {
		return err
	}
	defer rows.Close()
	seen := map[string]bool{}
	for rows.Next() {
		var table, parent, from, to, onUpdate, onDelete string
		if err := rows.Scan(&table, &parent, &from, &to, &onUpdate, &onDelete); err != nil {
			return err
		}
		if parent != "modules" || (table != "module_kv" && table != "module_secrets") || seen[table] ||
			from != "module_id" || to != "module_id" || onUpdate != "NO ACTION" || onDelete != "CASCADE" {
			return errors.New("unreviewed module identity foreign key topology")
		}
		seen[table] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(seen) != 2 {
		return errors.New("module identity migration requires both owned foreign keys")
	}
	return nil
}
