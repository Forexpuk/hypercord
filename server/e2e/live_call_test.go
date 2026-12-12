package e2e

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// TestLiveWebCall uses two independently authenticated browsers, real server
// signaling, synthetic capture devices and the built RC9 application.
func TestLiveWebCall(t *testing.T) {
	if os.Getenv("HC_RUN_LIVE_CALL_E2E") != "1" {
		t.Skip("set HC_RUN_LIVE_CALL_E2E=1 to run the real Firefox call regression")
	}
	runLiveMediaBrowser(t, "--rc9-call", false)
}

// TestLiveWebSFU checks the actual voice room through the in-process Go SFU.
func TestLiveWebSFU(t *testing.T) {
	if os.Getenv("HC_RUN_LIVE_CALL_E2E") != "1" {
		t.Skip("set HC_RUN_LIVE_CALL_E2E=1 to run the real Firefox SFU regression")
	}
	t.Run("stable-leader", func(t *testing.T) {
		runLiveMediaBrowser(t, "--rc9-sfu", true)
	})
	t.Run("new-leader", func(t *testing.T) {
		runLiveMediaBrowser(t, "--rc9-sfu-new-leader", true)
	})
	t.Run("clock-skew", func(t *testing.T) {
		runLiveMediaBrowser(t, "--rc9-sfu-clock-skew", true)
	})
}

func runLiveMediaBrowser(t *testing.T, mode string, localSFU bool) {
	t.Helper()
	ts, webDir := startE2EServerWithOptions(t, false, localSFU)
	if _, err := os.Stat(filepath.Join(webDir, "index.html")); err != nil {
		t.Fatalf("build the current web client first: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 7*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", filepath.Join("..", "..", "web", "e2e", "live-app", "run-firefox.mjs"), mode)
	cmd.Env = append(os.Environ(), "HC_TEST_URL="+ts.URL, "HC_TEST_SETUP_TOKEN=e2e-setup-token")
	output, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("real browser call regression failed: %v\n%s", err, output)
	}
	t.Logf("%s", output)
}
