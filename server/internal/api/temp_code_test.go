package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"hypercord/server/internal/totp"
)

// Exercise real HTTP handlers and SQLite, including a failed durable consume.
func TestTemporaryCodeLoginE2E(t *testing.T) {
	for _, endpoint := range []string{"/api/auth/login-totp", "/api/auth/verify-totp"} {
		t.Run(endpoint, func(t *testing.T) {
			srv, h := newTestServer(t, 10)
			const username = "temporary-login"
			createTestSession(t, srv, username, "member")
			user, err := srv.store.GetUserByUsername(username)
			if err != nil {
				t.Fatal(err)
			}
			secret, err := totp.GenerateSecret()
			if err != nil {
				t.Fatal(err)
			}
			if err := srv.store.UpdateUserTotpSecret(user.UserID, secret); err != nil {
				t.Fatal(err)
			}
			// Choose a fixture code distinct from ordinary TOTP in the test window.
			excluded := make(map[string]bool)
			now := time.Now()
			for step := -2; step <= 10; step++ {
				code, err := totp.CodeAt(secret, now.Add(time.Duration(step)*30*time.Second))
				if err != nil {
					t.Fatal(err)
				}
				excluded[code] = true
			}
			n := 0
			for excluded[fmt.Sprintf("%06d", n)] {
				n++
			}
			code := fmt.Sprintf("%06d", n)
			if err := srv.store.SetTempTotpCode(user.UserID, code); err != nil {
				t.Fatal(err)
			}
			ts := httptest.NewServer(h)
			defer ts.Close()
			client := &http.Client{Timeout: 5 * time.Second}
			login := func(device string, want int) map[string]any {
				t.Helper()
				payload, err := json.Marshal(map[string]string{"username": username, "device_id": device, "code": code})
				if err != nil {
					t.Fatal(err)
				}
				res, err := client.Post(ts.URL+endpoint, "application/json", bytes.NewReader(payload))
				if err != nil {
					t.Fatal(err)
				}
				defer res.Body.Close()
				if res.StatusCode != want {
					t.Fatalf("login status %d, want %d", res.StatusCode, want)
				}
				var out map[string]any
				if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
					t.Fatal(err)
				}
				return out
			}
			if _, err := srv.store.DB.Exec(`CREATE TRIGGER reject_test_code_clear BEFORE UPDATE OF temp_totp_code ON users WHEN NEW.temp_totp_code = '' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END`); err != nil {
				t.Fatal(err)
			}
			if out := login("failed-consume-device", http.StatusUnauthorized); out["session_token"] != nil {
				t.Fatal("failed consumption returned a session")
			}
			if _, err := srv.store.DB.Exec("DROP TRIGGER reject_test_code_clear"); err != nil {
				t.Fatal(err)
			}
			out := login("accepted-consume-device", http.StatusOK)
			if token, ok := out["session_token"].(string); !ok || token == "" {
				t.Fatal("missing session after successful consumption")
			}
			if out["totp_reset_required"] != true {
				t.Fatal("missing pending reset flag")
			}
			if out := login("replay-consume-device", http.StatusUnauthorized); out["session_token"] != nil {
				t.Fatal("replayed code returned a session")
			}
		})
	}
}
