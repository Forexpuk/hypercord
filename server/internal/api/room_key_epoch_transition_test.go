package api

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

func sealTransitionTestEnvelope(t *testing.T, roomKey, identityPub, mlkemPub []byte, epoch int, recipientType, recipientID string) string {
	t.Helper()
	sealed, err := e2ee.SealRoomKeyV3(roomKey, identityPub, mlkemPub, e2ee.RoomKeyContext{
		RoomScope: e2ee.GlobalRoomScope, Epoch: epoch, RecipientType: recipientType, RecipientID: recipientID,
	})
	if err != nil {
		t.Fatalf("seal v3 test room key for %s/%s epoch %d: %v", recipientType, recipientID, epoch, err)
	}
	return sealed
}

func createTransitionTestAdmin(t *testing.T, srv *Server, username string) (string, store.User, ed25519.PrivateKey) {
	t.Helper()
	token := createTestSession(t, srv, username, "admin")
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	user, err := srv.store.GetUserByUsername(username)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET auth_pubkey = ? WHERE user_id = ?`, publicKey, user.UserID); err != nil {
		t.Fatal(err)
	}
	user.AuthPubkey = publicKey
	return token, user, privateKey
}

func signTransitionTestBody(t *testing.T, actorUserID string, privateKey ed25519.PrivateKey, body map[string]any) {
	t.Helper()
	transition, ok := body["transition"].(map[string]any)
	if !ok {
		t.Fatal("transition body is missing")
	}
	transitionID, _ := transition["id"].(string)
	previousEpoch, ok := transition["previous_epoch"].(int)
	if !ok {
		t.Fatal("transition previous_epoch is missing")
	}
	recipients := make([]e2ee.RoomKeyTransitionRecipient, 0)
	userKeys, _ := body["keys"].([]map[string]any)
	for _, key := range userKeys {
		epoch, _ := key["epoch"].(int)
		userID, _ := key["user_id"].(string)
		envelope, _ := key["encrypted_room_key"].(string)
		recipients = append(recipients, e2ee.RoomKeyTransitionRecipient{Epoch: epoch, RecipientType: "user", RecipientID: userID, EncryptedRoomKey: envelope})
	}
	mcpKeys, _ := transition["mcp_keys"].([]map[string]any)
	for _, key := range mcpKeys {
		keyID, _ := key["key_id"].(string)
		envelope, _ := key["encrypted_room_key"].(string)
		recipients = append(recipients, e2ee.RoomKeyTransitionRecipient{Epoch: previousEpoch + 1, RecipientType: "mcp", RecipientID: keyID, EncryptedRoomKey: envelope})
	}
	hash, err := e2ee.RoomKeyEpochTransitionHash(actorUserID, transitionID, previousEpoch, previousEpoch+1, recipients)
	if err != nil {
		t.Fatalf("build transition signing hash: %v", err)
	}
	signature := ed25519.Sign(privateKey, e2ee.RoomKeyEpochTransitionSigningMessage(hash))
	transition["signature"] = base64.RawURLEncoding.EncodeToString(signature)
}

func createTransitionTestMCPKey(t *testing.T, srv *Server, ownerID, keyID string) {
	t.Helper()
	keyHash := sha256.Sum256([]byte(keyID))
	if err := srv.store.CreateMCPAPIKey(store.MCPAPIKey{
		KeyID:       keyID,
		OwnerUserID: ownerID,
		Name:        "epoch-transition-test",
		KeyPrefix:   "hcmcp_epoch",
		KeyHash:     hex.EncodeToString(keyHash[:]),
		Scopes:      []string{"chat:read"},
		E2EEPubkey:  bytes.Repeat([]byte{0x42}, 32),
		CreatedBy:   ownerID,
		CreatedAt:   time.Now().Unix(),
	}); err != nil {
		t.Fatalf("create test MCP key: %v", err)
	}
}

func TestRoomKeyEpochTransitionCommitsEveryRecipientAtomically(t *testing.T) {
	srv, h := newTestServer(t, 10)
	adminToken, admin, adminPrivateKey := createTransitionTestAdmin(t, srv, "epoch-admin")
	_ = createTestSession(t, srv, "epoch-member", "member")
	member, err := srv.store.GetUserByUsername("epoch-member")
	if err != nil {
		t.Fatal(err)
	}
	_ = createTestSession(t, srv, "epoch-disabled-member", "member")
	disabledMember, err := srv.store.GetUserByUsername("epoch-disabled-member")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET disabled = 1 WHERE user_id = ?`, disabledMember.UserID); err != nil {
		t.Fatal(err)
	}
	_, memberMLKEMPub, err := e2ee.GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET pqc_kem_pubkey = ? WHERE user_id = ?`, memberMLKEMPub, member.UserID); err != nil {
		t.Fatal(err)
	}
	memberRoomKey := bytes.Repeat([]byte{0x71}, 32)
	memberHybridEnvelope := sealTransitionTestEnvelope(t, memberRoomKey, member.IdentityPubkey, memberMLKEMPub, 2, "user", member.UserID)
	const mcpKeyID = "epoch-transition-mcp-key"
	createTransitionTestMCPKey(t, srv, admin.UserID, mcpKeyID)
	adminEpoch2 := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x72}, 32), admin.IdentityPubkey, nil, 2, "user", admin.UserID)
	mcpPublicKey := bytes.Repeat([]byte{0x42}, 32)
	mcpEpoch2 := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x73}, 32), mcpPublicKey, nil, 2, "mcp", mcpKeyID)
	const oldRevokedMCPKeyID = "epoch-transition-old-revoked-mcp-key"
	revokedAt := time.Now().Unix()
	if err := srv.store.CreateMCPAPIKey(store.MCPAPIKey{
		KeyID: oldRevokedMCPKeyID, OwnerUserID: admin.UserID, Name: "old-revoked", KeyPrefix: "hcmcp_old",
		KeyHash: strings.Repeat("b", 64), Scopes: []string{"chat:read"}, E2EEPubkey: bytes.Repeat([]byte{0x43}, 32),
		CreatedBy: admin.UserID, CreatedAt: revokedAt, RevokedAt: &revokedAt,
	}); err != nil {
		t.Fatal(err)
	}

	memberEpochOne := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x70}, 32), member.IdentityPubkey, memberMLKEMPub, 1, "user", member.UserID)
	body := map[string]any{
		"keys": []map[string]any{
			{"epoch": 1, "user_id": member.UserID, "encrypted_room_key": memberEpochOne},
			{"epoch": 2, "user_id": admin.UserID, "encrypted_room_key": adminEpoch2},
			{"epoch": 2, "user_id": member.UserID, "encrypted_room_key": memberHybridEnvelope},
		},
		"transition": map[string]any{
			"id":             uuid.NewString(),
			"previous_epoch": 1,
			"mcp_keys": []map[string]any{{
				"key_id":             mcpKeyID,
				"encrypted_room_key": mcpEpoch2,
			}},
		},
	}
	memberClassicDowngrade := sealTransitionTestEnvelope(t, memberRoomKey, member.IdentityPubkey, nil, 2, "user", member.UserID)
	downgrade := map[string]any{
		"keys": []map[string]any{
			{"epoch": 2, "user_id": admin.UserID, "encrypted_room_key": adminEpoch2},
			{"epoch": 2, "user_id": member.UserID, "encrypted_room_key": memberClassicDowngrade},
		},
		"transition": map[string]any{
			"id": uuid.NewString(), "previous_epoch": 1,
			"mcp_keys": []map[string]any{{"key_id": mcpKeyID, "encrypted_room_key": mcpEpoch2}},
		},
	}
	signTransitionTestBody(t, admin.UserID, adminPrivateKey, downgrade)
	downgradeResponse := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, downgrade)
	if downgradeResponse.Code != http.StatusConflict {
		t.Fatalf("PQC recipient downgrade status=%d, want 409: %s", downgradeResponse.Code, downgradeResponse.Body.String())
	}

	partialUsers := map[string]any{
		"keys": []map[string]any{
			{"epoch": 2, "user_id": admin.UserID, "encrypted_room_key": adminEpoch2},
		},
		"transition": map[string]any{
			"id": uuid.NewString(), "previous_epoch": 1,
			"mcp_keys": []map[string]any{{"key_id": mcpKeyID, "encrypted_room_key": mcpEpoch2}},
		},
	}
	signTransitionTestBody(t, admin.UserID, adminPrivateKey, partialUsers)
	partialResponse := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, partialUsers)
	if partialResponse.Code != http.StatusConflict {
		t.Fatalf("partial user recipient set status=%d, want 409: %s", partialResponse.Code, partialResponse.Body.String())
	}
	partialMCP := map[string]any{
		"keys":       body["keys"],
		"transition": map[string]any{"id": uuid.NewString(), "previous_epoch": 1, "mcp_keys": []map[string]any{}},
	}
	signTransitionTestBody(t, admin.UserID, adminPrivateKey, partialMCP)
	partialMCPResponse := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, partialMCP)
	if partialMCPResponse.Code != http.StatusConflict {
		t.Fatalf("partial MCP recipient set status=%d, want 409: %s", partialMCPResponse.Code, partialMCPResponse.Body.String())
	}
	if keys, err := srv.store.GetRoomKeysForUser(admin.UserID); err != nil || len(keys) != 0 {
		t.Fatalf("partial transition wrote user grants: %+v, err=%v", keys, err)
	}

	signTransitionTestBody(t, admin.UserID, adminPrivateKey, body)
	unsignedBody := map[string]any{
		"keys": body["keys"],
		"transition": map[string]any{
			"id":             body["transition"].(map[string]any)["id"],
			"previous_epoch": 1,
			"mcp_keys":       body["transition"].(map[string]any)["mcp_keys"],
		},
	}
	unsignedResponse := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, unsignedBody)
	if unsignedResponse.Code != http.StatusBadRequest {
		t.Fatalf("unsigned transition status=%d, want 400: %s", unsignedResponse.Code, unsignedResponse.Body.String())
	}
	tamperedKeys := append([]map[string]any(nil), body["keys"].([]map[string]any)...)
	tamperedKeys[0] = map[string]any{
		"epoch": 1, "user_id": member.UserID,
		"encrypted_room_key": sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x7f}, 32), member.IdentityPubkey, memberMLKEMPub, 1, "user", member.UserID),
	}
	tamperedBody := map[string]any{"keys": tamperedKeys, "transition": body["transition"]}
	tamperedResponse := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, tamperedBody)
	if tamperedResponse.Code != http.StatusConflict {
		t.Fatalf("tampered historical envelope status=%d, want 409: %s", tamperedResponse.Code, tamperedResponse.Body.String())
	}
	response := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, body)
	if response.Code != http.StatusOK {
		t.Fatalf("transition status=%d, want 200: %s", response.Code, response.Body.String())
	}

	adminKeys, err := srv.store.GetRoomKeysForUser(admin.UserID)
	if err != nil || len(adminKeys) != 1 || adminKeys[0].Epoch != 2 {
		t.Fatalf("admin transition grant = %+v, err=%v", adminKeys, err)
	}
	memberKeys, err := srv.store.GetRoomKeysForUser(member.UserID)
	if err != nil || len(memberKeys) != 2 || memberKeys[0].Epoch != 1 || memberKeys[1].Epoch != 2 {
		t.Fatalf("member historical+transition grants = %+v, err=%v", memberKeys, err)
	}
	mcpKeys, err := srv.store.GetMCPKeyRoomKeys(mcpKeyID)
	if err != nil || len(mcpKeys) != 1 || mcpKeys[0].Epoch != 2 {
		t.Fatalf("MCP transition grant = %+v, err=%v", mcpKeys, err)
	}
	proofs, err := srv.store.ListRoomKeyEpochCommitProofs()
	if err != nil || len(proofs) != 1 || proofs[0].Epoch != 2 || len(proofs[0].Recipients) != 4 {
		t.Fatalf("stored epoch proof = %+v, err=%v; want one proof with 4 signed recipients", proofs, err)
	}
	proofRecipients := make([]e2ee.RoomKeyTransitionRecipientProof, 0, len(proofs[0].Recipients))
	for _, recipient := range proofs[0].Recipients {
		proofRecipients = append(proofRecipients, e2ee.RoomKeyTransitionRecipientProof{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EnvelopeHash: recipient.EnvelopeHash,
		})
	}
	proofHash, err := e2ee.RoomKeyEpochTransitionHashFromProof(proofs[0].ActorUserID, proofs[0].TransitionID, proofs[0].PreviousEpoch, proofs[0].Epoch, proofRecipients)
	if err != nil || hex.EncodeToString(proofHash[:]) != proofs[0].TransitionHash {
		t.Fatalf("stored epoch proof hash mismatch: proof=%+v hash=%x err=%v", proofs[0], proofHash, err)
	}
	if err := e2ee.VerifyRoomKeyEpochTransitionSignature(proofs[0].ActorAuthPubkey, proofHash, proofs[0].Signature); err != nil {
		t.Fatalf("stored epoch proof signature does not verify: %v", err)
	}
	proofResponse := doJSON(t, h, http.MethodGet, "/api/room/keys", adminToken, nil)
	if proofResponse.Code != http.StatusOK {
		t.Fatalf("GET room keys status=%d, want 200: %s", proofResponse.Code, proofResponse.Body.String())
	}
	var proofPayload struct {
		EpochCommits []struct {
			Epoch           int    `json:"epoch"`
			TransitionID    string `json:"transition_id"`
			PreviousEpoch   int    `json:"previous_epoch"`
			ActorUserID     string `json:"actor_user_id"`
			TransitionHash  string `json:"transition_hash"`
			Signature       string `json:"signature"`
			ActorAuthPubkey string `json:"actor_auth_pubkey"`
			Recipients      []struct {
				Epoch         int    `json:"epoch"`
				RecipientType string `json:"recipient_type"`
				RecipientID   string `json:"recipient_id"`
				EnvelopeHash  string `json:"envelope_hash"`
			} `json:"recipients"`
		} `json:"epoch_commits"`
	}
	if err := json.Unmarshal(proofResponse.Body.Bytes(), &proofPayload); err != nil || len(proofPayload.EpochCommits) != 1 {
		t.Fatalf("decode GET room key proof: proofs=%+v err=%v body=%s", proofPayload.EpochCommits, err, proofResponse.Body.String())
	}
	apiProof := proofPayload.EpochCommits[0]
	apiRecipients := make([]e2ee.RoomKeyTransitionRecipientProof, 0, len(apiProof.Recipients))
	for _, recipient := range apiProof.Recipients {
		apiRecipients = append(apiRecipients, e2ee.RoomKeyTransitionRecipientProof{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EnvelopeHash: recipient.EnvelopeHash,
		})
	}
	apiHash, err := e2ee.RoomKeyEpochTransitionHashFromProof(apiProof.ActorUserID, apiProof.TransitionID, apiProof.PreviousEpoch, apiProof.Epoch, apiRecipients)
	if err != nil || hex.EncodeToString(apiHash[:]) != apiProof.TransitionHash {
		t.Fatalf("GET room key proof transcript mismatch: hash=%x proof=%+v err=%v", apiHash, apiProof, err)
	}
	apiSignature, err := base64.RawURLEncoding.DecodeString(apiProof.Signature)
	if err != nil {
		t.Fatal(err)
	}
	apiPublicKey, err := base64.RawURLEncoding.DecodeString(apiProof.ActorAuthPubkey)
	if err != nil {
		t.Fatal(err)
	}
	if err := e2ee.VerifyRoomKeyEpochTransitionSignature(apiPublicKey, apiHash, apiSignature); err != nil {
		t.Fatalf("GET room key proof signature does not verify: %v", err)
	}
	membersResponse := doJSON(t, h, http.MethodGet, "/api/room/members", adminToken, nil)
	if membersResponse.Code != http.StatusOK || !strings.Contains(membersResponse.Body.String(), "auth_pubkey") {
		t.Fatalf("member directory omitted public auth keys needed for proof verification: status=%d body=%s", membersResponse.Code, membersResponse.Body.String())
	}

	// An exact retry after a lost HTTP response must be idempotent.
	retry := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, body)
	if retry.Code != http.StatusOK {
		t.Fatalf("exact transition retry status=%d, want 200: %s", retry.Code, retry.Body.String())
	}
	bodyWithNewID := map[string]any{
		"keys": body["keys"],
		"transition": map[string]any{
			"id": uuid.NewString(), "previous_epoch": 1,
			"mcp_keys": []map[string]any{{"key_id": mcpKeyID, "encrypted_room_key": mcpEpoch2}},
		},
	}
	signTransitionTestBody(t, admin.UserID, adminPrivateKey, bodyWithNewID)
	newIDRetry := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, bodyWithNewID)
	if newIDRetry.Code != http.StatusOK {
		t.Fatalf("same committed payload with a new request id status=%d, want 200: %s", newIDRetry.Code, newIDRetry.Body.String())
	}

	// Reusing the committed epoch with different key material must fail closed.
	adminConflictingEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x74}, 32), admin.IdentityPubkey, nil, 2, "user", admin.UserID)
	conflicting := map[string]any{
		"keys": []map[string]any{
			{"epoch": 2, "user_id": admin.UserID, "encrypted_room_key": adminConflictingEnvelope},
			{"epoch": 2, "user_id": member.UserID, "encrypted_room_key": memberHybridEnvelope},
		},
		"transition": map[string]any{
			"id":             body["transition"].(map[string]any)["id"],
			"previous_epoch": 1,
			"mcp_keys": []map[string]any{{
				"key_id":             mcpKeyID,
				"encrypted_room_key": mcpEpoch2,
			}},
		},
	}
	signTransitionTestBody(t, admin.UserID, adminPrivateKey, conflicting)
	conflict := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, conflicting)
	if conflict.Code != http.StatusConflict {
		t.Fatalf("conflicting transition status=%d, want 409: %s", conflict.Code, conflict.Body.String())
	}

	// A user created after the transition may receive its historical epochs.
	_ = createTestSession(t, srv, "epoch-late-member", "member")
	lateMember, err := srv.store.GetUserByUsername("epoch-late-member")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET created_at = (SELECT created_at - 1 FROM room_key_epoch_commits WHERE epoch = 2) WHERE user_id = ?`, lateMember.UserID); err != nil {
		t.Fatal(err)
	}
	lateMemberEpochOne := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x81}, 32), lateMember.IdentityPubkey, nil, 1, "user", lateMember.UserID)
	lateMemberEpochTwo := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x82}, 32), lateMember.IdentityPubkey, nil, 2, "user", lateMember.UserID)
	historyGrant := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, map[string]any{
		"keys": []map[string]any{
			{"epoch": 1, "user_id": lateMember.UserID, "encrypted_room_key": lateMemberEpochOne},
			{"epoch": 2, "user_id": lateMember.UserID, "encrypted_room_key": lateMemberEpochTwo},
		},
	})
	if historyGrant.Code != http.StatusOK {
		t.Fatalf("new member historical grant status=%d, want 200: %s", historyGrant.Code, historyGrant.Body.String())
	}

	// A late joiner that has registered ML-KEM receives hybrid envelopes for
	// every historical epoch; the server rejects a classic downgrade.
	_ = createTestSession(t, srv, "epoch-late-pqc-member", "member")
	latePQC, err := srv.store.GetUserByUsername("epoch-late-pqc-member")
	if err != nil {
		t.Fatal(err)
	}
	_, lateMLKEMPub, err := e2ee.GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET pqc_kem_pubkey = ? WHERE user_id = ?`, lateMLKEMPub, latePQC.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET created_at = (SELECT created_at - 1 FROM room_key_epoch_commits WHERE epoch = 2) WHERE user_id = ?`, latePQC.UserID); err != nil {
		t.Fatal(err)
	}
	lateEpochOne := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x11}, 32), latePQC.IdentityPubkey, lateMLKEMPub, 1, "user", latePQC.UserID)
	lateEpochTwo := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x22}, 32), latePQC.IdentityPubkey, lateMLKEMPub, 2, "user", latePQC.UserID)
	latePQCGrant := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, map[string]any{
		"keys": []map[string]any{
			{"epoch": 1, "user_id": latePQC.UserID, "encrypted_room_key": lateEpochOne},
			{"epoch": 2, "user_id": latePQC.UserID, "encrypted_room_key": lateEpochTwo},
		},
	})
	if latePQCGrant.Code != http.StatusOK {
		t.Fatalf("new PQC member historical grant status=%d, want 200: %s", latePQCGrant.Code, latePQCGrant.Body.String())
	}
	latePQCClassic := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x22}, 32), latePQC.IdentityPubkey, nil, 2, "user", latePQC.UserID)
	latePQCDowngrade := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, map[string]any{
		"keys": []map[string]any{{"epoch": 2, "user_id": latePQC.UserID, "encrypted_room_key": latePQCClassic}},
	})
	if latePQCDowngrade.Code != http.StatusConflict {
		t.Fatalf("historical PQC downgrade status=%d, want 409: %s", latePQCDowngrade.Code, latePQCDowngrade.Body.String())
	}

	// A pre-existing account that was disabled during the snapshot cannot be
	// retroactively classified as a late joiner by changing its wall-clock time.
	if _, err := srv.store.DB.Exec(`UPDATE users SET disabled = 0, created_at = (SELECT created_at + 10 FROM room_key_epoch_commits WHERE epoch = 2) WHERE user_id = ?`, disabledMember.UserID); err != nil {
		t.Fatal(err)
	}
	disabledMemberEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x91}, 32), disabledMember.IdentityPubkey, nil, 2, "user", disabledMember.UserID)
	oldUserGrant := srv.store.SaveHistoricalRoomKeys(admin.UserID, []store.RoomKey{{
		Epoch: 2, UserID: disabledMember.UserID, EncryptedRoomKey: disabledMemberEnvelope, GrantedBy: admin.UserID, CreatedAt: time.Now().Unix(),
	}})
	if !errors.Is(oldUserGrant, store.ErrConflict) {
		t.Fatalf("pre-existing user historical grant error=%v, want conflict", oldUserGrant)
	}

	// The same monotonic sequence rule applies to MCP credentials, even if
	// their Unix-second timestamps are moved forward or backward.
	if _, err := srv.store.DB.Exec(`UPDATE mcp_api_keys SET revoked_at = NULL, created_at = (SELECT created_at + 10 FROM room_key_epoch_commits WHERE epoch = 2) WHERE key_id = ?`, oldRevokedMCPKeyID); err != nil {
		t.Fatal(err)
	}
	oldMCPEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x92}, 32), bytes.Repeat([]byte{0x43}, 32), nil, 2, "mcp", oldRevokedMCPKeyID)
	oldMCPGrant := srv.store.SaveHistoricalMCPKeyRoomKeys(admin.UserID, oldRevokedMCPKeyID, []store.RoomKey{{
		Epoch: 2, EncryptedRoomKey: oldMCPEnvelope, GrantedBy: admin.UserID, CreatedAt: time.Now().Unix(),
	}})
	if !errors.Is(oldMCPGrant, store.ErrConflict) {
		t.Fatalf("pre-existing MCP credential historical grant error=%v, want conflict", oldMCPGrant)
	}
	const lateMCPKeyID = "epoch-transition-late-mcp-key"
	createTransitionTestMCPKey(t, srv, admin.UserID, lateMCPKeyID)
	if _, err := srv.store.DB.Exec(`UPDATE mcp_api_keys SET created_at = (SELECT created_at - 10 FROM room_key_epoch_commits WHERE epoch = 2) WHERE key_id = ?`, lateMCPKeyID); err != nil {
		t.Fatal(err)
	}
	lateMCPEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x93}, 32), mcpPublicKey, nil, 2, "mcp", lateMCPKeyID)
	lateMCPGrant := srv.store.SaveHistoricalMCPKeyRoomKeys(admin.UserID, lateMCPKeyID, []store.RoomKey{{
		Epoch: 2, EncryptedRoomKey: lateMCPEnvelope, GrantedBy: admin.UserID, CreatedAt: time.Now().Unix(),
	}})
	if lateMCPGrant != nil {
		t.Fatalf("new MCP credential historical grant error=%v, want success", lateMCPGrant)
	}

	// Recipient sequence numbers, not second-resolution timestamps, determine
	// whether a user created in the same Unix second is a late joiner.
	_ = createTestSession(t, srv, "epoch-same-second-member", "member")
	sameSecondMember, err := srv.store.GetUserByUsername("epoch-same-second-member")
	if err != nil {
		t.Fatal(err)
	}
	var commitAt int64
	if err := srv.store.DB.QueryRow(`SELECT created_at FROM room_key_epoch_commits WHERE epoch = 2`).Scan(&commitAt); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET created_at = ? WHERE user_id = ?`, commitAt, sameSecondMember.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE room_key_recipient_sequence SET created_at = ? WHERE recipient_type = 'user' AND recipient_id = ?`, commitAt, sameSecondMember.UserID); err != nil {
		t.Fatal(err)
	}
	sameSecondEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x94}, 32), sameSecondMember.IdentityPubkey, nil, 2, "user", sameSecondMember.UserID)
	sameSecondGrant := srv.store.SaveHistoricalRoomKeys(admin.UserID, []store.RoomKey{{
		Epoch: 2, UserID: sameSecondMember.UserID, EncryptedRoomKey: sameSecondEnvelope, GrantedBy: admin.UserID, CreatedAt: time.Now().Unix(),
	}})
	if sameSecondGrant != nil {
		t.Fatalf("same-second late user historical grant failed: %v", sameSecondGrant)
	}

	const sameSecondMCPKeyID = "epoch-same-second-mcp-key"
	createTransitionTestMCPKey(t, srv, admin.UserID, sameSecondMCPKeyID)
	if _, err := srv.store.DB.Exec(`UPDATE mcp_api_keys SET created_at = ? WHERE key_id = ?`, commitAt, sameSecondMCPKeyID); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE room_key_recipient_sequence SET created_at = ? WHERE recipient_type = 'mcp' AND recipient_id = ?`, commitAt, sameSecondMCPKeyID); err != nil {
		t.Fatal(err)
	}
	sameSecondMCPEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0x95}, 32), mcpPublicKey, nil, 2, "mcp", sameSecondMCPKeyID)
	if err := srv.store.SaveHistoricalMCPKeyRoomKeys(admin.UserID, sameSecondMCPKeyID, []store.RoomKey{{
		Epoch: 2, UserID: sameSecondMCPKeyID, EncryptedRoomKey: sameSecondMCPEnvelope, GrantedBy: admin.UserID, CreatedAt: time.Now().Unix(),
	}}); err != nil {
		t.Fatalf("same-second late MCP key historical grant failed: %v", err)
	}

	// An expected recipient missing from a committed epoch is corruption, not
	// an invitation to silently install a different envelope.
	if _, err := srv.store.DB.Exec(`DELETE FROM room_keys WHERE epoch = 2 AND user_id = ?`, member.UserID); err != nil {
		t.Fatal(err)
	}
	missingExpected := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, map[string]any{
		"keys": []map[string]any{{"epoch": 2, "user_id": member.UserID, "encrypted_room_key": memberHybridEnvelope}},
	})
	if missingExpected.Code != http.StatusConflict {
		t.Fatalf("missing expected committed recipient status=%d, want 409: %s", missingExpected.Code, missingExpected.Body.String())
	}
	corruptRetry := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, body)
	if corruptRetry.Code != http.StatusConflict {
		t.Fatalf("retry after deleting a committed recipient status=%d, want 409: %s", corruptRetry.Code, corruptRetry.Body.String())
	}

	// A request authenticated before an admin demotion must not retain grant authority.
	if _, err := srv.store.DB.Exec(`UPDATE users SET role = 'member' WHERE user_id = ?`, admin.UserID); err != nil {
		t.Fatal(err)
	}
	staleAdminGrant := srv.store.SaveHistoricalRoomKeys(admin.UserID, []store.RoomKey{{
		Epoch: 1, UserID: lateMember.UserID, EncryptedRoomKey: lateMemberEpochOne, GrantedBy: admin.UserID, CreatedAt: time.Now().Unix(),
	}})
	if !errors.Is(staleAdminGrant, store.ErrConflict) {
		t.Fatalf("demoted admin historical grant error=%v, want conflict", staleAdminGrant)
	}
}

func TestRoomKeyEpochTransitionRollsBackAllRecipientsOnFailure(t *testing.T) {
	srv, h := newTestServer(t, 10)
	adminToken, admin, adminPrivateKey := createTransitionTestAdmin(t, srv, "epoch-rollback-admin")
	_ = createTestSession(t, srv, "epoch-rollback-member", "member")
	member, err := srv.store.GetUserByUsername("epoch-rollback-member")
	if err != nil {
		t.Fatal(err)
	}
	const mcpKeyID = "epoch-rollback-mcp-key"
	createTransitionTestMCPKey(t, srv, admin.UserID, mcpKeyID)
	if _, err := srv.store.DB.Exec(`CREATE TRIGGER fail_epoch_mcp_grant BEFORE INSERT ON mcp_key_room_keys BEGIN SELECT RAISE(ABORT, 'injected transition failure'); END`); err != nil {
		t.Fatalf("create failure trigger: %v", err)
	}

	adminEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0xa1}, 32), admin.IdentityPubkey, nil, 2, "user", admin.UserID)
	memberEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0xa2}, 32), member.IdentityPubkey, nil, 2, "user", member.UserID)
	mcpEnvelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{0xa3}, 32), bytes.Repeat([]byte{0x42}, 32), nil, 2, "mcp", mcpKeyID)
	body := map[string]any{
		"keys": []map[string]any{
			{"epoch": 2, "user_id": admin.UserID, "encrypted_room_key": adminEnvelope},
			{"epoch": 2, "user_id": member.UserID, "encrypted_room_key": memberEnvelope},
		},
		"transition": map[string]any{
			"id":             uuid.NewString(),
			"previous_epoch": 1,
			"mcp_keys": []map[string]any{{
				"key_id":             mcpKeyID,
				"encrypted_room_key": mcpEnvelope,
			}},
		},
	}
	signTransitionTestBody(t, admin.UserID, adminPrivateKey, body)
	response := doJSON(t, h, http.MethodPost, "/api/room/keys", adminToken, body)
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("injected transition failure status=%d, want 500: %s", response.Code, response.Body.String())
	}
	for _, userID := range []string{admin.UserID, member.UserID} {
		keys, err := srv.store.GetRoomKeysForUser(userID)
		if err != nil || len(keys) != 0 {
			t.Fatalf("partial user grant after rollback for %s: %+v, err=%v", userID, keys, err)
		}
	}
	mcpKeys, err := srv.store.GetMCPKeyRoomKeys(mcpKeyID)
	if err != nil || len(mcpKeys) != 0 {
		t.Fatalf("partial MCP grant after rollback: %+v, err=%v", mcpKeys, err)
	}
	var commits int
	if err := srv.store.DB.QueryRow(`SELECT COUNT(*) FROM room_key_epoch_commits`).Scan(&commits); err != nil || commits != 0 {
		t.Fatalf("partial epoch commit after rollback: count=%d, err=%v", commits, err)
	}
}

func TestRoomKeyEpochTransitionSerializesCompetingAdmins(t *testing.T) {
	srv, h := newTestServer(t, 10)
	adminOneToken, adminOne, adminOnePrivateKey := createTransitionTestAdmin(t, srv, "epoch-race-admin-one")
	adminTwoToken, adminTwo, adminTwoPrivateKey := createTransitionTestAdmin(t, srv, "epoch-race-admin-two")
	_ = createTestSession(t, srv, "epoch-race-member", "member")
	member, err := srv.store.GetUserByUsername("epoch-race-member")
	if err != nil {
		t.Fatal(err)
	}
	users := []store.User{adminOne, adminTwo, member}
	buildBody := func(keyByte byte, actor store.User, privateKey ed25519.PrivateKey) map[string]any {
		keys := make([]map[string]any, 0, len(users))
		for _, user := range users {
			envelope := sealTransitionTestEnvelope(t, bytes.Repeat([]byte{keyByte}, 32), user.IdentityPubkey, nil, 2, "user", user.UserID)
			keys = append(keys, map[string]any{"epoch": 2, "user_id": user.UserID, "encrypted_room_key": envelope})
		}
		body := map[string]any{
			"keys":       keys,
			"transition": map[string]any{"id": uuid.NewString(), "previous_epoch": 1, "mcp_keys": []map[string]any{}},
		}
		signTransitionTestBody(t, actor.UserID, privateKey, body)
		return body
	}
	responses := make(chan int, 2)
	var wg sync.WaitGroup
	for _, attempt := range []struct {
		token string
		body  map[string]any
	}{
		{token: adminOneToken, body: buildBody(0xb1, adminOne, adminOnePrivateKey)},
		{token: adminTwoToken, body: buildBody(0xb2, adminTwo, adminTwoPrivateKey)},
	} {
		attempt := attempt
		wg.Add(1)
		go func() {
			defer wg.Done()
			responses <- doJSON(t, h, http.MethodPost, "/api/room/keys", attempt.token, attempt.body).Code
		}()
	}
	wg.Wait()
	close(responses)
	var successes, conflicts int
	for status := range responses {
		switch status {
		case http.StatusOK:
			successes++
		case http.StatusConflict:
			conflicts++
		default:
			t.Fatalf("unexpected competing transition status %d", status)
		}
	}
	if successes != 1 || conflicts != 1 {
		t.Fatalf("competing transitions: successes=%d conflicts=%d, want 1/1", successes, conflicts)
	}
	for _, user := range users {
		keys, err := srv.store.GetRoomKeysForUser(user.UserID)
		if err != nil || len(keys) != 1 || keys[0].Epoch != 2 {
			t.Fatalf("committed grants for %s = %+v, err=%v", user.UserID, keys, err)
		}
		context := e2ee.RoomKeyContext{RoomScope: e2ee.GlobalRoomScope, Epoch: 2, RecipientType: "user", RecipientID: user.UserID}
		if err := e2ee.ValidateRoomKeyEnvelopeV3ForContext(keys[0].EncryptedRoomKey, context); err != nil {
			t.Fatalf("committed v3 envelope for %s has invalid recipient context: %v", user.UserID, err)
		}
	}
	var commits int
	if err := srv.store.DB.QueryRow(`SELECT COUNT(*) FROM room_key_epoch_commits WHERE epoch = 2`).Scan(&commits); err != nil || commits != 1 {
		t.Fatalf("committed epoch ledger count=%d err=%v, want exactly one", commits, err)
	}
}

func TestPQCRegistrationIsImmutableAndReadable(t *testing.T) {
	srv, h := newTestServer(t, 10)
	token := createTestSession(t, srv, "pqc-registration-admin", "admin")

	before := doJSON(t, h, http.MethodGet, "/api/users/me/pqc-key", token, nil)
	if before.Code != http.StatusOK {
		t.Fatalf("initial PQC status=%d, want 200: %s", before.Code, before.Body.String())
	}
	var initial struct {
		Registered    bool   `json:"registered"`
		PublicKey     string `json:"pqc_kem_pubkey"`
		BundleHash    string `json:"enc_key_bundle_sha256"`
		BundleVersion int    `json:"bundle_version"`
	}
	if err := json.Unmarshal(before.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if initial.Registered || initial.PublicKey != "" || len(initial.BundleHash) != 64 || initial.BundleVersion != 1 {
		t.Fatalf("unexpected initial PQC registration state: %+v", initial)
	}

	_, firstPublic, err := e2ee.GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	firstEncoded := base64.RawURLEncoding.EncodeToString(firstPublic)
	if _, err := srv.store.DB.Exec(`CREATE TRIGGER fail_pqc_bundle_update BEFORE UPDATE OF pqc_kem_pubkey ON users BEGIN SELECT RAISE(ABORT, 'injected atomic PQC registration failure'); END`); err != nil {
		t.Fatal(err)
	}
	failedAtomic := doJSON(t, h, http.MethodPut, "/api/users/me/pqc-key", token, map[string]any{
		"pqc_kem_pubkey": firstEncoded, "enc_key_bundle": `{"n":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","c":"AAAAAAAAAAAAAAAAAAAAAA"}`, "bundle_version": 2,
	})
	if failedAtomic.Code != http.StatusInternalServerError {
		t.Fatalf("injected atomic PQC registration status=%d, want 500: %s", failedAtomic.Code, failedAtomic.Body.String())
	}
	beforeUser, err := srv.store.GetUserByUsername("pqc-registration-admin")
	if err != nil {
		t.Fatal(err)
	}
	beforePublicKey, err := srv.store.GetUserPQCKEMPubkey(beforeUser.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if len(beforePublicKey) != 0 || beforeUser.EncKeyBundle == `{"n":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","c":"AAAAAAAAAAAAAAAAAAAAAA"}` {
		t.Fatalf("partial PQC registration committed: pubkey=%d bundle=%q", len(beforePublicKey), beforeUser.EncKeyBundle)
	}
	if _, err := srv.store.DB.Exec(`DROP TRIGGER fail_pqc_bundle_update`); err != nil {
		t.Fatal(err)
	}
	first := doJSON(t, h, http.MethodPut, "/api/users/me/pqc-key", token, map[string]any{"pqc_kem_pubkey": firstEncoded, "enc_key_bundle": `{"n":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","c":"AAAAAAAAAAAAAAAAAAAAAA"}`, "bundle_version": 2})
	if first.Code != http.StatusOK {
		t.Fatalf("initial PQC registration status=%d, want 200: %s", first.Code, first.Body.String())
	}
	idempotent := doJSON(t, h, http.MethodPut, "/api/users/me/pqc-key", token, map[string]any{"pqc_kem_pubkey": firstEncoded, "enc_key_bundle": `{"n":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","c":"AAAAAAAAAAAAAAAAAAAAAA"}`, "bundle_version": 2})
	if idempotent.Code != http.StatusOK {
		t.Fatalf("same-key PQC retry status=%d, want 200: %s", idempotent.Code, idempotent.Body.String())
	}
	bundleReplacement := doJSON(t, h, http.MethodPut, "/api/users/me/pqc-key", token, map[string]any{"pqc_kem_pubkey": firstEncoded, "enc_key_bundle": `{"n":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","c":"AAAAAAAAAAAAAAAAAAAAAA"}`, "bundle_version": 2})
	if bundleReplacement.Code != http.StatusConflict {
		t.Fatalf("same-public-key bundle replacement status=%d, want 409: %s", bundleReplacement.Code, bundleReplacement.Body.String())
	}

	_, secondPublic, err := e2ee.GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	conflict := doJSON(t, h, http.MethodPut, "/api/users/me/pqc-key", token, map[string]any{
		"pqc_kem_pubkey": base64.RawURLEncoding.EncodeToString(secondPublic),
		"enc_key_bundle": `{"n":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","c":"AAAAAAAAAAAAAAAAAAAAAA"}`,
		"bundle_version": 2,
	})
	if conflict.Code != http.StatusConflict {
		t.Fatalf("PQC key replacement status=%d, want 409: %s", conflict.Code, conflict.Body.String())
	}

	after := doJSON(t, h, http.MethodGet, "/api/users/me/pqc-key", token, nil)
	if after.Code != http.StatusOK {
		t.Fatalf("final PQC status=%d, want 200: %s", after.Code, after.Body.String())
	}
	if err := json.Unmarshal(after.Body.Bytes(), &initial); err != nil {
		t.Fatal(err)
	}
	if !initial.Registered || initial.PublicKey != firstEncoded {
		t.Fatalf("PQC public key changed after rejected replacement: %+v", initial)
	}
	storedUser, err := srv.store.GetUserByUsername("pqc-registration-admin")
	if err != nil {
		t.Fatal(err)
	}
	if storedUser.EncKeyBundle != `{"n":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","c":"AAAAAAAAAAAAAAAAAAAAAA"}` || storedUser.BundleVersion != 2 {
		t.Fatalf("encrypted bundle changed after rejected replacement: version=%d bundle=%q", storedUser.BundleVersion, storedUser.EncKeyBundle)
	}
	bundleDigest := sha256.Sum256([]byte(storedUser.EncKeyBundle))
	if initial.BundleHash != hex.EncodeToString(bundleDigest[:]) || initial.BundleVersion != storedUser.BundleVersion {
		t.Fatalf("PQC status does not identify the committed encrypted bundle: status=%+v storedVersion=%d", initial, storedUser.BundleVersion)
	}
}
