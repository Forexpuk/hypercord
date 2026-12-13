package store

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"hypercord/server/internal/totp"
)

func seedTempTotpUser(t *testing.T, st *Store, userID, username string, disabled, isBot bool) {
	t.Helper()
	err := st.CreateUserByAdmin(10, User{
		UserID:         userID,
		Username:       username,
		Role:           "member",
		Permissions:    DefaultUserPermissions("member"),
		KdfSalt:        "salt-" + username,
		AuthPubkey:     make([]byte, 32),
		IdentityPubkey: make([]byte, 32),
		BundleVersion:  2,
		EncKeyBundle:   "{}",
		Disabled:       disabled,
		IsBot:          isBot,
	}, Device{
		DeviceID: "dev-" + userID,
		UserID:   userID,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if disabled {
		if _, err := st.DB.Exec(`UPDATE users SET disabled = 1 WHERE user_id = ?`, userID); err != nil {
			t.Fatal(err)
		}
	}
	if isBot {
		if _, err := st.DB.Exec(`UPDATE users SET is_bot = 1 WHERE user_id = ?`, userID); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSetTempTotpCodeRejectsTOTPValuesWithinResetLifetime(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-collision-window", "collision-window-user", false, false)

	issuedAt := time.Now().UTC()
	issueStep := issuedAt.Unix() / 30
	expiresAt := time.Now().Unix() + int64(DefaultTempTotpCodeTTL/time.Second)
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec("UPDATE users SET totp_secret = ?, totp_verified = 1 WHERE user_id = ?", secret, "u-collision-window"); err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name     string
		step     int64
		lastStep int64
	}{
		{name: "current step consumed before issue", step: issueStep, lastStep: issueStep},
		{name: "skipped future step below replay watermark", step: issueStep + 2, lastStep: issueStep + 3},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := st.DB.Exec("UPDATE users SET totp_last_step = ? WHERE user_id = ?", tc.lastStep, "u-collision-window"); err != nil {
				t.Fatal(err)
			}
			code, err := totp.CodeAt(secret, time.Unix(tc.step*30, 0))
			if err != nil {
				t.Fatal(err)
			}
			if err := st.SetTempTotpCodeWithExpiry("u-collision-window", code, expiresAt); err != ErrConflict {
				t.Fatalf("SetTempTotpCodeWithExpiry collision error = %v; want ErrConflict", err)
			}
			var stored string
			var resetRequired int
			if err := st.DB.QueryRow("SELECT temp_totp_code, totp_reset_required FROM users WHERE user_id = ?", "u-collision-window").Scan(&stored, &resetRequired); err != nil {
				t.Fatal(err)
			}
			if stored != "" || resetRequired != 0 {
				t.Fatalf("colliding candidate changed reset state: stored=%q reset_required=%d", stored, resetRequired)
			}
		})
	}
}

func TestGenerateTempTotpCodeAvoidsTOTPWindowCollisions(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-generated-code", "generated-code-user", false, false)

	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec("UPDATE users SET totp_secret = ?, totp_verified = 1 WHERE user_id = ?", secret, "u-generated-code"); err != nil {
		t.Fatal(err)
	}
	code, err := st.GenerateTempTotpCode("u-generated-code")
	if err != nil {
		t.Fatal(err)
	}
	var stored string
	var expiresAt int64
	if err := st.DB.QueryRow("SELECT temp_totp_code, temp_totp_expires_at FROM users WHERE user_id = ?", "u-generated-code").Scan(&stored, &expiresAt); err != nil {
		t.Fatal(err)
	}
	if code != stored || len(code) != 8 || expiresAt <= time.Now().Unix() {
		t.Fatalf("generated code persistence mismatch: returned=%q stored=%q expires=%d", code, stored, expiresAt)
	}
	for _, digit := range code {
		if digit < '0' || digit > '9' {
			t.Fatalf("generated reset code is not numeric: %q", code)
		}
	}
	if tempTOTPCodeCollidesWithTOTP(secret, code, time.Now().Unix(), expiresAt) {
		t.Fatal("generated reset code collides with a TOTP value accepted during its lifetime")
	}
	if totp.Verify(secret, code, time.Now()) {
		t.Fatal("eight-digit reset code was accepted by the six-digit TOTP verifier")
	}
	consumed := st.ConsumeTempTotpCode("u-generated-code", code)
	if !consumed {
		t.Fatal("opaque temporary-code consumption failed; want success")
	}
}

func TestTempTotpCodeAtomicConcurrencyAndReplay(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-concurrent", "alice", false, false)

	if err := st.SetTempTotpCode("u-concurrent", "123456"); err != nil {
		t.Fatal(err)
	}

	const workers = 16
	start := make(chan struct{})
	var wins atomic.Int32
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := 0; i < workers; i++ {
		go func() {
			defer wg.Done()
			<-start
			if st.ConsumeTempTotpCode("u-concurrent", "123456") {
				wins.Add(1)
			}
		}()
	}
	close(start)
	wg.Wait()

	if wins.Load() != 1 {
		t.Fatalf("expected exactly 1 concurrent winner, got %d", wins.Load())
	}
	if st.ConsumeTempTotpCode("u-concurrent", "123456") {
		t.Fatal("consumed temporary TOTP code was accepted a second time")
	}
}

func TestTempTotpCodeExpirySupersedeAndTargetValidation(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-alice", "alice", false, false)
	seedTempTotpUser(t, st, "u-disabled", "disabled-user", true, false)
	seedTempTotpUser(t, st, "u-bot", "bot-user", false, true)

	now := time.Now().Unix()
	// Expired code rejected fail-closed.
	if err := st.SetTempTotpCodeWithExpiry("u-alice", "111222", now+60); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "111222", now+61) {
		t.Fatal("expired temporary TOTP code was accepted")
	}

	// Exact boundary still succeeds once; subsequent retry fails.
	if !st.ConsumeTempTotpCodeAt("u-alice", "111222", now+60) {
		t.Fatal("valid non-expired temporary TOTP code was rejected")
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "111222", now+60) {
		t.Fatal("replayed temporary TOTP code was accepted")
	}

	// Superseded code is invalidated when a newer code is issued.
	if err := st.SetTempTotpCodeWithExpiry("u-alice", "333444", now+120); err != nil {
		t.Fatal(err)
	}
	if err := st.SetTempTotpCodeWithExpiry("u-alice", "555666", now+120); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "333444", now) {
		t.Fatal("superseded temporary TOTP code was accepted")
	}
	if !st.ConsumeTempTotpCodeAt("u-alice", "555666", now) {
		t.Fatal("latest temporary TOTP code was rejected")
	}

	// Legacy row without temp_totp_expires_at (0) fails closed.
	if _, err := st.DB.Exec(`UPDATE users SET temp_totp_code = '777888', temp_totp_expires_at = 0, totp_reset_required = 1 WHERE user_id = ?`, "u-alice"); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "777888", now) {
		t.Fatal("temporary TOTP code with missing expiry was accepted")
	}

	// UpdateUserTotpSecret clears temp_totp_code and temp_totp_expires_at.
	if err := st.SetTempTotpCodeWithExpiry("u-alice", "999000", now+300); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateUserTotpSecret("u-alice", "JBSWY3DPEHPK3PXP"); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "999000", now) {
		t.Fatal("temporary TOTP code survived UpdateUserTotpSecret")
	}

	// Missing, disabled, and bot accounts fail SetTempTotpCode with ErrNotFound.
	for _, target := range []string{"u-missing", "u-disabled", "u-bot"} {
		if err := st.SetTempTotpCode(target, "123123"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("SetTempTotpCode(%s) = %v, want ErrNotFound", target, err)
		}
		if st.ConsumeTempTotpCode(target, "123123") {
			t.Fatalf("ConsumeTempTotpCode(%s) succeeded unexpectedly", target)
		}
	}
}

func TestCompleteTOTPLoginSamplesTimeAfterWriteLock(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-lock-wait", "lock-wait-user", false, false)
	expiresAt := time.Now().Unix() + 60
	if err := st.SetTempTotpCodeWithExpiry("u-lock-wait", "654321", expiresAt); err != nil {
		t.Fatal(err)
	}

	// Hold a real SQLite writer lock from a second database connection. The
	// production login transaction must sample its clock only after this lock
	// is released, then apply the exact expiry boundary in that same transaction.
	lockDB, err := sql.Open("sqlite", filepath.Join(st.DataDir, "hypercord.db")+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	defer lockDB.Close()
	lockDB.SetMaxOpenConns(1)
	lockConn, err := lockDB.Conn(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	defer lockConn.Close()
	if _, err := lockConn.ExecContext(context.Background(), "BEGIN IMMEDIATE"); err != nil {
		t.Fatalf("begin external writer lock: %v", err)
	}
	locked := true
	defer func() {
		if locked {
			_, _ = lockConn.ExecContext(context.Background(), "ROLLBACK")
		}
	}()

	type outcome struct {
		result TOTPLoginResult
		err    error
	}
	sampled := make(chan int64, 1)
	done := make(chan outcome, 1)
	go func() {
		result, callErr := st.completeTOTPLoginWithClock(
			"u-lock-wait", "654321", "", "expired-token-hash",
			Device{DeviceID: "dev-lock-wait", UserID: "u-lock-wait", DeviceName: "test"},
			time.Hour, false, true,
			func() time.Time {
				sampled <- expiresAt + 1
				return time.Unix(expiresAt+1, 0)
			},
		)
		done <- outcome{result: result, err: callErr}
	}()
	select {
	case <-sampled:
		t.Fatal("TOTP login clock was sampled before the SQLite write lock was acquired")
	case <-time.After(100 * time.Millisecond):
	}
	if _, err := lockConn.ExecContext(context.Background(), "COMMIT"); err != nil {
		t.Fatalf("release external writer lock: %v", err)
	}
	locked = false
	select {
	case got := <-sampled:
		if got != expiresAt+1 {
			t.Fatalf("sampled time = %d, want %d", got, expiresAt+1)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("TOTP login clock was not sampled after the write lock was released")
	}
	select {
	case got := <-done:
		if got.err != nil || got.result.UsedTemp || got.result.ExpiresAt != 0 {
			t.Fatalf("expired post-lock attempt = %+v, err=%v; want rejected without session", got.result, got.err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("TOTP login did not finish after releasing the write lock")
	}
	var tempCode string
	if err := st.DB.QueryRow(`SELECT temp_totp_code FROM users WHERE user_id = ?`, "u-lock-wait").Scan(&tempCode); err != nil || tempCode != "654321" {
		t.Fatalf("expired attempt consumed temporary code: code=%q err=%v", tempCode, err)
	}

	// The exact expiry instant remains inclusive and is checked by the same
	// production transaction, not by the legacy temp-code helper.
	valid, err := st.completeTOTPLoginWithClock(
		"u-lock-wait", "654321", "", "valid-token-hash",
		Device{DeviceID: "dev-lock-wait", UserID: "u-lock-wait", DeviceName: "test"},
		time.Hour, false, true,
		func() time.Time { return time.Unix(expiresAt, 0) },
	)
	if err != nil || !valid.UsedTemp || valid.ExpiresAt != expiresAt+int64(time.Hour/time.Second) {
		t.Fatalf("exact-expiry login = %+v, err=%v; want successful session", valid, err)
	}
	var sessions int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash = ?`, "valid-token-hash").Scan(&sessions); err != nil || sessions != 1 {
		t.Fatalf("exact-expiry session count = %d, err=%v; want 1", sessions, err)
	}
}
