package store

import (
	"context"
	"crypto/subtle"
	"database/sql"
	"fmt"
	"time"

	"hypercord/server/internal/totp"
)

// TOTPLoginResult describes which one-time credential authenticated a login.
// TOTPReplay is set when the submitted value matches a TOTP step that has
// already been consumed; a matching temporary reset code is consumed in that
// case to prevent a mixed-version server from reusing the other half later.
type TOTPLoginResult struct {
	UsedTemp          bool
	UsedTOTP          bool
	UsedRecovery      bool
	TOTPReplay        bool
	TotpResetRequired bool
	ExpiresAt         int64
}

// CompleteTOTPLogin consumes the submitted TOTP/reset/recovery credential,
// upserts the device and creates the session in one SQLite write transaction.
// The TOTP secret and verification window are read only after BEGIN IMMEDIATE
// has acquired the writer lock. This prevents a lock wait from extending or
// moving the window that was checked by the HTTP handler.
func (s *Store) CompleteTOTPLogin(
	userID, code, recoveryCodeHash, tokenHash string,
	device Device,
	sessionTTL time.Duration,
	requireVerified, markVerified bool,
) (TOTPLoginResult, error) {
	return s.completeTOTPLoginWithClock(userID, code, recoveryCodeHash, tokenHash, device, sessionTTL, requireVerified, markVerified, time.Now)
}

func (s *Store) completeTOTPLoginWithClock(
	userID, code, recoveryCodeHash, tokenHash string,
	device Device,
	sessionTTL time.Duration,
	requireVerified, markVerified bool,
	clock func() time.Time,
) (result TOTPLoginResult, err error) {
	if userID == "" || tokenHash == "" || device.DeviceID == "" || device.UserID != userID || sessionTTL < time.Second || clock == nil {
		return result, fmt.Errorf("invalid TOTP login transaction parameters")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	conn, err := s.DB.Conn(ctx)
	if err != nil {
		return result, fmt.Errorf("open TOTP login transaction: %w", err)
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return result, fmt.Errorf("begin TOTP login transaction: %w", err)
	}
	committed := false
	defer func() {
		if !committed {
			_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		}
	}()

	// Sample time only after the writer lock is held. All expiry and TOTP
	// window decisions below use this one timestamp.
	now := clock().UTC().Unix()
	if now <= 0 {
		return result, fmt.Errorf("invalid TOTP login clock")
	}

	var totpSecret, storedTempCode string
	var totpVerified, disabled, isBot, resetRequired int
	var tempExpiresAt, tempIssuedAt, lastStep int64
	err = conn.QueryRowContext(ctx, `
		SELECT COALESCE(totp_secret, ''), COALESCE(totp_verified, 0), disabled, is_bot,
		       COALESCE(totp_reset_required, 0), COALESCE(temp_totp_code, ''),
		       COALESCE(temp_totp_expires_at, 0), COALESCE(temp_totp_issued_at, 0),
		       COALESCE(totp_last_step, 0)
		FROM users WHERE user_id = ?`, userID,
	).Scan(&totpSecret, &totpVerified, &disabled, &isBot, &resetRequired, &storedTempCode, &tempExpiresAt, &tempIssuedAt, &lastStep)
	if err != nil {
		if err == sql.ErrNoRows {
			return result, ErrNotFound
		}
		return result, fmt.Errorf("read TOTP login state: %w", err)
	}
	if disabled != 0 || isBot != 0 {
		return result, ErrNotFound
	}
	if requireVerified && totpVerified == 0 {
		return result, ErrTOTPNotVerified
	}
	result.TotpResetRequired = resetRequired != 0

	currentTime := time.Unix(now, 0)
	matchedStep, totpMatched := matchTOTPLoginStep(totpSecret, code, currentTime)
	tempMatched := code != "" && resetRequired != 0 && storedTempCode != "" && storedTempCode == code && tempExpiresAt > 0 && tempExpiresAt >= now

	// Older servers consumed only totp_last_step and left a colliding reset
	// code behind. If the reset code matches any recently consumed TOTP step,
	// consume the reset code but reject this login. The 15-minute scan matches
	// the maximum lifetime of an administrator-issued temporary code and also
	// covers a wall-clock rollback after an older instance consumed the step.
	effectiveTempIssuedAt := tempIssuedAt
	// Old servers do not know temp_totp_issued_at. Their reset codes have the
	// fixed 15-minute TTL, so expiry minus that TTL is a conservative fallback.
	legacyIssuedAt := tempExpiresAt - int64(DefaultTempTotpCodeTTL/time.Second)
	if effectiveTempIssuedAt < legacyIssuedAt {
		effectiveTempIssuedAt = legacyIssuedAt
	}
	consumedCollision := tempMatched && matchesConsumedTOTPForTempCode(totpSecret, code, lastStep, effectiveTempIssuedAt)
	if tempMatched {
		res, execErr := conn.ExecContext(ctx, `
			UPDATE users
			SET temp_totp_code = '', temp_totp_expires_at = 0, temp_totp_issued_at = 0
			WHERE user_id = ? AND totp_reset_required = 1
			  AND temp_totp_code = ? AND temp_totp_expires_at >= ?`,
			userID, code, now,
		)
		if execErr != nil {
			return result, fmt.Errorf("consume temporary TOTP reset code: %w", execErr)
		}
		n, rowsErr := res.RowsAffected()
		if rowsErr != nil {
			return result, fmt.Errorf("read temporary TOTP reset result: %w", rowsErr)
		}
		result.UsedTemp = n == 1
		if !result.UsedTemp {
			return result, ErrConflict
		}
	}

	if consumedCollision {
		result.TOTPReplay = true
	} else if totpMatched {
		if matchedStep <= lastStep {
			result.TOTPReplay = true
		} else {
			res, execErr := conn.ExecContext(ctx,
				`UPDATE users SET totp_last_step = ? WHERE user_id = ? AND totp_last_step < ?`,
				matchedStep, userID, matchedStep,
			)
			if execErr != nil {
				return result, fmt.Errorf("consume TOTP step: %w", execErr)
			}
			n, rowsErr := res.RowsAffected()
			if rowsErr != nil {
				return result, fmt.Errorf("read TOTP step result: %w", rowsErr)
			}
			result.UsedTOTP = n == 1
			if !result.UsedTOTP {
				result.TOTPReplay = true
			}
		}
	}

	// A replayed TOTP collision may have consumed the reset code above. Commit
	// that invalidation, but never create a second session from the leftover code.
	if result.TOTPReplay {
		if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
			return result, fmt.Errorf("commit TOTP replay invalidation: %w", err)
		}
		committed = true
		return result, nil
	}

	if !result.UsedTemp && !result.UsedTOTP && recoveryCodeHash != "" {
		res, execErr := conn.ExecContext(ctx,
			`UPDATE totp_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL`,
			now, userID, recoveryCodeHash,
		)
		if execErr != nil {
			return result, fmt.Errorf("consume TOTP recovery code: %w", execErr)
		}
		n, rowsErr := res.RowsAffected()
		if rowsErr != nil {
			return result, fmt.Errorf("read TOTP recovery result: %w", rowsErr)
		}
		result.UsedRecovery = n == 1
	}

	if !result.UsedTemp && !result.UsedTOTP && !result.UsedRecovery {
		if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
			return result, fmt.Errorf("commit rejected TOTP login attempt: %w", err)
		}
		committed = true
		return result, nil
	}

	if markVerified && !result.UsedRecovery && totpVerified == 0 {
		if _, err := conn.ExecContext(ctx, `UPDATE users SET totp_verified = 1 WHERE user_id = ? AND disabled = 0 AND is_bot = 0`, userID); err != nil {
			return result, fmt.Errorf("mark TOTP verified: %w", err)
		}
	}

	device.CreatedAt = now
	device.LastSeenAt = now
	deviceRes, err := conn.ExecContext(ctx, `
		INSERT INTO devices (device_id, user_id, device_name, push_platform, push_token, created_at, last_seen_at, revoked)
		VALUES (?, ?, ?, ?, ?, ?, ?, 0)
		ON CONFLICT(device_id) DO UPDATE SET
		  device_name = excluded.device_name,
		  last_seen_at = excluded.last_seen_at
		WHERE devices.user_id = excluded.user_id AND devices.revoked = 0`,
		device.DeviceID, device.UserID, device.DeviceName, device.PushPlatform, device.PushToken, device.CreatedAt, device.LastSeenAt,
	)
	if err != nil {
		return result, fmt.Errorf("upsert TOTP login device: %w", err)
	}
	deviceRows, err := deviceRes.RowsAffected()
	if err != nil {
		return result, fmt.Errorf("read TOTP login device result: %w", err)
	}
	if deviceRows != 1 {
		return result, ErrConflict
	}

	expiresAt := now + int64(sessionTTL/time.Second)
	sessionRes, err := conn.ExecContext(ctx, `
		INSERT INTO sessions (token_hash, user_id, device_id, expires_at)
		SELECT ?, ?, ?, ?
		WHERE EXISTS (SELECT 1 FROM devices WHERE device_id = ? AND user_id = ? AND revoked = 0)`,
		tokenHash, userID, device.DeviceID, expiresAt, device.DeviceID, userID,
	)
	if err != nil {
		return result, fmt.Errorf("create TOTP login session: %w", err)
	}
	sessionRows, err := sessionRes.RowsAffected()
	if err != nil {
		return result, fmt.Errorf("read TOTP login session result: %w", err)
	}
	if sessionRows != 1 {
		return result, ErrConflict
	}

	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		return result, fmt.Errorf("commit TOTP login: %w", err)
	}
	committed = true
	result.ExpiresAt = expiresAt
	return result, nil
}

func matchTOTPLoginStep(secret, code string, now time.Time) (int64, bool) {
	if secret == "" || len(code) != 6 {
		return -1, false
	}
	currentStep := now.Unix() / 30
	matchedStep := int64(-1)
	for step := currentStep - 1; step <= currentStep+1; step++ {
		if step < 0 {
			continue
		}
		expected, err := totp.CodeAt(secret, time.Unix(step*30, 0))
		if err == nil && subtle.ConstantTimeCompare([]byte(expected), []byte(code)) == 1 && step > matchedStep {
			matchedStep = step
		}
	}
	return matchedStep, matchedStep >= 0
}

func matchesConsumedTOTPForTempCode(secret, code string, lastStep, issuedAt int64) bool {
	if secret == "" || len(code) != 6 || lastStep <= 0 || issuedAt <= 0 {
		return false
	}
	firstStep := issuedAt/30 - 1
	if firstStep < 0 {
		firstStep = 0
	}
	lastPossibleStep := (issuedAt+int64(DefaultTempTotpCodeTTL/time.Second))/30 + 1
	if lastPossibleStep > lastStep {
		lastPossibleStep = lastStep
	}
	for step := firstStep; step <= lastPossibleStep; step++ {
		expected, err := totp.CodeAt(secret, time.Unix(step*30, 0))
		if err == nil && subtle.ConstantTimeCompare([]byte(expected), []byte(code)) == 1 {
			return true
		}
	}
	return false
}
