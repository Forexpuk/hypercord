package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"hypercord/server/internal/auth"
)

const turnstileSiteverifyURL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

var (
	errCaptchaInvalid       = errors.New("captcha verification failed")
	errCaptchaUnavailable   = errors.New("captcha verification unavailable")
	errCaptchaMisconfigured = errors.New("captcha is partially configured")
)

func turnstileHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 5 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if req.URL.Scheme != "https" || !strings.EqualFold(req.URL.Host, "challenges.cloudflare.com") {
				return http.ErrUseLastResponse
			}
			if len(via) >= 2 {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}
}

type turnstileSiteverifyResponse struct {
	Success     bool     `json:"success"`
	ChallengeTS string   `json:"challenge_ts"`
	Hostname    string   `json:"hostname"`
	Action      string   `json:"action"`
	ErrorCodes  []string `json:"error-codes"`
}

func (s *Server) verifyTurnstile(ctx context.Context, token, remoteIP, action string) error {
	if s.cfg.TurnstileMisconfigured() {
		return errCaptchaMisconfigured
	}
	if !s.cfg.TurnstileConfigured() {
		return errCaptchaUnavailable
	}
	token = strings.TrimSpace(token)
	if token == "" || len(token) > 2048 {
		return errCaptchaInvalid
	}
	form := url.Values{}
	form.Set("secret", s.cfg.TurnstileSecretKey)
	form.Set("response", token)
	if remoteIP != "" && remoteIP != "unknown" {
		form.Set("remoteip", remoteIP)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.captchaVerifyURL, strings.NewReader(form.Encode()))
	if err != nil {
		return errCaptchaUnavailable
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	client := s.captchaHTTPClient
	if client == nil {
		client = turnstileHTTPClient()
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", errCaptchaUnavailable, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errCaptchaUnavailable
	}
	var result turnstileSiteverifyResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, 32*1024)).Decode(&result); err != nil {
		return errCaptchaUnavailable
	}
	if !result.Success || result.Action != action || result.Hostname == "" {
		return errCaptchaInvalid
	}
	allowedHost := false
	for _, hostname := range s.cfg.TurnstileHostnames {
		if strings.EqualFold(strings.TrimSpace(hostname), result.Hostname) {
			allowedHost = true
			break
		}
	}
	if !allowedHost {
		return errCaptchaInvalid
	}
	return nil
}

func (s *Server) requireCaptcha(w http.ResponseWriter, r *http.Request, ip, username, deviceID, action, grant string) bool {
	if !s.auth.CaptchaRequired(ip, username) {
		return true
	}
	if s.cfg.TurnstileMisconfigured() {
		writeErr(w, http.StatusServiceUnavailable, "CAPTCHA is not configured correctly")
		return false
	}
	// Rate limits remain active when no CAPTCHA provider is configured.
	if !s.cfg.TurnstileConfigured() {
		return true
	}
	if s.auth.ConsumeCaptchaGrant(grant, ip, username, deviceID, action) {
		return true
	}
	challengeID, err := s.auth.NewCaptchaChallenge(ip, username, deviceID, action)
	if err != nil {
		if errors.Is(err, auth.ErrCaptchaCapacity) {
			writeErr(w, http.StatusTooManyRequests, "CAPTCHA service is busy; retry shortly")
		} else {
			writeErr(w, http.StatusServiceUnavailable, "could not create CAPTCHA challenge")
		}
		return false
	}
	writeJSON(w, http.StatusPreconditionRequired, map[string]any{
		"error":                  "captcha_required",
		"captcha_required":       true,
		"captcha_challenge_id":   challengeID,
		"captcha_url":            "/captcha#" + challengeID,
		"captcha_expires_in_sec": int(auth.AuthCaptchaChallengeTTL.Seconds()),
	})
	return false
}

func (s *Server) handleCaptchaChallenge(w http.ResponseWriter, r *http.Request) {
	ip := auth.ClientIP(r)
	if !s.allowAuthAttempt(w, ip, "captcha_challenge") {
		return
	}
	var req struct {
		ChallengeID string `json:"challenge_id"`
	}
	if err := decodeJSONBody(w, r, &req, 8*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	challenge, ok := s.auth.GetCaptchaChallenge(req.ChallengeID, ip)
	if !ok {
		writeErr(w, http.StatusGone, "CAPTCHA challenge expired or unavailable")
		return
	}
	if !s.cfg.TurnstileConfigured() {
		writeErr(w, http.StatusServiceUnavailable, "CAPTCHA provider is not configured")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"site_key":   s.cfg.TurnstileSiteKey,
		"action":     challenge.Action,
		"expires_at": challenge.ExpiresAt.Unix(),
	})
}

func (s *Server) handleCaptchaComplete(w http.ResponseWriter, r *http.Request) {
	ip := auth.ClientIP(r)
	if !s.allowAuthAttempt(w, ip, "captcha_complete") {
		return
	}
	var req struct {
		ChallengeID string `json:"challenge_id"`
		Token       string `json:"token"`
	}
	if err := decodeJSONBody(w, r, &req, 8*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	challenge, ok := s.auth.GetCaptchaChallenge(req.ChallengeID, ip)
	if !ok {
		writeErr(w, http.StatusGone, "CAPTCHA challenge expired or unavailable")
		return
	}
	if err := s.verifyTurnstile(r.Context(), req.Token, ip, challenge.Action); err != nil {
		if errors.Is(err, errCaptchaMisconfigured) {
			writeErr(w, http.StatusServiceUnavailable, "CAPTCHA is not configured correctly")
		} else if errors.Is(err, errCaptchaUnavailable) {
			writeErr(w, http.StatusBadGateway, "CAPTCHA verification service is unavailable")
		} else {
			writeErr(w, http.StatusForbidden, "CAPTCHA verification failed")
		}
		return
	}
	if !s.auth.CompleteCaptchaChallenge(req.ChallengeID, ip) {
		writeErr(w, http.StatusConflict, "CAPTCHA challenge was already completed or expired")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleCaptchaStatus(w http.ResponseWriter, r *http.Request) {
	ip := auth.ClientIP(r)
	if !s.allowAuthAttempt(w, ip, "captcha_status") {
		return
	}
	var req struct {
		ChallengeID string `json:"challenge_id"`
	}
	if err := decodeJSONBody(w, r, &req, 8*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	grant, completed, ok := s.auth.CaptchaStatus(req.ChallengeID, ip)
	if !ok {
		writeErr(w, http.StatusGone, "CAPTCHA challenge expired or unavailable")
		return
	}
	response := map[string]any{"completed": completed}
	if completed {
		response["captcha_grant"] = grant
	}
	writeJSON(w, http.StatusOK, response)
}

func writeAuthFailureRateLimit(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "60")
	writeJSON(w, http.StatusTooManyRequests, map[string]any{
		"error":       "too many authentication failures",
		"retry_after": 60,
	})
}

func (s *Server) allowAuthAttempt(w http.ResponseWriter, ip, action string) bool {
	allowed, retryAfter := s.auth.AllowAuthAttempt(ip, action)
	if allowed {
		return true
	}
	seconds := int(retryAfter.Seconds())
	if seconds < 1 {
		seconds = 1
	}
	w.Header().Set("Retry-After", fmt.Sprintf("%d", seconds))
	writeJSON(w, http.StatusTooManyRequests, map[string]any{
		"error":       "too many authentication attempts",
		"retry_after": seconds,
	})
	return false
}

func (s *Server) handleCaptchaPage(w http.ResponseWriter, r *http.Request, webDir string) {
	path := filepath.Join(webDir, "captcha.html")
	if _, err := os.Stat(path); err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.ServeFile(w, r, path)
}
