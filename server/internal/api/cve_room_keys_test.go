package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

func TestCVERoomKeyPoisoningHardening(t *testing.T) {
	srv, h := newTestServer(t, 10)

	adminTok, adminUser, adminPrivateKey := createTransitionTestAdmin(t, srv, "cve-admin")
	memberTok := createTestSession(t, srv, "cve-bob", "member")
	memberUser, err := srv.store.GetUserByUsername("cve-bob")
	if err != nil {
		t.Fatalf("get member: %v", err)
	}
	adminID := adminUser.UserID
	memberID := memberUser.UserID

	seal := func(roomKey []byte, pub []byte, epoch int, recipientType, recipientID string) string {
		t.Helper()
		sealed, err := e2ee.SealRoomKeyV3(roomKey, pub, nil, e2ee.RoomKeyContext{
			RoomScope: e2ee.GlobalRoomScope, Epoch: epoch, RecipientType: recipientType, RecipientID: recipientID,
		})
		if err != nil {
			t.Fatal(err)
		}
		return sealed
	}
	memberKey := bytes.Repeat([]byte{0x31}, 32)
	memberEpochOne := seal(memberKey, memberUser.IdentityPubkey, 1, "user", memberID)
	memberEpochTwo := seal(memberKey, memberUser.IdentityPubkey, 2, "user", memberID)
	wrongRecipientEnvelope := seal(memberKey, adminUser.IdentityPubkey, 1, "user", adminID)
	wrongEpochEnvelope := seal(memberKey, memberUser.IdentityPubkey, 2, "user", memberID)
	wrongTypeEnvelope := seal(memberKey, memberUser.IdentityPubkey, 1, "mcp", memberID)
	for name, envelope := range map[string]string{
		"recipient":      wrongRecipientEnvelope,
		"epoch":          wrongEpochEnvelope,
		"recipient_type": wrongTypeEnvelope,
	} {
		body := map[string]any{
			"keys": []map[string]any{{"epoch": 1, "user_id": memberID, "encrypted_room_key": envelope}},
		}
		attachRoomKeyGrantBatchTest(t, adminID, adminPrivateKey, body, []store.RoomKeyGrant{{
			Epoch: 1, RecipientType: "user", RecipientID: memberID, EncryptedRoomKey: envelope,
		}})
		response := doJSON(t, h, http.MethodPost, "/api/room/keys", adminTok, body)
		if response.Code != http.StatusConflict {
			t.Fatalf("v3 %s context mismatch status=%d, want 409: %s", name, response.Code, response.Body.String())
		}
	}
	if keys, err := srv.store.GetRoomKeysForUser(memberID); err != nil || len(keys) != 0 {
		t.Fatalf("context-mismatch grants wrote room keys: keys=%+v err=%v", keys, err)
	}
	adminEpochTwo := seal(memberKey, adminUser.IdentityPubkey, 2, "user", adminID)
	memberPoisonEpochOne := seal(bytes.Repeat([]byte{0x32}, 32), memberUser.IdentityPubkey, 1, "user", memberID)
	memberEpochJump := seal(memberKey, memberUser.IdentityPubkey, 999999, "user", memberID)
	unknownRecipientEnvelope := seal(memberKey, memberUser.IdentityPubkey, 2, "user", "nonexistent-user-id")
	poisonSealed := `{"epk":"ddddddddddddddddddddddddddddddddddddddddddd","n":"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee","c":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"}`

	// 1. Non-admin member attempting to poison admin's or own room keys MUST get 403 Forbidden.
	for _, targetID := range []string{adminID, memberID} {
		body, _ := json.Marshal(map[string]any{
			"keys": []map[string]any{{
				"epoch":              1,
				"user_id":            targetID,
				"encrypted_room_key": poisonSealed,
			}},
		})
		req := httptest.NewRequest(http.MethodPost, "/api/room/keys", bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+memberTok)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("member POST /api/room/keys target=%s status=%d, want 403 (body=%s)", targetID, rec.Code, rec.Body.String())
		}
	}

	// Verify zero keys were written by member.
	if keys, err := srv.store.GetRoomKeysForUser(adminID); err != nil || len(keys) != 0 {
		t.Fatalf("expected 0 room keys for admin after blocked member write, got %d (%v)", len(keys), err)
	}

	// 2. Admin legitimate grant of epochs 1 and 2 succeeds.
	validBatchBody := map[string]any{
		"keys": []map[string]any{
			{"epoch": 1, "user_id": memberID, "encrypted_room_key": memberEpochOne},
			{"epoch": 2, "user_id": memberID, "encrypted_room_key": memberEpochTwo},
			{"epoch": 2, "user_id": adminID, "encrypted_room_key": adminEpochTwo},
		},
		"transition": map[string]any{
			"id": "11111111-1111-4111-8111-111111111111", "previous_epoch": 1,
			"mcp_keys": []map[string]any{},
		},
	}
	signTransitionTestBody(t, adminID, adminPrivateKey, validBatchBody)
	validBatch, _ := json.Marshal(validBatchBody)
	req := httptest.NewRequest(http.MethodPost, "/api/room/keys", bytes.NewReader(validBatch))
	req.Header.Set("Authorization", "Bearer "+adminTok)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("admin valid POST /api/room/keys status=%d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}

	// 3. A conflicting historical grant must be rejected, not silently reported as idempotent.
	overwriteBody := map[string]any{
		"keys": []map[string]any{{"epoch": 1, "user_id": memberID, "encrypted_room_key": memberPoisonEpochOne}},
	}
	attachRoomKeyGrantBatchTest(t, adminID, adminPrivateKey, overwriteBody, []store.RoomKeyGrant{{
		Epoch: 1, RecipientType: "user", RecipientID: memberID, EncryptedRoomKey: memberPoisonEpochOne,
	}})
	overwriteBatch, _ := json.Marshal(overwriteBody)
	req = httptest.NewRequest(http.MethodPost, "/api/room/keys", bytes.NewReader(overwriteBatch))
	req.Header.Set("Authorization", "Bearer "+adminTok)
	req.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("conflicting historical POST /api/room/keys status=%d, want 409", rec.Code)
	}
	storedKeys, err := srv.store.GetRoomKeysForUser(memberID)
	if err != nil || len(storedKeys) != 2 {
		t.Fatalf("expected 2 stored room keys for member, got %d (%v)", len(storedKeys), err)
	}
	if storedKeys[0].EncryptedRoomKey != memberEpochOne {
		t.Fatalf("CVE regression: existing epoch 1 room key was overwritten! got %q", storedKeys[0].EncryptedRoomKey)
	}

	// 4. Epoch-jump DoS (epoch 999999), invalid envelope, oversized envelope, unknown target user MUST get 400.
	badCases := []struct {
		name       string
		wantStatus int
		payload    map[string]any
	}{
		{
			name:       "epoch_jump_dos",
			wantStatus: http.StatusConflict,
			payload: map[string]any{"keys": []map[string]any{
				{"epoch": 999999, "user_id": memberID, "encrypted_room_key": memberEpochJump},
			}},
		},
		{
			name:       "invalid_envelope_json",
			wantStatus: http.StatusBadRequest,
			payload: map[string]any{"keys": []map[string]any{
				{"epoch": 3, "user_id": memberID, "encrypted_room_key": "not-json"},
			}},
		},
		{
			name:       "oversized_envelope",
			wantStatus: http.StatusBadRequest,
			payload: map[string]any{"keys": []map[string]any{
				{"epoch": 3, "user_id": memberID, "encrypted_room_key": `{"epk":"a","n":"b","c":"` + strings.Repeat("x", 5000) + `"}`},
			}},
		},
		{
			name:       "unknown_target_user",
			wantStatus: http.StatusBadRequest,
			payload: map[string]any{"keys": []map[string]any{
				{"epoch": 2, "user_id": "nonexistent-user-id", "encrypted_room_key": unknownRecipientEnvelope},
			}},
		},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			body := make(map[string]any, len(tc.payload)+1)
			for key, value := range tc.payload {
				body[key] = value
			}
			entries := tc.payload["keys"].([]map[string]any)
			grants := make([]store.RoomKeyGrant, 0, len(entries))
			for _, entry := range entries {
				grants = append(grants, store.RoomKeyGrant{
					Epoch: entry["epoch"].(int), RecipientType: "user",
					RecipientID: entry["user_id"].(string), EncryptedRoomKey: entry["encrypted_room_key"].(string),
				})
			}
			attachRoomKeyGrantBatchTest(t, adminID, adminPrivateKey, body, grants)
			b, _ := json.Marshal(body)
			r := httptest.NewRequest(http.MethodPost, "/api/room/keys", bytes.NewReader(b))
			r.Header.Set("Authorization", "Bearer "+adminTok)
			r.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			if w.Code != tc.wantStatus {
				t.Fatalf("%s: status=%d, want %d (body=%s)", tc.name, w.Code, tc.wantStatus, w.Body.String())
			}
		})
	}

	// 5. SaveMCPKeyRoomKeys append-only immutability check.
	e2eePub := bytes.Repeat([]byte{0x42}, 32)
	keyRec := store.MCPAPIKey{
		KeyID:       "mcp-cve-key-1",
		OwnerUserID: adminID,
		Name:        "e2ee-key",
		KeyPrefix:   "hcmcp_cve1",
		KeyHash:     strings.Repeat("1", 64),
		Scopes:      []string{"chat:read"},
		E2EEPubkey:  e2eePub,
		CreatedBy:   adminID,
		CreatedAt:   time.Now().Unix(),
	}
	if err := srv.store.CreateMCPAPIKey(keyRec); err != nil {
		t.Fatalf("CreateMCPAPIKey: %v", err)
	}
	mcpEpochOne := seal(memberKey, e2eePub, 1, "mcp", keyRec.KeyID)
	mcpPoisonEpochOne := seal(bytes.Repeat([]byte{0x33}, 32), e2eePub, 1, "mcp", keyRec.KeyID)
	if err := saveRoomKeyGrantBatchTest(t, srv.store, adminID, adminPrivateKey, []store.RoomKeyGrant{{
		Epoch: 1, RecipientType: "mcp", RecipientID: keyRec.KeyID, EncryptedRoomKey: mcpEpochOne,
	}}); err != nil {
		t.Fatalf("SaveMCPKeyRoomKeys initial: %v", err)
	}
	if err := saveRoomKeyGrantBatchTest(t, srv.store, adminID, adminPrivateKey, []store.RoomKeyGrant{{
		Epoch: 1, RecipientType: "mcp", RecipientID: keyRec.KeyID, EncryptedRoomKey: mcpPoisonEpochOne,
	}}); !errors.Is(err, store.ErrConflict) {
		t.Fatalf("SaveMCPKeyRoomKeys conflicting second grant error=%v, want conflict", err)
	}
	mcpKeys, err := srv.store.GetMCPKeyRoomKeys(keyRec.KeyID)
	if err != nil || len(mcpKeys) != 1 || mcpKeys[0].EncryptedRoomKey != mcpEpochOne {
		t.Fatalf("CVE regression: mcp_key_room_keys epoch 1 was overwritten! got %+v (%v)", mcpKeys, err)
	}
}
