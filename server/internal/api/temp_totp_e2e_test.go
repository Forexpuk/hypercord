package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
	if err := json.Unmarshal(issue1.Body.Bytes(), &body1); err != nil || len(body1.TempCode) != 8 {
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
	if err := json.Unmarshal(issue2.Body.Bytes(), &body2); err != nil || len(body2.TempCode) != 8 {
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

func TestTempTotpResetCodeWithTOTPValuePrefixIsSingleUse(t *testing.T) {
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
	totpCode, err := totp.CodeAt(secret, now)
	if err != nil {
		t.Fatal(err)
	}
	resetCode := totpCode + "42"
	if len(resetCode) != 8 {
		t.Fatalf("reset code length=%d, want 8", len(resetCode))
	}
	if _, err := srv.store.DB.Exec(
		`UPDATE users
		 SET totp_secret = ?, totp_verified = 1, totp_last_step = 0,
		     totp_reset_required = 1, temp_totp_code = ?, temp_totp_expires_at = ?
		 WHERE user_id = ?`,
		secret, resetCode, now.Unix()+120, memberID,
	); err != nil {
		t.Fatal(err)
	}

	first := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
		"username":  "totp-collision-member",
		"device_id": uuid.NewString(),
		"code":      resetCode,
	})
	if first.Code != http.StatusOK {
		t.Fatalf("first TOTP/reset-code collision login status=%d, want 200 (%s)", first.Code, first.Body.String())
	}

	second := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
		"username":  "totp-collision-member",
		"device_id": uuid.NewString(),
		"code":      resetCode,
	})
	if second.Code != http.StatusUnauthorized {
		t.Fatalf("second eight-digit reset-code login status=%d, want 401 (%s)", second.Code, second.Body.String())
	}
	// The reset credential must not consume the authenticator's six-digit TOTP
	// step. The authenticator code remains an independent, single-use factor.
	totpLogin := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
		"username":  "totp-collision-member",
		"device_id": uuid.NewString(),
		"code":      totpCode,
	})
	if totpLogin.Code != http.StatusOK {
		t.Fatalf("independent six-digit TOTP login status=%d, want 200 (%s)", totpLogin.Code, totpLogin.Body.String())
	}
	totpReplay := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
		"username":  "totp-collision-member",
		"device_id": uuid.NewString(),
		"code":      totpCode,
	})
	if totpReplay.Code != http.StatusUnauthorized {
		t.Fatalf("replayed six-digit TOTP login status=%d, want 401 (%s)", totpReplay.Code, totpReplay.Body.String())
	}
}

func TestVerifyTOTPTemporaryCodeMarksAccountVerifiedAndCreatesSession(t *testing.T) {
	srv, h := newTestServer(t, 4)
	memberToken := createTestSession(t, srv, "totp-verify-member", "member")
	memberID, _, err := srv.store.ValidateSession(auth.HashString(memberToken), time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.store.SetTempTotpCode(memberID, "76543210"); err != nil {
		t.Fatal(err)
	}
	deviceID := uuid.NewString()
	response := doJSON(t, h, http.MethodPost, "/api/auth/verify-totp", "", map[string]any{
		"username": "totp-verify-member", "device_id": deviceID, "code": "76543210",
	})
	if response.Code != http.StatusOK {
		t.Fatalf("verify TOTP temporary code status=%d body=%s", response.Code, response.Body.String())
	}
	var body struct {
		SessionToken      string `json:"session_token"`
		TotpResetRequired bool   `json:"totp_reset_required"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.SessionToken == "" || !body.TotpResetRequired {
		t.Fatalf("unexpected TOTP verify response: %+v", body)
	}
	user, err := srv.store.GetUserByID(memberID)
	if err != nil || !user.TotpVerified {
		t.Fatalf("verify did not atomically mark account verified: verified=%v err=%v", user.TotpVerified, err)
	}
	userID, sessionDeviceID, err := srv.store.ValidateSession(auth.HashString(body.SessionToken), time.Now().Unix())
	if err != nil || userID != user.UserID || sessionDeviceID != deviceID {
		t.Fatalf("verify session not committed with credentials: user=%q device=%q err=%v", userID, sessionDeviceID, err)
	}
	var tempCode string
	if err := srv.store.DB.QueryRow(`SELECT temp_totp_code FROM users WHERE user_id = ?`, user.UserID).Scan(&tempCode); err != nil || tempCode != "" {
		t.Fatalf("temporary code not consumed: code=%q err=%v", tempCode, err)
	}
}

func TestLoginTOTPRecoveryCodeCreatesOneSessionAndConsumesOnce(t *testing.T) {
	srv, h := newTestServer(t, 4)
	createTestSession(t, srv, "totp-recovery-login", "member")
	user, err := srv.store.GetUserByUsername("totp-recovery-login")
	if err != nil {
		t.Fatal(err)
	}
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET totp_secret = ?, totp_verified = 1 WHERE user_id = ?`, secret, user.UserID); err != nil {
		t.Fatal(err)
	}
	devices, err := srv.store.ListUserDevices(user.UserID)
	if err != nil || len(devices) != 1 {
		t.Fatalf("list recovery-login devices: count=%d err=%v", len(devices), err)
	}
	code := "ABCD-EFGH"
	codeHash := auth.HashString(normalizeRecoveryCode(code))
	if err := srv.store.ReplaceTOTPRecoveryCodes(user.UserID, []string{"recovery-login-id"}, []string{codeHash}, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	login := func() *httptest.ResponseRecorder {
		return doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
			"username": "totp-recovery-login", "device_id": devices[0].DeviceID, "code": code,
		})
	}
	first := login()
	if first.Code != http.StatusOK {
		t.Fatalf("first recovery login status=%d body=%s", first.Code, first.Body.String())
	}
	var body struct {
		SessionToken string `json:"session_token"`
	}
	if err := json.Unmarshal(first.Body.Bytes(), &body); err != nil || body.SessionToken == "" {
		t.Fatalf("invalid recovery login response: %+v err=%v", body, err)
	}
	if _, _, err := srv.store.ValidateSession(auth.HashString(body.SessionToken), time.Now().Unix()); err != nil {
		t.Fatalf("recovery login session not committed: %v", err)
	}
	second := login()
	if second.Code != http.StatusUnauthorized {
		t.Fatalf("replayed recovery code status=%d body=%s; want 401", second.Code, second.Body.String())
	}
	var usedAt int64
	if err := srv.store.DB.QueryRow(`SELECT used_at FROM totp_recovery_codes WHERE code_id = ?`, "recovery-login-id").Scan(&usedAt); err != nil || usedAt == 0 {
		t.Fatalf("recovery code was not marked consumed: used_at=%d err=%v", usedAt, err)
	}
}
