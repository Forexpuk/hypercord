package api

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

func accountKeyRecordView(user store.User) map[string]any {
	view := map[string]any{
		"user_id":                   user.UserID,
		"auth_pubkey":               base64.RawURLEncoding.EncodeToString(user.AuthPubkey),
		"identity_pubkey":           base64.RawURLEncoding.EncodeToString(user.IdentityPubkey),
		"key_generation":            user.KeyGeneration,
		"key_record_signature":      base64.RawURLEncoding.EncodeToString(user.KeyRecordSignature),
		"key_record_signer_user_id": user.KeyRecordSignerUserID,
	}
	if len(user.PQCKEMPubkey) != 0 {
		view["pqc_kem_pubkey"] = base64.RawURLEncoding.EncodeToString(user.PQCKEMPubkey)
	}
	return view
}

func (s *Server) handleGetMyAccountKeyRecord(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	user, err := s.store.GetUserByID(userID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "account key record unavailable")
		return
	}
	if user.IsBot {
		writeErr(w, http.StatusForbidden, "bot key records are owner-attested separately")
		return
	}
	if len(user.AuthPubkey) != 32 || e2ee.ValidateX25519PublicKey(user.IdentityPubkey) != nil {
		writeErr(w, http.StatusInternalServerError, "stored account public keys are invalid")
		return
	}
	if len(user.PQCKEMPubkey) != 0 && (len(user.PQCKEMPubkey) != 1568 || e2ee.ValidateMLKEM1024PublicKey(user.PQCKEMPubkey) != nil) {
		writeErr(w, http.StatusInternalServerError, "stored account PQC public key is invalid")
		return
	}
	writeJSON(w, http.StatusOK, accountKeyRecordView(user))
}

func (s *Server) handleSetMyAccountKeyRecord(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	var req struct {
		KeyGeneration      int64  `json:"key_generation"`
		KeyRecordSignature string `json:"key_record_signature"`
	}
	if err := decodeJSONBody(w, r, &req, 16*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	if req.KeyGeneration != 1 && req.KeyGeneration != 2 {
		writeErr(w, http.StatusBadRequest, "account key record generation must be 1 or 2")
		return
	}
	signature, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(req.KeyRecordSignature))
	if err != nil || len(signature) != 64 {
		writeErr(w, http.StatusBadRequest, "key_record_signature must be a 64-byte base64url Ed25519 signature")
		return
	}
	user, err := s.store.GetUserByID(userID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "user not found")
		return
	}
	if user.IsBot {
		writeErr(w, http.StatusForbidden, "bot key records are owner-attested separately")
		return
	}
	if (req.KeyGeneration == 1 && len(user.PQCKEMPubkey) != 0) || (req.KeyGeneration == 2 && len(user.PQCKEMPubkey) != 1568) {
		writeErr(w, http.StatusBadRequest, "account key generation does not match the registered PQC capability")
		return
	}
	if err := e2ee.VerifyAccountKeyRecord(user.UserID, uint64(req.KeyGeneration), user.AuthPubkey, user.IdentityPubkey, user.PQCKEMPubkey, signature); err != nil {
		writeErr(w, http.StatusBadRequest, "account key record signature does not match the stored public keys")
		return
	}
	if err := s.store.SetUserKeyRecord(userID, req.KeyGeneration, signature); err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			writeErr(w, http.StatusNotFound, "user not found")
		case errors.Is(err, store.ErrConflict):
			writeErr(w, http.StatusConflict, "account key record is immutable or already initialized")
		default:
			writeErr(w, http.StatusInternalServerError, "account key record update failed")
		}
		return
	}
	s.auditLog(r, userID, "", "e2ee.account_key_record_registered", userID, "ok", fmt.Sprintf("generation=%d", req.KeyGeneration))
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "key_generation": req.KeyGeneration})
}
