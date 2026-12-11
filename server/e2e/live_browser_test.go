package e2e

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// TestLiveWebBrowser exercises the actual built web client against the real
// HTTP/WS server and a fresh SQLite database. CI opts in explicitly.
func TestLiveWebBrowser(t *testing.T) {
	if os.Getenv("HC_RUN_BROWSER_E2E") != "1" {
		t.Skip("set HC_RUN_BROWSER_E2E=1 to run the real Firefox browser gate")
	}
	for _, migrated := range []bool{false, true} {
		name := "fresh"
		if migrated {
			name = "offline-migrated-monitor"
		}
		t.Run(name, func(t *testing.T) {
			ts, webDir := startE2EServerWithMonitor(t, migrated)
			if _, err := os.Stat(filepath.Join(webDir, "index.html")); err != nil {
				t.Fatalf("build the current web client first: %v", err)
			}
			// The browser has a six-minute run deadline; reserve one minute
			// for bounded driver cleanup and subprocess exit.
			ctx, cancel := context.WithTimeout(context.Background(), 7*time.Minute)
			defer cancel()
			cmd := exec.CommandContext(ctx, "node", filepath.Join("..", "..", "web", "e2e", "live-app", "run-firefox.mjs"))
			monitorID := "builtin.tamagotchi"
			if migrated {
				monitorID = "builtin.server-monitor"
			}
			cmd.Env = append(os.Environ(), "HC_TEST_URL="+ts.URL, "HC_TEST_SETUP_TOKEN=e2e-setup-token", "HC_TEST_MONITOR_ID="+monitorID)
			output, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("real browser regression failed: %v\n%s", err, output)
			}
			t.Logf("%s", output)
		})
	}
}
