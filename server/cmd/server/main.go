package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"hypercord/server/internal/api"
	"hypercord/server/internal/auth"
	"hypercord/server/internal/config"
	"hypercord/server/internal/push"
	"hypercord/server/internal/store"
	"hypercord/server/internal/ws"

	"github.com/google/uuid"
)

func main() {
	loadDotEnv(".env")
	loadDotEnv(filepath.Join("..", ".env"))

	if len(os.Args) > 1 && os.Args[1] == "--migrate-only" {
		if len(os.Args) != 2 {
			fmt.Fprintln(os.Stderr, "--migrate-only does not accept additional arguments")
			os.Exit(2)
		}
		cfg, err := config.LoadValidated()
		if err != nil {
			fmt.Fprintln(os.Stderr, "load migration configuration:", err)
			os.Exit(1)
		}
		if err := runMigrationsOnly(cfg.DataDir); err != nil {
			fmt.Fprintln(os.Stderr, "offline database migration failed:", err)
			os.Exit(1)
		}
		fmt.Fprintln(os.Stdout, "offline database migrations completed")
		return
	}

	if len(os.Args) > 1 && os.Args[1] == "--invalidate-bundle-revisions-after-restore" {
		if len(os.Args) != 2 {
			fmt.Fprintln(os.Stderr, "usage: hypercord-server --invalidate-bundle-revisions-after-restore")
			os.Exit(2)
		}
		if err := invalidateBundleRevisionsAfterRestore(strings.TrimSpace(os.Getenv("DATA_DIR"))); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Fprintln(os.Stdout, "restored bundle revisions invalidated; CAS guard verified")
		return
	}

	cfg, err := config.LoadValidated()
	if err != nil {
		slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError})).Error("invalid server configuration", "err", err)
		os.Exit(1)
	}
	lvl := slog.LevelInfo
	switch strings.ToLower(strings.TrimSpace(cfg.LogLevel)) {
	case "production", "warn", "warning":
		lvl = slog.LevelWarn
	case "debug", "verbose":
		lvl = slog.LevelDebug
	case "error":
		lvl = slog.LevelError
	}
	log := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: lvl}))

	st, err := store.Open(cfg.DataDir)
	if err != nil {
		log.Error("failed to open store", "err", err)
		os.Exit(1)
	}
	defer func() { _ = st.Close() }()
	if err := cleanupInterruptedChunkStaging(st.DataDir); err != nil {
		log.Error("recover interrupted chunk staging failed", "err", err)
		os.Exit(1)
	}
	recovered, err := st.RecoverInterruptedBlobCompletions()
	if err != nil {
		log.Error("recover interrupted uploads failed", "err", err)
		os.Exit(1)
	}
	if recovered > 0 {
		log.Warn("recovered interrupted uploads", "count", recovered)
	}
	// Expire metadata before serving requests, but do not drain inherited
	// physical deletions on the HTTP startup path.
	runExpiredCleanupWithReconciliation(st, log, false)

	am := auth.NewManager()
	hub := ws.NewHub(st, log)
	pushEnabled := false
	if credFile := strings.TrimSpace(os.Getenv("FIREBASE_CREDENTIALS_FILE")); credFile != "" {
		if ps, err := push.NewSender(credFile, log); err != nil {
			log.Warn("fcm push disabled", "err", err)
		} else if ps != nil {
			hub.SetPushSender(ps)
			pushEnabled = true
			log.Info("fcm push enabled")
		}
	}
	srv := api.NewServer(cfg, st, am, hub, log)

	httpServer := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           srv.Routes(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       90 * time.Second,
		MaxHeaderBytes:    32 * 1024,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	hub.StartPendingSignalMaintenance(ctx)
	defer hub.StopPendingSignalMaintenance()
	if pushEnabled {
		hub.StartPushWorkers(ctx)
		defer hub.StopPushWorkers()
	}

	listener, err := net.Listen("tcp", httpServer.Addr)
	if err != nil {
		log.Error("http server error", "err", err)
		os.Exit(1)
	}

	go func() {
		log.Info("HyperCord server listening", "addr", cfg.HTTPAddr, "data_dir", cfg.DataDir, "max_users", cfg.MaxUsers)
		if err := httpServer.Serve(listener); err != nil && err != http.ErrServerClosed {
			log.Error("http server error", "err", err)
			os.Exit(1)
		}
	}()

	go func() {
		ticker := time.NewTicker(1 * time.Hour)
		defer ticker.Stop()
		// The listener is bound; retry the durable queue immediately, then
		// continue with the existing periodic cleanup in this same worker.
		if ctx.Err() == nil {
			reconcilePendingBlobDeletions(st, log)
		}
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				runExpiredCleanup(st, log)
			}
		}
	}()

	<-ctx.Done()
	log.Info("shutting down...")
	hub.CloseSFU()
	shCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(shCtx)
}

// Called only before the HTTP listener starts, under the single-server
// storage ownership contract. Never remove live request staging files.
func cleanupInterruptedChunkStaging(dataDir string) error {
	root := filepath.Join(dataDir, "uploads")
	entries, err := os.ReadDir(root)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if !entry.Type().IsRegular() || !strings.HasPrefix(name, ".staging-") || !strings.HasSuffix(name, ".part") {
			continue
		}
		rest := strings.TrimSuffix(strings.TrimPrefix(name, ".staging-"), ".part")
		if len(rest) < 39 || rest[36] != '-' {
			continue
		}
		id, err := uuid.Parse(rest[:36])
		if err != nil || id.String() != rest[:36] {
			continue
		}
		index, random, ok := strings.Cut(rest[37:], "-")
		if !ok || index == "" || random == "" {
			continue
		}
		digits := func(value string) bool {
			for _, c := range value {
				if c < '0' || c > '9' {
					return false
				}
			}
			return true
		}
		if !digits(index) || !digits(random) {
			continue
		}
		if err := os.Remove(filepath.Join(root, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

func runExpiredCleanup(st *store.Store, log *slog.Logger) {
	runExpiredCleanupWithReconciliation(st, log, true)
}

func runExpiredCleanupWithReconciliation(st *store.Store, log *slog.Logger, reconcileBlobs bool) {
	now := time.Now().Unix()
	if _, err := st.CleanupExpired(now); err != nil {
		log.Error("expired data cleanup failed", "err", err)
		return
	}
	if reconcileBlobs {
		reconcilePendingBlobDeletions(st, log)
	}

	expiredMedia, err := st.ListExpiredSharedMedia(now)
	if err != nil {
		log.Error("expired shared media listing failed", "err", err)
		return
	}
	removedMedia := cleanupExpiredSharedMediaArtifacts(st.DataDir, expiredMedia, log)
	if err := st.DeleteExpiredSharedMedia(removedMedia, now); err != nil {
		log.Error("expired shared media metadata cleanup failed", "err", err)
	}
}

func cleanupExpiredSharedMediaArtifacts(dataDir string, ids []string, log *slog.Logger) []string {
	removed := make([]string, 0, len(ids))
	allowedExtensions := map[string]struct{}{
		".mp3": {}, ".ogg": {}, ".wav": {}, ".m4a": {}, ".aac": {},
		".opus": {}, ".flac": {}, ".mp4": {}, ".webm": {},
	}
	for _, id := range ids {
		ext := filepath.Ext(id)
		base := strings.TrimSuffix(id, ext)
		parsed, err := uuid.Parse(base)
		if err != nil || parsed.String() != base {
			log.Warn("skip cleanup for invalid shared media identifier", "media_id", id)
			continue
		}
		if _, ok := allowedExtensions[ext]; !ok {
			log.Warn("skip cleanup for unsupported shared media extension", "media_id", id)
			continue
		}
		mediaPath := filepath.Join(dataDir, "shared_media", id)
		if err := os.Remove(mediaPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Warn("remove expired shared media failed", "media_id", id, "err", err)
			continue
		}
		removed = append(removed, id)
	}
	return removed
}

func reconcilePendingBlobDeletions(st *store.Store, log *slog.Logger) {
	for {
		pending, err := st.ListPendingBlobDeletions(1000)
		if err != nil {
			log.Error("pending blob deletion listing failed", "err", err)
			return
		}
		if len(pending) == 0 {
			return
		}
		removed := cleanupExpiredArtifacts(st.DataDir, pending, log)
		for _, id := range removed {
			if err := st.CompletePendingBlobDeletion(id); err != nil {
				log.Warn("complete pending blob deletion failed", "blob_id", id, "err", err)
				// Do not spin forever on a persistent database error. The durable
				// queue row remains and will be retried on the next cleanup pass.
				return
			}
		}
		// Avoid spinning forever when any filesystem unlink failed (e.g. locked file).
		if len(removed) != len(pending) {
			return
		}
	}
}

func cleanupExpiredArtifacts(dataDir string, ids []string, log *slog.Logger) []string {
	removed := make([]string, 0, len(ids))
	for _, id := range ids {
		parsed, err := uuid.Parse(id)
		if err != nil || parsed.String() != strings.ToLower(id) {
			log.Warn("skip cleanup for invalid blob identifier", "blob_id", id)
			continue
		}
		blobPath := filepath.Join(dataDir, "blobs", id[:2], id)
		blobRemoved := true
		if err := os.Remove(blobPath); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Warn("remove expired blob failed", "blob_id", id, "err", err)
			blobRemoved = false
		}
		uploadPath := filepath.Join(dataDir, "uploads", id)
		uploadsRemoved := true
		if err := os.RemoveAll(uploadPath); err != nil {
			log.Warn("remove expired upload chunks failed", "blob_id", id, "err", err)
			uploadsRemoved = false
		}
		if blobRemoved && uploadsRemoved {
			_ = os.Remove(filepath.Dir(blobPath))
			removed = append(removed, id)
		}
	}
	return removed
}

func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		k = strings.TrimSpace(k)
		v = strings.TrimSpace(v)
		if os.Getenv(k) == "" {
			_ = os.Setenv(k, v)
		}
	}
}

// runMigrationsOnly opens the configured data store, applies all startup
// migrations, and closes it without starting HTTP, WebSocket, push, or MCP
// listeners. Production deployment runs this while the application is offline.
func runMigrationsOnly(dataDir string) error {
	if strings.TrimSpace(dataDir) == "" {
		return fmt.Errorf("DATA_DIR is required")
	}
	dbPath := filepath.Join(dataDir, "hypercord.db")
	info, err := os.Lstat(dbPath)
	if err != nil {
		return fmt.Errorf("inspect existing database: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() == 0 {
		return fmt.Errorf("existing database must be a non-empty regular file")
	}
	st, err := store.Open(dataDir)
	if err != nil {
		return fmt.Errorf("open store and apply migrations: %w", err)
	}
	if err := st.Close(); err != nil {
		return fmt.Errorf("close migrated store: %w", err)
	}
	return nil
}
