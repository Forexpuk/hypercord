package e2e

import (
	"context"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// TestLiveWebBrowser exercises the actual built web client against the real
// HTTP/WS server and a fresh SQLite database. CI opts in explicitly.
func TestLiveWebBrowser(t *testing.T) {
	if os.Getenv("HC_RUN_BROWSER_E2E") != "1" {
		t.Skip("set HC_RUN_BROWSER_E2E=1 to run the real Firefox browser gate")
	}
	// Gate the actual logout request before it reaches the real API handler.
	// Only the disposable loopback test server exposes these control paths.
	var arrived atomic.Bool
	released := make(chan struct{})
	var once sync.Once
	release := func() { once.Do(func() { close(released) }) }
	ts, webDir := startE2EServer(t, func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.URL.Path == "/__test/logout/pending" && r.Method == http.MethodGet:
				if arrived.Load() {
					w.WriteHeader(http.StatusNoContent)
				} else {
					w.WriteHeader(http.StatusConflict)
				}
			case r.URL.Path == "/__test/logout/release" && r.Method == http.MethodPost:
				release()
				w.WriteHeader(http.StatusNoContent)
			case r.URL.Path == "/api/auth/logout" && r.Method == http.MethodPost:
				arrived.Store(true)
				select {
				case <-released:
					next.ServeHTTP(w, r)
				case <-r.Context().Done():
				case <-time.After(30 * time.Second):
					http.Error(w, "test logout gate expired", http.StatusGatewayTimeout)
				}
			default:
				next.ServeHTTP(w, r)
			}
		})
	})
	t.Cleanup(release)
	if _, err := os.Stat(filepath.Join(webDir, "index.html")); err != nil {
		t.Fatalf("build the current web client first: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", filepath.Join("..", "..", "web", "e2e", "live-app", "run-firefox.mjs"))
	cmd.Env = append(os.Environ(), "HC_TEST_URL="+ts.URL, "HC_TEST_SETUP_TOKEN=e2e-setup-token")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("real browser regression failed: %v\n%s", err, output)
	}
	t.Logf("%s", output)
}
