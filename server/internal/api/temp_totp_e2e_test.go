package api

import (
	"encoding/json"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"hypercord/server/internal/auth"
	"hypercord/server/internal/totp"
)

func TestTempTotpResetHTTPExpiryAndConcurrency(t *testing.T) {
	srv, h := newTestServer(t, 4)
	adminToken := createTestSession(t, srv, "totp-admin", "admin")
	memberToken := createTestSession(t, srv, "totp-member", "member")
	memberID, _, err := srv.store.ValidateSession(auth.HashString(memberToken), time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	// This test exercises temporary-code authentication, not live TOTP. Keep
	// every currently accepted TOTP step behind the replay barrier so a random
	// temporary code can never collide with a valid real TOTP.
	if _, err := srv.store.DB.Exec(`UPDATE users SET totp_secret = ?, totp_verified = 1, totp_last_step = ? WHERE user_id = ?`, secret, int64(1<<60), memberID); err != nil {
		t.Fatal(err)
	}

	// Unknown user must return 404.
	missingRes := doJSON(t, h, http.MethodPost, "/api/admin/users/does-not-exist/reset-totp", adminToken, nil)
	if missingRes.Code != http.StatusNotFound {
		t.Fatalf("reset-totp missing user status=%d, want 404 (%s)", missingRes.Code, missingRes.Body.String())
	}

	// Issue temp code via HTTP and verify backdated expiry is rejected on /api/auth/login-totp.
	issue1 := doJSON(t, h, http.MethodPost, "/api/admin/users/"+memberID+"/reset-totp", adminToken, nil)
	if issue1.Code != http.StatusOK {
		t.Fatalf("reset-totp status=%d %s", issue1.Code, issue1.Body.String())
	}
	var body1 struct {
		TempCode string `json:"temp_code"`
	}
	if err := json.Unmarshal(issue1.Body.Bytes(), &body1); err != nil || body1.TempCode == "" {
		t.Fatalf("invalid reset-totp response: %s", issue1.Body.String())
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET temp_totp_expires_at = ? WHERE user_id = ?`, time.Now().Unix()-10, memberID); err != nil {
		t.Fatal(err)
	}
	expiredLogin := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
		"username":  "totp-member",
		"device_id": uuid.NewString(),
		"code":      body1.TempCode,
	})
	if expiredLogin.Code != http.StatusUnauthorized {
		t.Fatalf("expired temp code status=%d, want 401 (%s)", expiredLogin.Code, expiredLogin.Body.String())
	}

	// Issue fresh temp code and race two /api/auth/login-totp requests simultaneously:
	// at most one may succeed (200) and the loser must receive 401.
	issue2 := doJSON(t, h, http.MethodPost, "/api/admin/users/"+memberID+"/reset-totp", adminToken, nil)
	if issue2.Code != http.StatusOK {
		t.Fatalf("second reset-totp status=%d %s", issue2.Code, issue2.Body.String())
	}
	var body2 struct {
		TempCode string `json:"temp_code"`
	}
	if err := json.Unmarshal(issue2.Body.Bytes(), &body2); err != nil || body2.TempCode == "" {
		t.Fatalf("invalid second reset-totp response: %s", issue2.Body.String())
	}

	start := make(chan struct{})
	codes := make([]int, 2)
	var wg sync.WaitGroup
	wg.Add(2)
	for i := 0; i < 2; i++ {
		idx := i
		go func() {
			defer wg.Done()
			<-start
			rr := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
				"username":  "totp-member",
				"device_id": uuid.NewString(),
				"code":      body2.TempCode,
			})
			codes[idx] = rr.Code
		}()
	}
	close(start)
	wg.Wait()

	okCount, unauthCount := 0, 0
	for _, code := range codes {
		switch code {
		case http.StatusOK:
			okCount++
		case http.StatusUnauthorized:
			unauthCount++
		}
	}
	if okCount != 1 || unauthCount != 1 {
		t.Fatalf("concurrent temp TOTP login statuses=%v, want one 200 and one 401", codes)
	}
}

func TestTempTotpResetCodeAndTOTPCodeCollisionIsSingleUse(t *testing.T) {
	srv, h := newTestServer(t, 4)
	memberToken := createTestSession(t, srv, "totp-collision-member", "member")
	memberID, _, err := srv.store.ValidateSession(auth.HashString(memberToken), time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Truncate(30 * time.Second).Add(15 * time.Second)
	code, err := totp.CodeAt(secret, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(
		`UPDATE users
		 SET totp_secret = ?, totp_verified = 1, totp_last_step = 0,
		     totp_reset_required = 1, temp_totp_code = ?, temp_totp_expires_at = ?
		 WHERE user_id = ?`,
		secret, code, now.Unix()+120, memberID,
	); err != nil {
		t.Fatal(err)
	}

	first := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
		"username":  "totp-collision-member",
		"device_id": uuid.NewString(),
		"code":      code,
	})
	if first.Code != http.StatusOK {
		t.Fatalf("first TOTP/reset-code collision login status=%d, want 200 (%s)", first.Code, first.Body.String())
	}

	second := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
		"username":  "totp-collision-member",
		"device_id": uuid.NewString(),
		"code":      code,
	})
	if second.Code != http.StatusUnauthorized {
		t.Fatalf("second TOTP/reset-code collision login status=%d, want 401 (%s)", second.Code, second.Body.String())
	}
}
