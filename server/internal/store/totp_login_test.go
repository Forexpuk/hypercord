package store

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"
	"time"

	"hypercord/server/internal/totp"
)

func TestCompleteTOTPLoginConsumesCollidingResetCodeAndTOTPAtomically(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-collision", "collision-user", false, false)

	now := time.Now().UTC().Truncate(time.Second)
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	code, err := totp.CodeAt(secret, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET totp_secret = ?, totp_verified = 0, totp_last_step = 0, totp_reset_required = 1, temp_totp_code = ?, temp_totp_expires_at = ? WHERE user_id = ?`, secret, code, now.Unix()+900, "u-collision"); err != nil {
		t.Fatal(err)
	}

	result, err := st.completeTOTPLoginWithClock(
		"u-collision", code, "", "collision-token-1",
		Device{DeviceID: "dev-u-collision", UserID: "u-collision", DeviceName: "test"},
		time.Hour, false, true, func() time.Time { return now },
	)
	if err != nil || result.UsedTemp || !result.UsedTOTP || result.TOTPReplay || result.ExpiresAt != now.Unix()+int64(time.Hour/time.Second) {
		t.Fatalf("colliding reset/TOTP login = %+v, err=%v", result, err)
	}
	var lastStep int64
	var tempCode string
	var verified int
	if err := st.DB.QueryRow(`SELECT totp_last_step, temp_totp_code, totp_verified FROM users WHERE user_id = ?`, "u-collision").Scan(&lastStep, &tempCode, &verified); err != nil {
		t.Fatal(err)
	}
	matchedStep, ok := matchTOTPLoginStep(secret, code, now)
	if !ok || lastStep != matchedStep || tempCode != "" || verified != 1 {
		t.Fatalf("atomic credential state lastStep=%d temp=%q verified=%d matched=%d ok=%v", lastStep, tempCode, verified, matchedStep, ok)
	}

	replay, err := st.completeTOTPLoginWithClock(
		"u-collision", code, "", "collision-token-2",
		Device{DeviceID: "dev-u-collision", UserID: "u-collision", DeviceName: "test"},
		time.Hour, true, false, func() time.Time { return now },
	)
	if err != nil || !replay.TOTPReplay || replay.ExpiresAt != 0 {
		t.Fatalf("second use of colliding credential = %+v, err=%v; want replay rejection", replay, err)
	}
	var sessions int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash LIKE 'collision-token-%'`).Scan(&sessions); err != nil || sessions != 1 {
		t.Fatalf("collision created %d sessions, err=%v; want exactly one", sessions, err)
	}
}

func TestCompleteTOTPLoginRejectsLegacyMixedVersionReplay(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-rolling", "rolling-user", false, false)

	issuedAt := time.Unix(1_800_000_000, 0).UTC()
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	code, err := totp.CodeAt(secret, issuedAt)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec("UPDATE users SET totp_secret = ?, totp_verified = 1, totp_last_step = 0, totp_reset_required = 1, temp_totp_code = ?, temp_totp_expires_at = ? WHERE user_id = ?", secret, code, issuedAt.Unix()+900, "u-rolling"); err != nil {
		t.Fatal(err)
	}
	oldStep, ok := matchTOTPLoginStep(secret, code, issuedAt)
	if !ok {
		t.Fatal("test code did not match the issued TOTP window")
	}
	// Simulate an older server consuming only the TOTP step while leaving the
	// colliding temporary reset code in the users row.
	if err := st.ConsumeTOTPStep("u-rolling", oldStep); err != nil {
		t.Fatalf("simulate old server TOTP consumption: %v", err)
	}

	later := issuedAt.Add(10 * time.Minute) // the TOTP step is now outside +/-1, but reset code remains valid.
	result, err := st.completeTOTPLoginWithClock(
		"u-rolling", code, "", "rolling-token-1",
		Device{DeviceID: "dev-u-rolling", UserID: "u-rolling", DeviceName: "test"},
		time.Hour, true, false, func() time.Time { return later },
	)
	if err != nil || result.UsedTemp || !result.TOTPReplay || result.ExpiresAt != 0 {
		t.Fatalf("mixed-version replay result = %+v, err=%v; want consumed reset code and rejected login", result, err)
	}
	var tempCode string
	var sessions int
	if err := st.DB.QueryRow(`SELECT temp_totp_code FROM users WHERE user_id = ?`, "u-rolling").Scan(&tempCode); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash LIKE 'rolling-token-%'`).Scan(&sessions); err != nil {
		t.Fatal(err)
	}
	if tempCode != "" || sessions != 0 {
		t.Fatalf("mixed-version replay left temp=%q and sessions=%d; want consumed temp and no session", tempCode, sessions)
	}
}

func TestCompleteTOTPLoginMatchesWindowOnlyAfterWriteLock(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-window-lock", "window-lock-user", false, false)

	before := time.Unix(1_800_000_001, 0).UTC()
	baseStep := before.Unix() / 30
	after := time.Unix((baseStep+1)*30+1, 0).UTC()
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	newlyEligibleStep := baseStep + 2
	code, err := totp.CodeAt(secret, time.Unix(newlyEligibleStep*30, 0))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET totp_secret = ?, totp_verified = 1, totp_last_step = ? WHERE user_id = ?`, secret, baseStep, "u-window-lock"); err != nil {
		t.Fatal(err)
	}
	if _, ok := matchTOTPLoginStep(secret, code, before); ok {
		t.Fatal("test code is already eligible before the lock wait")
	}
	if step, ok := matchTOTPLoginStep(secret, code, after); !ok || step != newlyEligibleStep {
		t.Fatalf("test code is not eligible after lock wait: step=%d ok=%v", step, ok)
	}

	lockDB, err := sql.Open("sqlite", filepath.Join(st.DataDir, "hypercord.db")+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	defer lockDB.Close()
	lockConn, err := lockDB.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer lockConn.Close()
	if _, err := lockConn.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatal(err)
	}
	locked := true
	defer func() {
		if locked {
			_, _ = lockConn.ExecContext(context.Background(), "ROLLBACK")
		}
	}()

	sampled := make(chan struct{}, 1)
	done := make(chan struct {
		result TOTPLoginResult
		err    error
	}, 1)
	go func() {
		result, callErr := st.completeTOTPLoginWithClock(
			"u-window-lock", code, "", "window-lock-token",
			Device{DeviceID: "dev-window-lock-new", UserID: "u-window-lock", DeviceName: "test"},
			time.Hour, true, false,
			func() time.Time { sampled <- struct{}{}; return after },
		)
		done <- struct {
			result TOTPLoginResult
			err    error
		}{result: result, err: callErr}
	}()
	select {
	case <-sampled:
		t.Fatal("TOTP window clock was sampled before the SQLite writer lock was acquired")
	case <-time.After(100 * time.Millisecond):
	}
	if _, err := lockConn.ExecContext(context.Background(), "COMMIT"); err != nil {
		t.Fatal(err)
	}
	locked = false
	select {
	case <-sampled:
	case <-time.After(2 * time.Second):
		t.Fatal("TOTP window clock was not sampled after releasing the writer lock")
	}
	select {
	case got := <-done:
		if got.err != nil || !got.result.UsedTOTP || got.result.TOTPReplay {
			t.Fatalf("post-lock TOTP result = %+v, err=%v; want newly eligible step accepted", got.result, got.err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("TOTP login did not finish after releasing the writer lock")
	}
}

func TestCompleteTOTPLoginRejectsConsumedFutureStepAfterClockRollback(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-clock-rollback", "clock-rollback-user", false, false)

	later := time.Unix(1_800_000_600, 0).UTC()
	futureStep := later.Unix()/30 + 2
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	code, err := totp.CodeAt(secret, time.Unix(futureStep*30, 0))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec("UPDATE users SET totp_secret = ?, totp_verified = 1, totp_last_step = ?, totp_reset_required = 1, temp_totp_code = ?, temp_totp_expires_at = ? WHERE user_id = ?", secret, futureStep, code, later.Unix()+900, "u-clock-rollback"); err != nil {
		t.Fatal(err)
	}
	// The database records a future step consumed before the host clock moved
	// backwards. The matching reset code must not turn that replay into a login.
	result, err := st.completeTOTPLoginWithClock(
		"u-clock-rollback", code, "", "clock-rollback-token",
		Device{DeviceID: "dev-clock-rollback-new", UserID: "u-clock-rollback", DeviceName: "test"},
		time.Hour, true, false, func() time.Time { return later.Add(-2 * time.Minute) },
	)
	if err != nil || result.UsedTemp || !result.TOTPReplay || result.ExpiresAt != 0 {
		t.Fatalf("clock rollback result = %+v, err=%v; want consumed temp code and replay rejection", result, err)
	}
	var sessions int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash = ?`, "clock-rollback-token").Scan(&sessions); err != nil || sessions != 0 {
		t.Fatalf("clock rollback created %d sessions, err=%v; want 0", sessions, err)
	}
}

func TestCompleteTOTPLoginRollsBackCredentialsWhenSessionCreationFails(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-session-failure", "session-failure-user", false, false)
	now := time.Now().UTC().Truncate(time.Second)
	if err := st.SetTempTotpCodeWithExpiry("u-session-failure", "112233", now.Unix()+600); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`CREATE TRIGGER fail_totp_session BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'forced session failure'); END`); err != nil {
		t.Fatal(err)
	}
	_, err = st.completeTOTPLoginWithClock(
		"u-session-failure", "112233", "", "session-failure-token",
		Device{DeviceID: "dev-session-failure-new", UserID: "u-session-failure", DeviceName: "new device"},
		time.Hour, false, true, func() time.Time { return now },
	)
	if err == nil {
		t.Fatal("session insert failure was hidden")
	}
	var tempCode, deviceName string
	var newDeviceCount, sessionCount int
	if err := st.DB.QueryRow(`SELECT temp_totp_code FROM users WHERE user_id = ?`, "u-session-failure").Scan(&tempCode); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM devices WHERE device_id = ?`, "dev-session-failure-new").Scan(&newDeviceCount); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT device_name FROM devices WHERE device_id = ?`, "dev-u-session-failure").Scan(&deviceName); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash = ?`, "session-failure-token").Scan(&sessionCount); err != nil {
		t.Fatal(err)
	}
	if tempCode != "112233" || newDeviceCount != 0 || deviceName != "" || sessionCount != 0 {
		t.Fatalf("failed session creation partially committed: temp=%q newDevices=%d oldDeviceName=%q sessions=%d", tempCode, newDeviceCount, deviceName, sessionCount)
	}
}

func TestCompleteTOTPLoginRollsBackRecoveryCodeWhenSessionCreationFails(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-recovery-failure", "recovery-failure-user", false, false)
	now := time.Now().UTC().Truncate(time.Second)
	recoveryHash := "recovery-code-hash"
	if err := st.ReplaceTOTPRecoveryCodes("u-recovery-failure", []string{"recovery-id"}, []string{recoveryHash}, now.Unix()); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET totp_verified = 1 WHERE user_id = ?`, "u-recovery-failure"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`CREATE TRIGGER fail_recovery_totp_session BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'forced session failure'); END`); err != nil {
		t.Fatal(err)
	}
	_, err = st.completeTOTPLoginWithClock(
		"u-recovery-failure", "not-a-totp-code", recoveryHash, "recovery-failure-token",
		Device{DeviceID: "dev-recovery-failure-new", UserID: "u-recovery-failure", DeviceName: "new device"},
		time.Hour, true, false, func() time.Time { return now },
	)
	if err == nil {
		t.Fatal("session insert failure was hidden")
	}
	var usedAt sql.NullInt64
	var newDeviceCount, sessionCount int
	if err := st.DB.QueryRow(`SELECT used_at FROM totp_recovery_codes WHERE code_id = ?`, "recovery-id").Scan(&usedAt); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM devices WHERE device_id = ?`, "dev-recovery-failure-new").Scan(&newDeviceCount); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash = ?`, "recovery-failure-token").Scan(&sessionCount); err != nil {
		t.Fatal(err)
	}
	if usedAt.Valid || newDeviceCount != 0 || sessionCount != 0 {
		t.Fatalf("failed recovery login partially committed: usedAt=%v newDevices=%d sessions=%d", usedAt, newDeviceCount, sessionCount)
	}
}

func TestCompleteTOTPLoginDeviceConflictPreservesResetCode(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-device-conflict", "device-conflict-user", false, false)
	seedTempTotpUser(t, st, "u-other-device-owner", "other-device-owner", false, false)
	now := time.Now().UTC().Truncate(time.Second)
	if err := st.SetTempTotpCodeWithExpiry("u-device-conflict", "445566", now.Unix()+600); err != nil {
		t.Fatal(err)
	}
	_, err = st.completeTOTPLoginWithClock(
		"u-device-conflict", "445566", "", "device-conflict-token",
		Device{DeviceID: "dev-u-other-device-owner", UserID: "u-device-conflict", DeviceName: "foreign device"},
		time.Hour, false, true, func() time.Time { return now },
	)
	if err != ErrConflict {
		t.Fatalf("foreign device upsert error = %v; want ErrConflict", err)
	}
	var tempCode string
	var sessions int
	if err := st.DB.QueryRow(`SELECT temp_totp_code FROM users WHERE user_id = ?`, "u-device-conflict").Scan(&tempCode); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash = ?`, "device-conflict-token").Scan(&sessions); err != nil {
		t.Fatal(err)
	}
	if tempCode != "445566" || sessions != 0 {
		t.Fatalf("device conflict consumed reset code or created session: temp=%q sessions=%d", tempCode, sessions)
	}
}

func TestCompleteTOTPLoginAcceptsEightDigitResetCodeWithTOTPValuePrefix(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-eight-digit-reset", "eight-digit-reset-user", false, false)

	issuedAt := time.Now().UTC().Truncate(30 * time.Second)
	issueStep := issuedAt.Unix() / 30
	skippedStep := issueStep + 2
	lastStep := issueStep + 3
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	code, err := totp.CodeAt(secret, time.Unix(skippedStep*30, 0))
	if err != nil {
		t.Fatal(err)
	}
	resetCode := code + "42"
	if len(resetCode) != 8 {
		t.Fatalf("reset code length=%d, want 8", len(resetCode))
	}
	if _, err := st.DB.Exec("UPDATE users SET totp_secret = ?, totp_verified = 1, totp_last_step = ?, totp_reset_required = 1, temp_totp_code = ?, temp_totp_expires_at = ? WHERE user_id = ?", secret, lastStep, resetCode, issuedAt.Unix()+int64(DefaultTempTotpCodeTTL/time.Second), "u-eight-digit-reset"); err != nil {
		t.Fatal(err)
	}

	later := issuedAt.Add(10 * time.Minute)
	result, err := st.completeTOTPLoginWithClock(
		"u-eight-digit-reset", resetCode, "", "eight-digit-reset-token",
		Device{DeviceID: "dev-u-eight-digit-reset", UserID: "u-eight-digit-reset", DeviceName: "test"},
		time.Hour, true, false, func() time.Time { return later },
	)
	if err != nil || !result.UsedTemp || result.UsedTOTP || result.TOTPReplay || result.ExpiresAt == 0 {
		t.Fatalf("eight-digit reset code with TOTP prefix = %+v, err=%v", result, err)
	}
	var storedCode string
	var storedStep int64
	if err := st.DB.QueryRow("SELECT temp_totp_code, totp_last_step FROM users WHERE user_id = ?", "u-eight-digit-reset").Scan(&storedCode, &storedStep); err != nil {
		t.Fatal(err)
	}
	if storedCode != "" || storedStep != lastStep {
		t.Fatalf("reset code changed TOTP state unexpectedly: code=%q lastStep=%d", storedCode, storedStep)
	}
}

func TestCompleteTOTPLoginRejectsLegacySixDigitResetCodeWhenTOTPConfigured(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-legacy-reset", "legacy-reset-user", false, false)

	now := time.Now().UTC().Truncate(time.Second)
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	for {
		collision := false
		for step := now.Unix()/30 - 1; step <= now.Unix()/30+1; step++ {
			expected, codeErr := totp.CodeAt(secret, time.Unix(step*30, 0))
			if codeErr != nil {
				t.Fatal(codeErr)
			}
			if expected == "123456" {
				collision = true
				break
			}
		}
		if !collision {
			break
		}
		secret, err = totp.GenerateSecret()
		if err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.DB.Exec("UPDATE users SET totp_secret = ?, totp_verified = 1, totp_reset_required = 1, temp_totp_code = ?, temp_totp_expires_at = ? WHERE user_id = ?", secret, "123456", now.Unix()+600, "u-legacy-reset"); err != nil {
		t.Fatal(err)
	}
	result, err := st.completeTOTPLoginWithClock(
		"u-legacy-reset", "123456", "", "legacy-reset-token",
		Device{DeviceID: "dev-u-legacy-reset", UserID: "u-legacy-reset", DeviceName: "test"},
		time.Hour, false, false, func() time.Time { return now },
	)
	if err != nil || result.UsedTemp || !result.TOTPReplay || result.ExpiresAt != 0 {
		t.Fatalf("legacy six-digit reset code = %+v, err=%v; want fail-closed invalidation", result, err)
	}
	var storedCode string
	if err := st.DB.QueryRow("SELECT temp_totp_code FROM users WHERE user_id = ?", "u-legacy-reset").Scan(&storedCode); err != nil || storedCode != "" {
		t.Fatalf("legacy reset code remained stored: code=%q err=%v", storedCode, err)
	}
	var sessions int
	if err := st.DB.QueryRow("SELECT COUNT(*) FROM sessions WHERE token_hash = ?", "legacy-reset-token").Scan(&sessions); err != nil || sessions != 0 {
		t.Fatalf("legacy reset code created %d sessions, err=%v; want 0", sessions, err)
	}
}
