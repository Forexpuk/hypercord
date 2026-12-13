package api

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"hypercord/server/internal/auth"
	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

const (
	recoveryCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
	recoveryCodeCount    = 8
)

// findWebAuthnCredentialByRawID resolves stored credential IDs by their decoded bytes.
// Older servers accepted both raw base64url and padded standard base64, including non-canonical
// trailing bits. New browser assertions always return the canonical rawId encoding, so comparing
// the stored string directly would lock those existing authenticators out after an upgrade.
// Ambiguous legacy encodings fail closed instead of selecting an arbitrary credential.
func findWebAuthnCredentialByRawID(credentials []store.WebAuthnCredential, rawID []byte) (store.WebAuthnCredential, error) {
	if len(rawID) == 0 || len(rawID) > 1023 {
		return store.WebAuthnCredential{}, store.ErrNotFound
	}
	var match *store.WebAuthnCredential
	for _, credential := range credentials {
		encodedID := strings.TrimSpace(credential.CredID)
		if len(encodedID) > 1364 {
			continue
		}
		storedID, err := decodeB64(encodedID)
		if err != nil || len(storedID) == 0 || len(storedID) > 1023 || !bytes.Equal(storedID, rawID) {
			continue
		}
		if match != nil {
			return store.WebAuthnCredential{}, errors.New("ambiguous legacy passkey credential ID")
		}
		candidate := credential
		match = &candidate
	}
	if match == nil {
		return store.WebAuthnCredential{}, store.ErrNotFound
	}
	return *match, nil
}

func (s *Server) auditLog(r *http.Request, actorUserID, actorRole, action, target, outcome, detail string) {
	if s.store == nil {
		return
	}
	ip := ""
	if r != nil {
		ip = auth.ClientIP(r)
	}
	_ = s.store.RecordAuditLog(store.AuditLogEntry{
		CreatedAt:   time.Now().Unix(),
		ActorUserID: actorUserID,
		ActorRole:   actorRole,
		IP:          ip,
		Action:      action,
		Target:      target,
		Outcome:     outcome,
		Detail:      detail,
	})
}

func normalizeRecoveryCode(raw string) string {
	clean := strings.ToUpper(strings.TrimSpace(raw))
	clean = strings.ReplaceAll(clean, "-", "")
	clean = strings.ReplaceAll(clean, " ", "")
	return clean
}

func generateRecoveryCode() (string, error) {
	buf := make([]byte, 10)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	chars := make([]byte, 10)
	for i, b := range buf {
		chars[i] = recoveryCodeAlphabet[int(b)%len(recoveryCodeAlphabet)]
	}
	return string(chars[:5]) + "-" + string(chars[5:]), nil
}

func (s *Server) handleGetTOTPRecoveryCodesStatus(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	remaining, total, err := s.store.CountTOTPRecoveryCodes(userID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"remaining": remaining,
		"total":     total,
	})
}

func (s *Server) handleGenerateTOTPRecoveryCodes(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	u, err := s.store.GetUserByID(userID)
	if err != nil || u.Disabled || u.IsBot {
		writeErr(w, http.StatusForbidden, "recovery codes unavailable for this account")
		return
	}
	if !u.TotpVerified {
		writeErr(w, http.StatusBadRequest, "verify TOTP authenticator before generating recovery codes")
		return
	}

	codes := make([]string, 0, recoveryCodeCount)
	ids := make([]string, 0, recoveryCodeCount)
	hashes := make([]string, 0, recoveryCodeCount)
	for i := 0; i < recoveryCodeCount; i++ {
		c, err := generateRecoveryCode()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "code generation failed")
			return
		}
		codes = append(codes, c)
		ids = append(ids, uuid.NewString())
		hashes = append(hashes, auth.HashString(normalizeRecoveryCode(c)))
	}
	if err := s.store.ReplaceTOTPRecoveryCodes(userID, ids, hashes, time.Now().Unix()); err != nil {
		writeErr(w, http.StatusInternalServerError, "db error")
		return
	}
	s.auditLog(r, userID, role, "totp.recovery_codes_generated", userID, "ok", fmt.Sprintf("count=%d", len(codes)))
	writeJSON(w, http.StatusCreated, map[string]any{
		"codes":     codes,
		"remaining": len(codes),
		"total":     len(codes),
	})
}

func (s *Server) handleListAuditLogs(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	limit := 100
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 && n <= 500 {
			limit = n
		}
	}
	entries, err := s.store.ListAuditLogs(limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

func (s *Server) handlePrometheusMetrics(w http.ResponseWriter, r *http.Request) {
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	msgCount, err := s.store.MessageCount()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db error")
		return
	}
	usedBytes, err := s.store.TotalStoredBytesAt(time.Now().Unix())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db error")
		return
	}
	botCount, err := s.store.BotCount()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db error")
		return
	}
	wsClients := len(s.hub.OnlineDeviceIDs())
	sshStats := s.getSSHFailureMetrics()
	fipsFlag := 0
	if e2ee.FIPS140Enabled() {
		fipsFlag = 1
	}
	fipsEnforcedFlag := 0
	if e2ee.FIPS140Enforced() {
		fipsEnforcedFlag = 1
	}

	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	fmt.Fprintf(w, "# HELP hypercord_uptime_seconds Server uptime in seconds\n# TYPE hypercord_uptime_seconds gauge\nhypercord_uptime_seconds %d\n", int64(time.Since(serverStartedAt).Seconds()))
	fmt.Fprintf(w, "# HELP hypercord_ws_clients Active WebSocket device connections\n# TYPE hypercord_ws_clients gauge\nhypercord_ws_clients %d\n", wsClients)
	fmt.Fprintf(w, "# HELP hypercord_messages_stored Stored encrypted messages\n# TYPE hypercord_messages_stored gauge\nhypercord_messages_stored %d\n", msgCount)
	fmt.Fprintf(w, "# HELP hypercord_goroutines Active Go goroutines\n# TYPE hypercord_goroutines gauge\nhypercord_goroutines %d\n", runtime.NumGoroutine())
	fmt.Fprintf(w, "# HELP hypercord_alloc_bytes Go heap allocated bytes\n# TYPE hypercord_alloc_bytes gauge\nhypercord_alloc_bytes %d\n", ms.Alloc)
	fmt.Fprintf(w, "# HELP hypercord_storage_used_bytes Encrypted blob storage used bytes\n# TYPE hypercord_storage_used_bytes gauge\nhypercord_storage_used_bytes %d\n", usedBytes)
	fmt.Fprintf(w, "# HELP hypercord_bots_registered Registered chatbots\n# TYPE hypercord_bots_registered gauge\nhypercord_bots_registered %d\n", botCount)
	fmt.Fprintf(w, "# HELP hypercord_ssh_failed_since_boot Failed SSH authentication attempts since server boot\n# TYPE hypercord_ssh_failed_since_boot gauge\nhypercord_ssh_failed_since_boot %d\n", sshStats.SinceBoot)
	fmt.Fprintf(w, "# HELP hypercord_ssh_failed_total Total failed SSH authentication attempts\n# TYPE hypercord_ssh_failed_total counter\nhypercord_ssh_failed_total %d\n", sshStats.Total)
	fmt.Fprintf(w, "# HELP hypercord_fips140_enabled Whether Go FIPS 140-3 crypto mode is active\n# TYPE hypercord_fips140_enabled gauge\nhypercord_fips140_enabled %d\n", fipsFlag)
	fmt.Fprintf(w, "# HELP hypercord_fips140_enforced Whether strict Go FIPS 140-3-only enforcement is active\n# TYPE hypercord_fips140_enforced gauge\nhypercord_fips140_enforced %d\n", fipsEnforcedFlag)
}

func (s *Server) handleGetMyPQCKey(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	state, err := s.store.GetUserPQCRegistrationState(userID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, "user not found")
		} else {
			writeErr(w, http.StatusInternalServerError, "db error")
		}
		return
	}
	if len(state.PublicKey) != 0 && (len(state.PublicKey) != 1568 || e2ee.ValidateMLKEM1024PublicKey(state.PublicKey) != nil) {
		writeErr(w, http.StatusInternalServerError, "invalid stored PQC public key")
		return
	}
	encoded := ""
	if len(state.PublicKey) == 1568 {
		encoded = base64.RawURLEncoding.EncodeToString(state.PublicKey)
	}
	bundleHash := sha256.Sum256([]byte(state.EncryptedBundle))
	writeJSON(w, http.StatusOK, map[string]any{
		"registered":                 encoded != "",
		"pqc_kem_pubkey":             encoded,
		"enc_key_bundle_sha256":      hex.EncodeToString(bundleHash[:]),
		"bundle_version":             state.BundleVersion,
		"bundle_revision":            state.BundleRevision,
		"bundle_revision_generation": state.BundleRevisionGeneration,
		"key_generation":             state.KeyGeneration,
		"key_record_signature":       base64.RawURLEncoding.EncodeToString(state.KeyRecordSignature),
	})
}

func (s *Server) handleSetMyPQCKey(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	var req struct {
		PQCKEMPubkey                     string `json:"pqc_kem_pubkey"`
		EncKeyBundle                     string `json:"enc_key_bundle"`
		BundleVersion                    int    `json:"bundle_version"`
		ExpectedBundleRevision           int64  `json:"expected_bundle_revision"`
		ExpectedBundleRevisionGeneration string `json:"expected_bundle_revision_generation"`
		KeyGeneration                    int64  `json:"key_generation"`
		KeyRecordSignature               string `json:"key_record_signature"`
	}
	if err := decodeJSONBody(w, r, &req, 1<<20); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	pub, err := decodeB64(strings.TrimSpace(req.PQCKEMPubkey))
	if err != nil || len(pub) != 1568 || e2ee.ValidateMLKEM1024PublicKey(pub) != nil {
		writeErr(w, http.StatusBadRequest, "pqc_kem_pubkey must be a valid 1568-byte FIPS 203 ML-KEM-1024 encapsulation key")
		return
	}
	if !store.IsValidEncryptedBundleEnvelope(req.EncKeyBundle) || req.BundleVersion != 2 {
		writeErr(w, http.StatusBadRequest, "enc_key_bundle and bundle_version 2 are required for server-blind PQC registration")
		return
	}
	if req.KeyGeneration != 2 {
		writeErr(w, http.StatusBadRequest, "PQC enrollment must use account key generation 2")
		return
	}
	if req.ExpectedBundleRevision < 1 || req.ExpectedBundleRevisionGeneration == "" {
		writeErr(w, http.StatusConflict, "expected bundle revision and generation are required; refresh the encrypted bundle and retry")
		return
	}
	keyRecordSignature, sigErr := base64.RawURLEncoding.DecodeString(strings.TrimSpace(req.KeyRecordSignature))
	if sigErr != nil || len(keyRecordSignature) != 64 {
		writeErr(w, http.StatusBadRequest, "key_record_signature must be a 64-byte base64url Ed25519 signature")
		return
	}
	user, userErr := s.store.GetUserByID(userID)
	if errors.Is(userErr, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "user not found")
		return
	}
	if userErr != nil {
		writeErr(w, http.StatusInternalServerError, "account key state unavailable")
		return
	}
	if user.IsBot {
		writeErr(w, http.StatusForbidden, "PQC account-key enrollment is unavailable for this account")
		return
	}
	if err := e2ee.VerifyAccountKeyRecord(userID, 2, user.AuthPubkey, user.IdentityPubkey, pub, keyRecordSignature); err != nil {
		writeErr(w, http.StatusBadRequest, "PQC account key record signature does not match the stored public keys")
		return
	}
	newBundleRevision, err := s.store.RegisterUserPQCKeyAndBundle(userID, pub, req.EncKeyBundle, req.BundleVersion, req.ExpectedBundleRevision, req.ExpectedBundleRevisionGeneration, keyRecordSignature)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrConflict):
			current, currentErr := s.store.GetUserByID(userID)
			if currentErr != nil {
				if errors.Is(currentErr, store.ErrNotFound) {
					writeErr(w, http.StatusNotFound, "user not found")
				} else {
					writeErr(w, http.StatusInternalServerError, "bundle revision state unavailable")
				}
				return
			}
			newBundleRevision = current.BundleRevision
			currentGeneration := current.BundleRevisionGeneration
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":                      "PQC public key is immutable or bundle revision conflicts",
				"bundle_revision":            newBundleRevision,
				"bundle_revision_generation": currentGeneration,
			})
		case errors.Is(err, store.ErrNotFound):
			writeErr(w, http.StatusNotFound, "user not found")
		default:
			writeErr(w, http.StatusInternalServerError, "db error")
		}
		return
	}
	s.auditLog(r, userID, role, "e2ee.pqc_key_registered", userID, "ok", "alg=ML-KEM-1024")
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "alg": "ML-KEM-1024", "bytes": len(pub), "bundle_version": req.BundleVersion,
		"key_generation": 2, "key_record_signature": base64.RawURLEncoding.EncodeToString(keyRecordSignature),
		"bundle_revision":            newBundleRevision,
		"bundle_revision_generation": req.ExpectedBundleRevisionGeneration,
	})
}

func parseCanonicalOrigin(raw string) (origin, rpID string, ok bool) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return "", "", false
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.User != nil || u.Opaque != "" || u.Host == "" || u.Hostname() == "" || u.Path != "" || u.ForceQuery || u.RawQuery != "" || strings.Contains(trimmed, "#") {
		return "", "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", "", false
	}
	if port := u.Port(); port != "" || strings.HasSuffix(u.Host, ":") {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 {
			return "", "", false
		}
	}
	host := strings.ToLower(u.Host)
	rpID = strings.ToLower(u.Hostname())
	if (scheme == "https" && u.Port() == "443") || (scheme == "http" && u.Port() == "80") {
		host = strings.TrimSuffix(host, ":"+u.Port())
	}
	return scheme + "://" + host, rpID, true
}

func (s *Server) resolveWebAuthnOriginAndRPID(r *http.Request) (origin, rpID string, ok bool) {
	if r == nil {
		return "", "", false
	}
	rawOrigin := strings.TrimSpace(r.Header.Get("Origin"))
	hasOriginHeader := rawOrigin != ""
	var candidateOrigin, candidateRPID string
	if hasOriginHeader {
		candidateOrigin, candidateRPID, ok = parseCanonicalOrigin(rawOrigin)
		if !ok {
			return "", "", false
		}
	} else {
		scheme := "http"
		if r.TLS != nil || strings.EqualFold(strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0]), "https") {
			scheme = "https"
		}
		host := strings.TrimSpace(r.Host)
		if host == "" {
			return "", "", false
		}
		candidateOrigin, candidateRPID, ok = parseCanonicalOrigin(scheme + "://" + host)
		if !ok {
			return "", "", false
		}
	}
	if len(s.cfg.AllowedOrigins) > 0 {
		for _, allowed := range s.cfg.AllowedOrigins {
			allowedOrigin, allowedRPID, validAllowed := parseCanonicalOrigin(allowed)
			if validAllowed && strings.EqualFold(allowedOrigin, candidateOrigin) {
				return allowedOrigin, allowedRPID, true
			}
		}
		return "", "", false
	}
	if hasOriginHeader && !s.originAllowed(r, candidateOrigin) {
		return "", "", false
	}
	return candidateOrigin, candidateRPID, true
}

func (s *Server) handlePasskeyRegisterBegin(w http.ResponseWriter, r *http.Request) {
	ip := auth.ClientIP(r)
	userID, _ := r.Context().Value(ctxUserID).(string)
	deviceID, _ := r.Context().Value(ctxDeviceID).(string)
	sessionHash, _ := r.Context().Value(ctxSessionHash).(string)
	u, err := s.store.GetUserByID(userID)
	if err != nil || u.Disabled || u.IsBot || len(u.AuthPubkey) != 32 || strings.TrimSpace(deviceID) == "" || strings.TrimSpace(sessionHash) == "" {
		writeErr(w, http.StatusForbidden, "passkeys unavailable for this account or device")
		return
	}
	if !s.auth.AllowPasskeyRegistrationChallenge(ip) {
		writeAuthFailureRateLimit(w)
		return
	}
	var req struct {
		RegistrationProofVersion int `json:"registration_proof_version"`
	}
	if err := decodeJSONBody(w, r, &req, 1024); err != nil {
		if errors.Is(err, io.EOF) {
			writeErr(w, http.StatusUpgradeRequired, "client update required for secure passkey registration")
		} else {
			writeJSONDecodeError(w, err)
		}
		return
	}
	if req.RegistrationProofVersion != 2 {
		writeErr(w, http.StatusUpgradeRequired, "client update required for secure passkey registration")
		return
	}
	origin, rpID, ok := s.resolveWebAuthnOriginAndRPID(r)
	if !ok {
		writeErr(w, http.StatusForbidden, "origin not allowed")
		return
	}
	existing, err := s.store.ListWebAuthnCredentials(userID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "passkey lookup failed")
		return
	}
	ch, err := s.auth.NewWebAuthnRegistrationChallenge(userID, deviceID, sessionHash, origin, rpID)
	if err != nil {
		writeErr(w, http.StatusServiceUnavailable, "challenge capacity reached")
		return
	}
	excludeCredentials := make([]map[string]string, 0, len(existing))
	excludeCredentialIDs := make([]string, 0, len(existing))
	for _, c := range existing {
		excludeCredentials = append(excludeCredentials, map[string]string{"type": "public-key", "id": c.CredID})
		excludeCredentialIDs = append(excludeCredentialIDs, c.CredID)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"challenge":          ch.Challenge,
		"rp":                 map[string]string{"id": rpID, "name": "HyperCord"},
		"user":               map[string]string{"id": base64.RawURLEncoding.EncodeToString([]byte(u.UserID)), "name": u.Username, "displayName": u.DisplayName},
		"pubKeyCredParams":   []map[string]any{{"type": "public-key", "alg": -7}, {"type": "public-key", "alg": -8}},
		"excludeCredentials": excludeCredentials,
		// Retain the previous response shape for cached clients during rolling deploys.
		"exclude_credentials": excludeCredentialIDs,
		"authenticatorSelection": map[string]string{
			"userVerification": "required",
			"residentKey":      "discouraged",
		},
		"attestation":                 "none",
		"registration_proof_required": true,
		"timeout":                     120000,
	})
}

func (s *Server) handlePasskeyRegisterFinish(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	deviceID, _ := r.Context().Value(ctxDeviceID).(string)
	sessionHash, _ := r.Context().Value(ctxSessionHash).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	var req struct {
		Challenge         string `json:"challenge"`
		AuthSignature     string `json:"auth_signature"`
		CredID            string `json:"cred_id"`
		Name              string `json:"name"`
		PubKeySPKIB64     string `json:"pubkey_spki"`
		Alg               int    `json:"alg"`
		ClientDataJSON    string `json:"client_data_json"`
		AuthenticatorData string `json:"authenticator_data"`
		AttestationObject string `json:"attestation_object"`
	}
	if err := decodeJSONBody(w, r, &req, 64*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	ch, err := s.auth.ConsumeWebAuthnRegistrationChallenge(
		strings.TrimSpace(req.Challenge), userID, deviceID, sessionHash,
	)
	if err != nil {
		writeErr(w, http.StatusUnauthorized, "invalid or expired passkey challenge")
		return
	}
	u, err := s.store.GetUserByID(userID)
	if err != nil || u.Disabled || u.IsBot {
		writeErr(w, http.StatusForbidden, "passkeys unavailable for this account")
		return
	}
	clientDataBytes, err := decodeB64(strings.TrimSpace(req.ClientDataJSON))
	if err != nil || len(clientDataBytes) == 0 || len(clientDataBytes) > 8*1024 {
		writeErr(w, http.StatusBadRequest, "invalid client_data_json")
		return
	}
	credID := strings.TrimSpace(req.CredID)
	if credID == "" || len(credID) > 1400 {
		writeErr(w, http.StatusBadRequest, "invalid cred_id")
		return
	}
	credentialIDBytes, err := base64.RawURLEncoding.DecodeString(credID)
	if err != nil || len(credentialIDBytes) == 0 || len(credentialIDBytes) > 1023 || base64.RawURLEncoding.EncodeToString(credentialIDBytes) != credID {
		writeErr(w, http.StatusBadRequest, "invalid cred_id encoding")
		return
	}

	var attestationObjectBytes []byte
	var registrationPayloadBytes []byte
	if strings.TrimSpace(req.AttestationObject) != "" {
		if strings.TrimSpace(req.AuthenticatorData) != "" || strings.TrimSpace(req.PubKeySPKIB64) != "" || req.Alg != 0 {
			writeErr(w, http.StatusBadRequest, "ambiguous passkey registration data")
			return
		}
		attestationObjectBytes, err = decodeB64(strings.TrimSpace(req.AttestationObject))
		if err != nil {
			writeErr(w, http.StatusBadRequest, "invalid attestation_object")
			return
		}
		registrationPayloadBytes = attestationObjectBytes
	} else {
		// Bind the constrained legacy request shape to the proof as well; do not allow
		// the client-supplied SPKI or authenticator data to be swapped after approval.
		registrationPayloadBytes = []byte("legacy\x00" + strings.TrimSpace(req.PubKeySPKIB64) + "\x00" + strconv.Itoa(req.Alg) + "\x00" + strings.TrimSpace(req.AuthenticatorData))
	}
	proofMessage := auth.WebAuthnRegistrationProofMessage(userID, deviceID, ch.Challenge, credentialIDBytes, clientDataBytes, registrationPayloadBytes)
	if len(req.AuthSignature) != 86 || !auth.VerifyEd25519(u.AuthPubkey, proofMessage, req.AuthSignature) {
		s.auditLog(r, userID, role, "passkey.registration_step_up", deviceID, "failed", "invalid_account_auth_signature")
		writeErr(w, http.StatusUnauthorized, "recent account-key proof required for this passkey registration")
		return
	}
	if err := auth.VerifyWebAuthnClientData(clientDataBytes, "webauthn.create", ch.Challenge, ch.Origin); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	var pubSPKI []byte
	var alg int
	var signCount uint32
	if len(attestationObjectBytes) > 0 {
		pubSPKI, alg, signCount, err = auth.VerifyWebAuthnAttestationObject(attestationObjectBytes, clientDataBytes, ch.RPID, credentialIDBytes)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	} else {
		authDataBytes, decErr := decodeB64(strings.TrimSpace(req.AuthenticatorData))
		if decErr != nil || len(authDataBytes) == 0 {
			writeErr(w, http.StatusBadRequest, "invalid or missing authenticator_data")
			return
		}
		alg = req.Alg
		if alg != -7 && alg != -8 {
			writeErr(w, http.StatusBadRequest, "unsupported passkey algorithm")
			return
		}
		pubSPKI, err = decodeB64(strings.TrimSpace(req.PubKeySPKIB64))
		if err != nil || len(pubSPKI) < 32 || len(pubSPKI) > 512 || auth.ValidateWebAuthnPublicKey(pubSPKI, alg) != nil {
			writeErr(w, http.StatusBadRequest, "invalid pubkey_spki for algorithm")
			return
		}
		signCount, err = auth.VerifyWebAuthnRegistrationCredential(authDataBytes, ch.RPID, credentialIDBytes, pubSPKI, alg)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Passkey"
	}
	if len([]rune(name)) > 64 {
		name = string([]rune(name)[:64])
	}
	existingCredentials, err := s.store.ListWebAuthnCredentials(userID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "passkey lookup failed")
		return
	}
	if _, matchErr := findWebAuthnCredentialByRawID(existingCredentials, credentialIDBytes); matchErr == nil || !errors.Is(matchErr, store.ErrNotFound) {
		writeErr(w, http.StatusConflict, "passkey already registered or credential ID is ambiguous")
		return
	}

	cred := store.WebAuthnCredential{
		CredID:     credID,
		UserID:     userID,
		Name:       name,
		PubKeySPKI: pubSPKI,
		Alg:        alg,
		SignCount:  signCount,
		CreatedAt:  time.Now().Unix(),
	}
	if err := s.store.CreateWebAuthnCredential(cred); err != nil {
		writeErr(w, http.StatusConflict, "passkey already registered")
		return
	}
	s.auditLog(r, userID, role, "passkey.registered", credID, "ok", fmt.Sprintf("alg=%d", alg))
	writeJSON(w, http.StatusCreated, map[string]any{"credential": cred})
}

func (s *Server) handleListPasskeys(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	creds, err := s.store.ListWebAuthnCredentials(userID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "db error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"credentials": creds})
}

func (s *Server) handleDeletePasskey(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	credID := strings.TrimSpace(r.PathValue("id"))
	if credID == "" {
		writeErr(w, http.StatusBadRequest, "missing credential id")
		return
	}
	if err := s.store.DeleteWebAuthnCredential(userID, credID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, "passkey not found")
			return
		}
		writeErr(w, http.StatusInternalServerError, "db error")
		return
	}
	s.auditLog(r, userID, role, "passkey.deleted", credID, "ok", "")
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handlePasskeyLoginBegin(w http.ResponseWriter, r *http.Request) {
	ip := auth.ClientIP(r)
	if !s.auth.CheckRateLimit(ip) {
		writeAuthFailureRateLimit(w)
		return
	}
	var req struct {
		Username string `json:"username"`
	}
	if err := decodeJSONBody(w, r, &req, 16*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	username := strings.TrimSpace(req.Username)
	if !s.allowAuthAttempt(w, ip, username) {
		return
	}
	origin, rpID, ok := s.resolveWebAuthnOriginAndRPID(r)
	if !ok {
		writeErr(w, http.StatusForbidden, "origin not allowed")
		return
	}
	u, err := s.store.GetUserByUsername(username)
	if err != nil || u.Disabled || u.IsBot {
		s.auth.RecordFailure(ip, username)
		writeErr(w, http.StatusUnauthorized, "invalid credentials")
		return
	}
	creds, err := s.store.ListWebAuthnCredentials(u.UserID)
	if err != nil || len(creds) == 0 {
		// Avoid username/passkey enumeration oracle: same status & message as unknown user.
		s.auth.RecordFailure(ip, u.Username)
		writeErr(w, http.StatusUnauthorized, "invalid credentials")
		return
	}
	ch, err := s.auth.NewWebAuthnChallenge(u.UserID, "login", origin, rpID)
	if err != nil {
		writeErr(w, http.StatusServiceUnavailable, "challenge capacity reached")
		return
	}
	allowCredentials := make([]map[string]string, 0, len(creds))
	allowCredentialIDs := make([]string, 0, len(creds))
	for _, c := range creds {
		allowCredentials = append(allowCredentials, map[string]string{"type": "public-key", "id": c.CredID})
		allowCredentialIDs = append(allowCredentialIDs, c.CredID)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"challenge":        ch.Challenge,
		"rpId":             rpID,
		"allowCredentials": allowCredentials,
		// Keep the previous snake_case response available to already-loaded clients.
		"rp_id":             rpID,
		"allow_credentials": allowCredentialIDs,
		"userVerification":  "required",
		"timeout":           120000,
	})
}

func (s *Server) handlePasskeyLoginFinish(w http.ResponseWriter, r *http.Request) {
	ip := auth.ClientIP(r)
	if !s.auth.CheckRateLimit(ip) {
		writeAuthFailureRateLimit(w)
		return
	}
	var req struct {
		Challenge         string `json:"challenge"`
		CredID            string `json:"cred_id"`
		AuthenticatorData string `json:"authenticator_data"`
		ClientDataJSON    string `json:"client_data_json"`
		Signature         string `json:"signature"`
		DeviceID          string `json:"device_id"`
		DeviceName        string `json:"device_name"`
	}
	if err := decodeJSONBody(w, r, &req, 64*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	ch, err := s.auth.ConsumeWebAuthnChallenge(strings.TrimSpace(req.Challenge), "login")
	if err != nil {
		s.auth.RecordFailure(ip, "")
		writeErr(w, http.StatusUnauthorized, "invalid or expired passkey challenge")
		return
	}
	u, err := s.store.GetUserByID(ch.UserID)
	if err != nil || u.Disabled || u.IsBot {
		s.auth.RecordFailure(ip, "")
		writeErr(w, http.StatusUnauthorized, "account unavailable")
		return
	}
	if !s.allowAuthAttempt(w, ip, u.Username) {
		return
	}
	encodedCredentialID := strings.TrimSpace(req.CredID)
	if len(encodedCredentialID) > 1364 {
		s.auth.RecordFailure(ip, u.Username)
		writeErr(w, http.StatusUnauthorized, "unknown passkey")
		return
	}
	credentialIDBytes, err := decodeB64(encodedCredentialID)
	if err != nil || len(credentialIDBytes) == 0 || len(credentialIDBytes) > 1023 {
		s.auth.RecordFailure(ip, u.Username)
		writeErr(w, http.StatusUnauthorized, "unknown passkey")
		return
	}
	credentials, err := s.store.ListWebAuthnCredentials(ch.UserID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "passkey lookup failed")
		return
	}
	cred, err := findWebAuthnCredentialByRawID(credentials, credentialIDBytes)
	if err != nil {
		s.auth.RecordFailure(ip, u.Username)
		writeErr(w, http.StatusUnauthorized, "unknown passkey")
		return
	}
	authData, err := decodeB64(req.AuthenticatorData)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid authenticator_data")
		return
	}
	clientData, err := decodeB64(req.ClientDataJSON)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid client_data_json")
		return
	}
	sig, err := decodeB64(req.Signature)
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid signature")
		return
	}
	if err := auth.VerifyWebAuthnClientData(clientData, "webauthn.get", ch.Challenge, ch.Origin); err != nil {
		s.auth.RecordFailure(ip, u.Username)
		writeErr(w, http.StatusUnauthorized, err.Error())
		return
	}
	newSignCount, err := auth.VerifyWebAuthnAssertion(cred.PubKeySPKI, cred.Alg, authData, clientData, sig, ch.RPID, cred.SignCount)
	if err != nil {
		s.auth.RecordFailure(ip, u.Username)
		s.auditLog(r, u.UserID, u.Role, "passkey.login", cred.CredID, "failed", err.Error())
		writeErr(w, http.StatusUnauthorized, "passkey verification failed")
		return
	}
	now := time.Now().Unix()
	if err := s.store.UpdateWebAuthnSignCount(cred.CredID, newSignCount, now); err != nil {
		s.auth.RecordFailure(ip, u.Username)
		s.auditLog(r, u.UserID, u.Role, "passkey.login", cred.CredID, "failed", "sign_count_conflict")
		writeErr(w, http.StatusUnauthorized, "passkey verification failed")
		return
	}
	s.auth.ClearAccountFailures(u.Username)

	devID := strings.TrimSpace(req.DeviceID)
	if devID == "" {
		devID = uuid.NewString()
	} else if len(devID) > 64 {
		writeErr(w, http.StatusBadRequest, "invalid device_id")
		return
	}
	devName := strings.TrimSpace(req.DeviceName)
	if devName == "" {
		devName = "Passkey Browser"
	} else if len([]rune(devName)) > 64 {
		devName = string([]rune(devName)[:64])
	}
	if err := s.store.UpsertDevice(store.Device{
		DeviceID:     devID,
		UserID:       u.UserID,
		DeviceName:   devName,
		PushPlatform: "none",
		CreatedAt:    now,
		LastSeenAt:   now,
	}); err != nil {
		writeErr(w, http.StatusForbidden, "device is not available for this account")
		return
	}
	rawTok, hashTok, err := auth.NewToken()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "token error")
		return
	}
	exp := time.Now().Add(auth.SessionTTL).Unix()
	if err := s.store.CreateSession(hashTok, u.UserID, devID, exp); err != nil {
		writeErr(w, http.StatusInternalServerError, "session error")
		return
	}
	s.auditLog(r, u.UserID, u.Role, "passkey.login", cred.CredID, "ok", "device="+devID)
	response := map[string]any{
		"user_id":                    u.UserID,
		"username":                   u.Username,
		"role":                       u.Role,
		"device_id":                  devID,
		"session_token":              rawTok,
		"expires_at":                 exp,
		"enc_key_bundle":             u.EncKeyBundle,
		"kdf_salt":                   u.KdfSalt,
		"bundle_version":             u.BundleVersion,
		"bundle_revision":            u.BundleRevision,
		"bundle_revision_generation": u.BundleRevisionGeneration,
	}
	if u.BundleVersion < 2 {
		response["sync_key"] = u.SyncKey
	}
	writeJSON(w, http.StatusOK, response)
}
