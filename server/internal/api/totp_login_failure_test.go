package api

import (
	"database/sql"
	"net/http"
	"testing"
	"time"

	"hypercord/server/internal/auth"
)

func TestTOTPLoginUserLookupStorageErrorsReturn503WithoutFailurePenalty(t *testing.T) {
	for _, endpoint := range []string{"/api/auth/login-totp", "/api/auth/verify-totp"} {
		t.Run(endpoint, func(t *testing.T) {
			srv, h := newTestServer(t, 10)
			for i := 0; i < 2; i++ {
				srv.auth.RecordFailure("192.0.2.1", "existing-member")
			}
			if srv.auth.CaptchaRequired("192.0.2.1", "existing-member") {
				t.Fatal("test precondition: two failures must remain below CAPTCHA threshold")
			}
			if err := srv.store.DB.Close(); err != nil {
				t.Fatal(err)
			}
			response := doJSON(t, h, http.MethodPost, endpoint, "", map[string]any{
				"username": "existing-member", "device_id": "device-existing-member", "code": "000000",
			})
			if response.Code != http.StatusServiceUnavailable {
				t.Fatalf("database lookup failure returned %d %s; want 503", response.Code, response.Body.String())
			}
			if srv.auth.CaptchaRequired("192.0.2.1", "existing-member") {
				t.Fatal("database failure was incorrectly recorded as an invalid credential")
			}
		})
	}
}

func TestTOTPRecoveryCodeStorageFailureReturns503WithoutConsumingFailureBudget(t *testing.T) {
	srv, h := newTestServer(t, 10)
	username := "recovery-storage-user"
	createTestSession(t, srv, username, "member")
	user, err := srv.store.GetUserByUsername(username)
	if err != nil {
		t.Fatal(err)
	}
	devices, err := srv.store.ListUserDevices(user.UserID)
	if err != nil || len(devices) != 1 {
		t.Fatalf("list test device: devices=%d err=%v", len(devices), err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET totp_secret = ?, totp_verified = 1 WHERE user_id = ?`, "JBSWY3DPEHPK3PXP", user.UserID); err != nil {
		t.Fatal(err)
	}
	code := "ABCD-EFGH"
	recoveryHash := auth.HashString(normalizeRecoveryCode(code))
	if err := srv.store.ReplaceTOTPRecoveryCodes(user.UserID, []string{"recovery-storage-id"}, []string{recoveryHash}, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`CREATE TRIGGER fail_totp_recovery_consume BEFORE UPDATE ON totp_recovery_codes BEGIN SELECT RAISE(ABORT, 'forced recovery storage failure'); END`); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		srv.auth.RecordFailure("192.0.2.1", username)
	}

	response := doJSON(t, h, http.MethodPost, "/api/auth/login-totp", "", map[string]any{
		"username": username, "device_id": devices[0].DeviceID, "code": code,
	})
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("recovery storage failure returned %d %s; want 503", response.Code, response.Body.String())
	}
	if srv.auth.CaptchaRequired("192.0.2.1", username) {
		t.Fatal("recovery storage failure was incorrectly counted as an invalid credential")
	}
	var usedAt sql.NullInt64
	if err := srv.store.DB.QueryRow(`SELECT used_at FROM totp_recovery_codes WHERE code_id = ?`, "recovery-storage-id").Scan(&usedAt); err != nil {
		t.Fatal(err)
	}
	if usedAt.Valid {
		t.Fatalf("recovery code was consumed despite transaction failure: used_at=%d", usedAt.Int64)
	}
}
