// monitor-migrate stages an offline monitor identity move on a closed,
// standalone SQLite snapshot. It never writes to the source database or
// installs its output into a running service.
package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"

	"hypercord/server/internal/modules"
	"hypercord/server/internal/store"
)

var digestPattern = regexp.MustCompile("^[0-9a-f]{64}$")

type receipt struct {
	Operation      string `json:"operation"`
	Applied        bool   `json:"applied"`
	SourceSHA256   string `json:"source_sha256"`
	SourceIdentity string `json:"source_identity"`
	TargetIdentity string `json:"target_identity"`
	Enabled        bool   `json:"enabled"`
	StagedSHA256   string `json:"staged_sha256,omitempty"`
}

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt)
	defer cancel()
	if err := run(ctx, os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

// Errors deliberately contain only operation phases, never raw SQL values,
// manifests, settings, secrets, or SQLite error payloads.
func run(ctx context.Context, args []string, out io.Writer) error {
	fs := flag.NewFlagSet("monitor-migrate", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	source := fs.String("source", "", "closed standalone SQLite snapshot")
	op := fs.String("operation", "", "forward or reverse")
	apply := fs.Bool("apply", false, "produce a staged output")
	expect := fs.String("expect-sha256", "", "source digest from successful plan")
	output := fs.String("output", "", "new private output directory")
	if err := fs.Parse(args); errors.Is(err, flag.ErrHelp) {
		_, err := fmt.Fprintln(out, "Usage: monitor-migrate --source PATH --operation forward|reverse [--apply --expect-sha256 HEX --output NEW_DIRECTORY]\nWithout --apply, test the migration on a disposable copy. The input must be a closed standalone SQLite snapshot. Never use an active service database.")
		return err
	} else if err != nil || fs.NArg() != 0 {
		return errors.New("invalid arguments; use --help")
	}
	if *source == "" || (*op != "forward" && *op != "reverse") {
		return errors.New("source and explicit forward/reverse operation required")
	}
	if *apply {
		if *output == "" || !digestPattern.MatchString(*expect) {
			return errors.New("apply requires a new output directory and lowercase source SHA-256 from plan")
		}
	} else if *output != "" || *expect != "" {
		return errors.New("output and expected digest require --apply")
	}
	src, err := filepath.Abs(*source)
	if err != nil || checkClosedSnapshot(src) != nil {
		return errors.New("source must be an existing regular standalone snapshot without SQLite sidecars")
	}

	var dir string
	if *apply {
		dir, err = filepath.Abs(*output)
		if err != nil {
			return errors.New("invalid output directory")
		}
		// Exclusive mkdir, never overwrite a previous result or use a
		// directory chosen by someone else.
		err = os.Mkdir(dir, 0700)
	} else {
		dir, err = os.MkdirTemp("", "monitor-migrate-plan-")
	}
	if err != nil {
		return errors.New("cannot create private staging directory")
	}
	success := false
	defer func() {
		if !*apply || !success {
			_ = os.RemoveAll(dir)
		}
	}()
	backup := filepath.Join(dir, "backup.db")
	stage := filepath.Join(dir, "hypercord.db")
	digest, err := copyDigest(ctx, src, backup)
	if err != nil {
		return errors.New("snapshot copy failed")
	}
	if *apply && digest != *expect {
		return errors.New("source digest differs from approved plan")
	}
	stageDigest, err := copyDigest(ctx, backup, stage)
	if err != nil || stageDigest != digest {
		return errors.New("staging copy failed verification")
	}

	sourceID, targetID := modules.BuiltinTamagotchiID, modules.BuiltinServerMonitorID
	if *op == "reverse" {
		sourceID, targetID = targetID, sourceID
	}
	enabled, err := moveStaged(ctx, stage, sourceID, targetID)
	if err != nil {
		return err
	}
	// Best-effort detection of concurrent snapshot modification. The
	// closed-snapshot contract remains mandatory; no source lock is claimed.
	actual, err := hashFile(ctx, src)
	if err != nil || actual != digest || checkClosedSnapshot(src) != nil {
		return errors.New("source changed during staging")
	}
	actual, err = hashFile(ctx, backup)
	if err != nil || actual != digest {
		return errors.New("backup changed during staging")
	}
	actual, err = hashFile(ctx, stage)
	if err != nil || checkClosedSnapshot(stage) != nil {
		return errors.New("staged database is not standalone")
	}
	result := receipt{Operation: *op, Applied: *apply, SourceSHA256: digest, SourceIdentity: sourceID, TargetIdentity: targetID, Enabled: enabled}
	if *apply {
		result.StagedSHA256 = actual
		// A receipt is the completion marker. Interrupted or failed output
		// without a verified receipt must not be used.
		raw, err := json.MarshalIndent(result, "", "  ")
		if err != nil || writePrivate(filepath.Join(dir, "result.json"), append(raw, '\n')) != nil {
			return errors.New("cannot record completed staging receipt")
		}
	}
	if err := json.NewEncoder(out).Encode(result); err != nil {
		return errors.New("cannot report staging result")
	}
	success = true
	return nil
}

func checkClosedSnapshot(path string) error {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() < 100 {
		return errors.New("invalid source")
	}
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		if _, err := os.Lstat(path + suffix); !os.IsNotExist(err) {
			return errors.New("snapshot sidecar present")
		}
	}
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	var header [100]byte
	if _, err := io.ReadFull(f, header[:]); err != nil {
		return err
	}
	// SQLite rollback-journal format; a WAL-mode file without its WAL is
	// not an acceptable snapshot. VACUUM INTO produces a standalone file.
	if string(header[:16]) != "SQLite format 3\x00" || header[18] != 1 || header[19] != 1 {
		return errors.New("snapshot must be standalone rollback-journal SQLite")
	}
	return nil
}

type contextReader struct {
	ctx context.Context
	r   io.Reader
}

func (r contextReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.r.Read(p)
}

func copyDigest(ctx context.Context, src, dst string) (string, error) {
	f, err := os.Open(src)
	if err != nil {
		return "", err
	}
	defer f.Close()
	g, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return "", err
	}
	defer g.Close()
	h := sha256.New()
	if _, err := io.Copy(io.MultiWriter(g, h), contextReader{ctx, f}); err != nil {
		return "", err
	}
	if err := g.Sync(); err != nil {
		return "", err
	}
	if err := g.Close(); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func hashFile(ctx context.Context, path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, contextReader{ctx, f}); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func writePrivate(path string, data []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.Write(data); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	return f.Close()
}

func moveStaged(ctx context.Context, path, sourceID, targetID string) (bool, error) {
	// Do not use Store.Open: it applies schema migrations and creates
	// unrelated data directories. Work on the exact copied schema.
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(path)}
	q := u.Query()
	q.Set("mode", "rw")
	q.Add("_pragma", "foreign_keys(ON)")
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "trusted_schema(OFF)")
	u.RawQuery = q.Encode()
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return false, errors.New("cannot open staged database")
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	if err := verifyIntegrity(ctx, db); err != nil {
		return false, err
	}
	st := &store.Store{DB: db}
	row, err := st.GetModule(sourceID)
	if err != nil || modules.ValidateMonitorIdentityMove(row, targetID) != nil {
		return false, errors.New("source monitor missing or not an exact reviewed manifest")
	}
	if err := st.RenameBuiltinModuleIdentity(ctx, row, targetID); err != nil {
		// Expose only recognized, non-sensitive failure classes.
		switch {
		case errors.Is(err, modules.ErrModuleExists):
			return false, errors.New("target identity already exists")
		case errors.Is(err, modules.ErrDependentActive):
			return false, errors.New("dependent module prevents identity move")
		case errors.Is(err, store.ErrConflict):
			return false, errors.New("source row changed")
		default:
			return false, errors.New("identity transaction refused or failed")
		}
	}
	moved, err := st.GetModule(targetID)
	if err != nil || moved.Enabled != row.Enabled || moved.SettingsJSON != row.SettingsJSON {
		return false, errors.New("staged identity verification failed")
	}
	if _, err := st.GetModule(sourceID); !errors.Is(err, modules.ErrModuleNotFound) {
		return false, errors.New("source identity remains")
	}
	if err := verifyIntegrity(ctx, db); err != nil {
		return false, err
	}
	if err := db.Close(); err != nil {
		return false, errors.New("staged database close failed")
	}
	return moved.Enabled, nil
}

func verifyIntegrity(ctx context.Context, db *sql.DB) error {
	var result string
	if err := db.QueryRowContext(ctx, "PRAGMA integrity_check").Scan(&result); err != nil || strings.TrimSpace(result) != "ok" {
		return errors.New("database integrity check failed")
	}
	rows, err := db.QueryContext(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		return errors.New("foreign key check failed")
	}
	defer rows.Close()
	if rows.Next() || rows.Err() != nil {
		return errors.New("database has foreign key violations")
	}
	return nil
}
