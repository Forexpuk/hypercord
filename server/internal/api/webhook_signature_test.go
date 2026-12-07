package api

import (
	"bufio"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestWebhookSignatureContract(t *testing.T) {
	now := time.Unix(1700000000, 0)
	body := map[string]any{"action": "notify", "payload": map[string]string{"text": "Привет"}}
	const secret = "synthetic-webhook-fixture"
	req, err := newModuleWebhookRequest(context.Background(), "https://example.com/hook", body, secret, now)
	if err != nil {
		t.Fatal(err)
	}
	defer req.Body.Close()
	raw, err := io.ReadAll(req.Body)
	if err != nil {
		t.Fatal(err)
	}
	expected := func(data []byte) string {
		mac := hmac.New(sha256.New, []byte(secret))
		mac.Write(data)
		return "sha256=" + hex.EncodeToString(mac.Sum(nil))
	}
	if got := req.Header.Get("X-HyperCord-Signature-256"); got != expected(raw) {
		t.Fatal("legacy signature changed")
	}
	if got := req.Header.Get("X-HyperCord-Timestamp"); got != "1700000000" {
		t.Fatalf("timestamp = %q", got)
	}
	if got := req.Header.Get("X-HyperCord-Signature"); got != expected(append([]byte("1700000000."), raw...)) {
		t.Fatal("documented signature mismatch")
	}
	unsigned, err := newModuleWebhookRequest(context.Background(), "https://example.com/hook", body, "", now)
	if err != nil {
		t.Fatal(err)
	}
	defer unsigned.Body.Close()
	for _, header := range []string{"X-HyperCord-Timestamp", "X-HyperCord-Signature", "X-HyperCord-Signature-256"} {
		if unsigned.Header.Get(header) != "" {
			t.Fatal("unsigned compatibility changed")
		}
	}
}

// Exercise the shipped Node template over real loopback HTTP using requests
// constructed by the production builder. No production egress is redirected.
func TestWebhookSignatureTemplateE2E(t *testing.T) {
	if os.Getenv("HC_RUN_WEBHOOK_TEMPLATE_E2E") != "1" {
		t.Skip("set HC_RUN_WEBHOOK_TEMPLATE_E2E=1 to run the real plugin template gate")
	}
	const secret = "synthetic-webhook-fixture"
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", filepath.Join("..", "..", "..", "plugins", "templates", "server-template", "server.mjs"))
	for _, value := range os.Environ() {
		if !strings.HasPrefix(value, "PORT=") && !strings.HasPrefix(value, "WEBHOOK_SECRET=") {
			cmd.Env = append(cmd.Env, value)
		}
	}
	cmd.Env = append(cmd.Env, "PORT=0", "WEBHOOK_SECRET="+secret)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { cancel(); _ = cmd.Wait() }()
	scanner := bufio.NewScanner(stdout)
	ready := make(chan string, 1)
	go func() {
		for scanner.Scan() {
			line := scanner.Text()
			const prefix = "HyperCord plugin webhook listening on "
			if strings.HasPrefix(line, prefix) {
				select {
				case ready <- strings.TrimPrefix(line, prefix):
				default:
				}
			}
		}
		close(ready)
	}()
	var target string
	select {
	case target = <-ready:
	case <-ctx.Done():
		t.Fatal("plugin template startup timed out")
	}
	if !strings.HasPrefix(target, "http://127.0.0.1:") {
		t.Fatal("plugin template did not start on loopback")
	}
	port, err := strconv.Atoi(strings.TrimPrefix(target, "http://127.0.0.1:"))
	if err != nil || port <= 0 || port > 65535 {
		t.Fatal("invalid fixture port")
	}
	client := &http.Client{Timeout: 3 * time.Second}
	for _, tc := range []struct {
		name   string
		offset time.Duration
		mutate func(*http.Request)
		want   int
	}{
		{"valid", 0, nil, 200},
		{"tampered body", 0, func(r *http.Request) {
			_ = r.Body.Close()
			data := []byte(`{"action":"changed"}`)
			r.Body = io.NopCloser(bytes.NewReader(data))
			r.ContentLength = int64(len(data))
		}, 401},
		{"tampered timestamp", 0, func(r *http.Request) {
			ts, _ := strconv.ParseInt(r.Header.Get("X-HyperCord-Timestamp"), 10, 64)
			r.Header.Set("X-HyperCord-Timestamp", strconv.FormatInt(ts-1, 10))
		}, 401},
		{"missing signature", 0, func(r *http.Request) { r.Header.Del("X-HyperCord-Signature") }, 401},
		{"legacy only", 0, func(r *http.Request) { r.Header.Del("X-HyperCord-Signature"); r.Header.Del("X-HyperCord-Timestamp") }, 401},
		{"stale", -10 * time.Minute, nil, 401},
		{"future", 10 * time.Minute, nil, 401},
		{"valid after failures", 0, nil, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := newModuleWebhookRequest(ctx, target, map[string]any{"action": "notify", "payload": map[string]string{"text": "Привет 🌐"}}, secret, time.Now().Add(tc.offset))
			if err != nil {
				t.Fatal(err)
			}
			if tc.mutate != nil {
				tc.mutate(req)
			}
			res, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			if res.StatusCode != tc.want {
				t.Fatalf("template returned %d, want %d", res.StatusCode, tc.want)
			}
			if tc.want == 200 {
				var out map[string]any
				if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
					t.Fatal(err)
				}
				if out["ok"] != true || out["handled_action"] != "notify" {
					t.Fatal("unexpected template result")
				}
			}
		})
	}
}
