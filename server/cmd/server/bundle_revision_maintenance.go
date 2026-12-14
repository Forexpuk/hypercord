package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"hypercord/server/internal/store"
)

// invalidateBundleRevisionsAfterRestore is a one-shot maintenance operation.
// The caller must stop the application service and point DATA_DIR at the restored
// volume. Store.Open installs/repairs the persistent CAS guard first; this explicit
// increment then invalidates snapshots even when the restored backup already had
// the guard and therefore needed no schema repair.
func invalidateBundleRevisionsAfterRestore(dataDir string) error {
	if dataDir == "" {
		return errors.New("DATA_DIR is required")
	}
	dbPath := filepath.Join(dataDir, "hypercord.db")
	info, err := os.Lstat(dbPath)
	if err != nil {
		return fmt.Errorf("inspect restored database: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("restored database must be a non-empty regular file")
	}
	st, err := store.Open(dataDir)
	if err != nil {
		return fmt.Errorf("open restored database and install CAS guard: %w", err)
	}
	defer func() { _ = st.Close() }()
	if err := st.InvalidateBundleRevisionsAfterRestore(); err != nil {
		return fmt.Errorf("invalidate restored bundle revisions: %w", err)
	}
	return nil
}
