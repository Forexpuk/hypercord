package api

import (
	"encoding/base64"
	"errors"
	"net/http"
	"strings"

	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

func (s *Server) handleSetBotAccountKeyRecord(w http.ResponseWriter, r *http.Request) {
	actorUserID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	botID := strings.TrimSpace(r.PathValue("id"))
	if botID == "" {
		writeErr(w, http.StatusBadRequest, "missing bot id")
		return
	}
	bot, err := s.store.GetBot(botID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, "bot not found")
		} else {
			writeErr(w, http.StatusInternalServerError, "bot key state unavailable")
		}
		return
	}
	if bot.OwnerUserID != actorUserID || !bot.HasClientE2EEKey || e2ee.ValidateX25519PublicKey(bot.IdentityPubkey) != nil {
		writeErr(w, http.StatusForbidden, "only the bot owner can attest a configured E2EE bot key")
		return
	}
	owner, err := s.store.GetUserByID(actorUserID)
	if err != nil || owner.IsBot || owner.Disabled || owner.KeyRecordSignerUserID != owner.UserID ||
		e2ee.VerifyAccountKeyRecord(owner.UserID, uint64(owner.KeyGeneration), owner.AuthPubkey, owner.IdentityPubkey, owner.PQCKEMPubkey, owner.KeyRecordSignature) != nil {
		writeErr(w, http.StatusForbidden, "a verified owner account key record is required")
		return
	}
	botUser, err := s.store.GetUserByID(bot.UserID)
	if err != nil || !botUser.IsBot {
		writeErr(w, http.StatusConflict, "bot key state unavailable")
		return
	}
	var req struct {
		KeyGeneration      int    `json:"key_generation"`
		KeyRecordSignature string `json:"key_record_signature"`
	}
	if err := decodeJSONBody(w, r, &req, 16*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	if req.KeyGeneration != 1 {
		writeErr(w, http.StatusBadRequest, "unsupported bot key generation")
		return
	}
	signature, err := base64.RawURLEncoding.DecodeString(req.KeyRecordSignature)
	if err != nil || len(signature) != 64 || strings.TrimSpace(req.KeyRecordSignature) != req.KeyRecordSignature {
		writeErr(w, http.StatusBadRequest, "invalid bot key record signature")
		return
	}
	if err := e2ee.VerifyBotAccountKeyRecord(bot.UserID, actorUserID, 1, owner.AuthPubkey, bot.IdentityPubkey, nil, signature); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid bot owner key record signature")
		return
	}
	if err := s.store.SetBotKeyRecord(bot.UserID, actorUserID, 1, signature); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, "bot not found")
		} else {
			writeErr(w, http.StatusConflict, "bot key record enrollment conflict")
		}
		return
	}
	s.auditLog(r, actorUserID, "", "e2ee.bot_key_record_registered", bot.UserID, "ok", "generation=1")
	writeJSON(w, http.StatusOK, map[string]any{
		"bot_user_id":               bot.UserID,
		"key_generation":            1,
		"key_record_signer_user_id": actorUserID,
	})
}
