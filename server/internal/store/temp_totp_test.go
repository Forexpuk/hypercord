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

func TestSetTempTotpCodeRequiresEightDigits(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTempTotpUser(t, st, "u-reset-format", "reset-format-user", false, false)

	expiresAt := time.Now().Unix() + int64(DefaultTempTotpCodeTTL/time.Second)
	if err := st.SetTempTotpCodeWithExpiry("u-reset-format", "123456", expiresAt); err == nil {
		t.Fatal("six-digit reset code was accepted; want eight-digit-only policy")
	}
	if err := st.SetTempTotpCodeWithExpiry("u-reset-format", "12ab5678", expiresAt); err == nil {
		t.Fatal("non-decimal eight-character reset code was accepted")
	}
	var stored string
	if err := st.DB.QueryRow(`SELECT temp_totp_code FROM users WHERE user_id = ?`, "u-reset-format").Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored != "" {
		t.Fatalf("rejected six-digit reset code was persisted: %q", stored)
	}
	if err := st.SetTempTotpCodeWithExpiry("u-reset-format", "12345678", expiresAt); err != nil {
		t.Fatalf("valid eight-digit reset code rejected: %v", err)
	}
}

func TestGenerateTempTotpCodeUsesEightDigitFormat(t *testing.T) {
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

	if err := st.SetTempTotpCode("u-concurrent", "12345678"); err != nil {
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
			if st.ConsumeTempTotpCode("u-concurrent", "12345678") {
				wins.Add(1)
			}
		}()
	}
	close(start)
	wg.Wait()

	if wins.Load() != 1 {
		t.Fatalf("expected exactly 1 concurrent winner, got %d", wins.Load())
	}
	if st.ConsumeTempTotpCode("u-concurrent", "12345678") {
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
	if err := st.SetTempTotpCodeWithExpiry("u-alice", "11122233", now+60); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "11122233", now+61) {
		t.Fatal("expired temporary TOTP code was accepted")
	}

	// Exact boundary still succeeds once; subsequent retry fails.
	if !st.ConsumeTempTotpCodeAt("u-alice", "11122233", now+60) {
		t.Fatal("valid non-expired temporary TOTP code was rejected")
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "11122233", now+60) {
		t.Fatal("replayed temporary TOTP code was accepted")
	}

	// Superseded code is invalidated when a newer code is issued.
	if err := st.SetTempTotpCodeWithExpiry("u-alice", "33344455", now+120); err != nil {
		t.Fatal(err)
	}
	if err := st.SetTempTotpCodeWithExpiry("u-alice", "55566677", now+120); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "33344455", now) {
		t.Fatal("superseded temporary TOTP code was accepted")
	}
	if !st.ConsumeTempTotpCodeAt("u-alice", "55566677", now) {
		t.Fatal("latest temporary TOTP code was rejected")
	}

	// Legacy row without temp_totp_expires_at (0) fails closed.
	if _, err := st.DB.Exec(`UPDATE users SET temp_totp_code = '77788899', temp_totp_expires_at = 0, totp_reset_required = 1 WHERE user_id = ?`, "u-alice"); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "77788899", now) {
		t.Fatal("temporary TOTP code with missing expiry was accepted")
	}

	// UpdateUserTotpSecret clears temp_totp_code and temp_totp_expires_at.
	if err := st.SetTempTotpCodeWithExpiry("u-alice", "99900011", now+300); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateUserTotpSecret("u-alice", "JBSWY3DPEHPK3PXP"); err != nil {
		t.Fatal(err)
	}
	if st.ConsumeTempTotpCodeAt("u-alice", "99900011", now) {
		t.Fatal("temporary TOTP code survived UpdateUserTotpSecret")
	}

	// Missing, disabled, and bot accounts fail SetTempTotpCode with ErrNotFound.
	for _, target := range []string{"u-missing", "u-disabled", "u-bot"} {
		if err := st.SetTempTotpCode(target, "12312345"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("SetTempTotpCode(%s) = %v, want ErrNotFound", target, err)
		}
		if st.ConsumeTempTotpCode(target, "12312345") {
			t.Fatalf("ConsumeTempTotpCode(%s) succeeded unexpectedly", target)
		}
	}
}

func TestTOTPResetCodePolicyMigratesLegacyCodesAndBlocksLegacyWriters(t *testing.T) {
	dataDir := t.TempDir()
	st, err := Open(dataDir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if st != nil {
			_ = st.Close()
		}
	})
	seedTempTotpUser(t, st, "u-legacy-reset", "legacy-reset-user", false, false)
	seedTempTotpUser(t, st, "u-current-reset", "current-reset-user", false, false)
	seedTempTotpUser(t, st, "u-malformed-reset", "malformed-reset-user", false, false)

	// Simulate the schema and issuer behavior of a pre-policy application image.
	for _, trigger := range []string{"enforce_temp_totp_reset_code_update", "enforce_temp_totp_reset_code_insert"} {
		if _, err := st.DB.Exec(`DROP TRIGGER ` + trigger); err != nil {
			t.Fatalf("drop policy trigger %s: %v", trigger, err)
		}
	}
	// Simulate a partially restored or altered policy: the update trigger exists
	// under the expected name but no longer enforces the eight-digit format.
	if _, err := st.DB.Exec(`CREATE TRIGGER enforce_temp_totp_reset_code_update BEFORE UPDATE OF temp_totp_code ON users BEGIN SELECT 1; END`); err != nil {
		t.Fatal(err)
	}
	expiresAt := time.Now().Unix() + int64(DefaultTempTotpCodeTTL/time.Second)
	if _, err := st.DB.Exec(`UPDATE users SET temp_totp_code = '123456', temp_totp_expires_at = ?, totp_reset_required = 1 WHERE user_id = ?`, expiresAt, "u-legacy-reset"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET temp_totp_code = '87654321', temp_totp_expires_at = ?, totp_reset_required = 1 WHERE user_id = ?`, expiresAt, "u-current-reset"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET temp_totp_code = '12ab5678', temp_totp_expires_at = ?, totp_reset_required = 1 WHERE user_id = ?`, expiresAt, "u-malformed-reset"); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = nil

	// Store.Open is the production startup migration path used by --migrate-only.
	st, err = Open(dataDir)
	if err != nil {
		t.Fatalf("reopen store with TOTP reset-code policy: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	var legacyCode, currentCode string
	var legacyExpiry, currentExpiry int64
	var legacyResetRequired int
	if err := st.DB.QueryRow(`SELECT temp_totp_code, temp_totp_expires_at, totp_reset_required FROM users WHERE user_id = ?`, "u-legacy-reset").Scan(&legacyCode, &legacyExpiry, &legacyResetRequired); err != nil {
		t.Fatal(err)
	}
	if legacyCode != "" || legacyExpiry != 0 || legacyResetRequired != 1 {
		t.Fatalf("legacy six-digit code migration state: code=%q expiry=%d reset_required=%d", legacyCode, legacyExpiry, legacyResetRequired)
	}
	if err := st.DB.QueryRow(`SELECT temp_totp_code, temp_totp_expires_at FROM users WHERE user_id = ?`, "u-current-reset").Scan(&currentCode, &currentExpiry); err != nil {
		t.Fatal(err)
	}
	if currentCode != "87654321" || currentExpiry != expiresAt {
		t.Fatalf("valid eight-digit code was not preserved: code=%q expiry=%d", currentCode, currentExpiry)
	}
	var malformedCode string
	if err := st.DB.QueryRow(`SELECT temp_totp_code FROM users WHERE user_id = ?`, "u-malformed-reset").Scan(&malformedCode); err != nil {
		t.Fatal(err)
	}
	if malformedCode != "" {
		t.Fatalf("non-decimal reset code survived migration: %q", malformedCode)
	}

	// The old binary does not know about the trigger and still attempts its
	// six-digit UPDATE. SQLite must reject that write even after rollback.
	if _, err := st.DB.Exec(`UPDATE users SET temp_totp_code = '654321', temp_totp_expires_at = ? WHERE user_id = ?`, expiresAt, "u-legacy-reset"); err == nil {
		t.Fatal("database accepted a six-digit reset code from a legacy writer")
	}
	if _, err := st.DB.Exec(`UPDATE users SET temp_totp_code = '12ab5678', temp_totp_expires_at = ? WHERE user_id = ?`, expiresAt, "u-legacy-reset"); err == nil {
		t.Fatal("database accepted a non-decimal reset code from a legacy writer")
	}
	if _, err := st.DB.Exec(`
		INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at, temp_totp_code)
		VALUES ('u-legacy-insert', 'legacy-insert-user', 'member', '', ?, ?, '', 1, '123456')
	`, make([]byte, 32), make([]byte, 32)); err == nil {
		t.Fatal("database accepted a six-digit reset code on user insert")
	}
	if err := st.SetTempTotpCode("u-legacy-reset", "654321"); err == nil {
		t.Fatal("current store API accepted a six-digit reset code")
	}
	if err := st.SetTempTotpCode("u-legacy-reset", "65432198"); err != nil {
		t.Fatalf("eight-digit reset code rejected after migration: %v", err)
	}
	secret, err := totp.GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET totp_secret = ?, totp_verified = 1 WHERE user_id = ?`, secret, "u-legacy-reset"); err != nil {
		t.Fatal(err)
	}
	if _, matched := matchTOTPLoginStep(secret, "65432198", time.Now()); matched {
		t.Fatal("eight-digit reset code unexpectedly matched the six-digit authenticator verifier")
	}
	// The pre-migration login handler's temporary-code fallback must still be
	// able to consume the new format after an application-only rollback.
	if !st.ConsumeTempTotpCode("u-legacy-reset", "65432198") {
		t.Fatal("legacy temporary-code login path could not consume an eight-digit reset code")
	}
	if st.ConsumeTempTotpCode("u-legacy-reset", "65432198") {
		t.Fatal("legacy temporary-code login path accepted an eight-digit reset-code replay")
	}

	var guardCount int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name IN ('enforce_temp_totp_reset_code_update', 'enforce_temp_totp_reset_code_insert')`).Scan(&guardCount); err != nil {
		t.Fatal(err)
	}
	if guardCount != 2 {
		t.Fatalf("TOTP reset-code database guards = %d, want 2", guardCount)
	}
	var updateTriggerRowID, insertTriggerRowID int64
	if err := st.DB.QueryRow(`SELECT rowid FROM sqlite_master WHERE type = 'trigger' AND name = 'enforce_temp_totp_reset_code_update'`).Scan(&updateTriggerRowID); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT rowid FROM sqlite_master WHERE type = 'trigger' AND name = 'enforce_temp_totp_reset_code_insert'`).Scan(&insertTriggerRowID); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st = nil
	st, err = Open(dataDir)
	if err != nil {
		t.Fatalf("reopen store with already-valid TOTP reset-code policy: %v", err)
	}
	var updateTriggerRowIDAfter, insertTriggerRowIDAfter int64
	if err := st.DB.QueryRow(`SELECT rowid FROM sqlite_master WHERE type = 'trigger' AND name = 'enforce_temp_totp_reset_code_update'`).Scan(&updateTriggerRowIDAfter); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT rowid FROM sqlite_master WHERE type = 'trigger' AND name = 'enforce_temp_totp_reset_code_insert'`).Scan(&insertTriggerRowIDAfter); err != nil {
		t.Fatal(err)
	}
	if updateTriggerRowIDAfter != updateTriggerRowID || insertTriggerRowIDAfter != insertTriggerRowID {
		t.Fatalf("valid TOTP reset-code guards were unnecessarily recreated: update rowid %d->%d, insert rowid %d->%d", updateTriggerRowID, updateTriggerRowIDAfter, insertTriggerRowID, insertTriggerRowIDAfter)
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
	if err := st.SetTempTotpCodeWithExpiry("u-lock-wait", "65432198", expiresAt); err != nil {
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
			"u-lock-wait", "65432198", "", "expired-token-hash",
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
	if err := st.DB.QueryRow(`SELECT temp_totp_code FROM users WHERE user_id = ?`, "u-lock-wait").Scan(&tempCode); err != nil || tempCode != "65432198" {
		t.Fatalf("expired attempt consumed temporary code: code=%q err=%v", tempCode, err)
	}

	// The exact expiry instant remains inclusive and is checked by the same
	// production transaction, not by the legacy temp-code helper.
	valid, err := st.completeTOTPLoginWithClock(
		"u-lock-wait", "65432198", "", "valid-token-hash",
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
