package store

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"hypercord/server/internal/e2ee"
)

func createGrantBatchTestUser(t *testing.T, st *Store, userID, role string) (ed25519.PrivateKey, []byte) {
	t.Helper()
	authPublicKey, authPrivateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivateKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPublicKey := identityPrivateKey.PublicKey().Bytes()
	message, err := e2ee.AccountKeyRecordMessage(userID, 1, identityPublicKey, nil)
	if err != nil {
		t.Fatal(err)
	}
	user := User{
		UserID: userID, Username: userID, Role: role, KdfSalt: "fixture-salt",
		AuthPubkey: authPublicKey, IdentityPubkey: identityPublicKey,
		KeyGeneration: 1, KeyRecordSignature: ed25519.Sign(authPrivateKey, message),
		KeyRecordSignerUserID: userID, EncKeyBundle: "fixture-bundle", BundleVersion: 2, CreatedAt: 100,
	}
	device := Device{DeviceID: userID + "-device", UserID: userID, CreatedAt: 100, LastSeenAt: 100}
	if err := st.CreateUserAndDevice(user, device, nil); err != nil {
		t.Fatal(err)
	}
	return authPrivateKey, identityPublicKey
}

func signGrantBatchForStoreTest(t *testing.T, actorUserID, batchID string, privateKey ed25519.PrivateKey, grants []RoomKeyGrant) []byte {
	t.Helper()
	recipients := make([]e2ee.RoomKeyGrantBatchRecipient, 0, len(grants))
	for _, grant := range grants {
		recipients = append(recipients, e2ee.RoomKeyGrantBatchRecipient{
			Epoch: grant.Epoch, RecipientType: grant.RecipientType,
			RecipientID: grant.RecipientID, EncryptedRoomKey: grant.EncryptedRoomKey,
		})
	}
	hash, err := e2ee.RoomKeyGrantBatchHash(actorUserID, batchID, recipients)
	if err != nil {
		t.Fatal(err)
	}
	return ed25519.Sign(privateKey, e2ee.RoomKeyGrantBatchSigningMessage(hash))
}

func sealGrantBatchTestEnvelope(t *testing.T, roomKey, publicKey []byte, epoch int, recipientType, recipientID string) string {
	t.Helper()
	envelope, err := e2ee.SealRoomKeyV3(roomKey, publicKey, nil, e2ee.RoomKeyContext{
		RoomScope: e2ee.GlobalRoomScope, Epoch: epoch, RecipientType: recipientType, RecipientID: recipientID,
	})
	if err != nil {
		t.Fatal(err)
	}
	return envelope
}

func TestSaveHistoricalRoomKeyGrantBatchIsSignedAtomicAndIdempotent(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	adminPrivateKey, _ := createGrantBatchTestUser(t, st, "grant-admin", "admin")
	_, memberPublicKey := createGrantBatchTestUser(t, st, "grant-member", "member")
	_, anchorPublicKey := createGrantBatchTestUser(t, st, "grant-epoch-anchor", "member")
	anchorEnvelope := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x20}, 32), anchorPublicKey, 2, "user", "grant-epoch-anchor")
	if _, err := st.DB.Exec(`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (2, 'grant-epoch-anchor', ?, 'grant-admin', 150)`, anchorEnvelope); err != nil {
		t.Fatal(err)
	}

	userEnvelope1 := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x31}, 32), memberPublicKey, 1, "user", "grant-member")
	userEnvelope2 := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x32}, 32), memberPublicKey, 2, "user", "grant-member")
	userGrants := []RoomKeyGrant{
		{Epoch: 1, RecipientType: "user", RecipientID: "grant-member", EncryptedRoomKey: userEnvelope1},
		{Epoch: 2, RecipientType: "user", RecipientID: "grant-member", EncryptedRoomKey: userEnvelope2},
	}
	batchID := uuid.NewString()
	signature := signGrantBatchForStoreTest(t, "grant-admin", batchID, adminPrivateKey, userGrants)
	created, err := st.SaveHistoricalRoomKeyGrantBatch("grant-admin", batchID, signature, userGrants, 200)
	if err != nil || !created {
		t.Fatalf("save signed user grant batch: created=%t err=%v", created, err)
	}

	userKeys, err := st.GetRoomKeysForUser("grant-member")
	if err != nil || len(userKeys) != 2 || userKeys[0].GrantBatchID != batchID || userKeys[1].GrantBatchID != batchID || userKeys[0].EncryptedRoomKey != userEnvelope1 || userKeys[1].EncryptedRoomKey != userEnvelope2 {
		t.Fatalf("user grant rows mismatch: keys=%+v err=%v", userKeys, err)
	}
	userProofs, err := st.ListRoomKeyGrantBatchProofsForRecipient("user", "grant-member")
	if err != nil || len(userProofs) != 1 {
		t.Fatalf("user proof lookup: proofs=%+v err=%v", userProofs, err)
	}
	userProof := userProofs[0]
	if userProof.BatchID != batchID || userProof.ActorUserID != "grant-admin" || len(userProof.Signature) != ed25519.SignatureSize || len(userProof.ActorAuthPubkey) != ed25519.PublicKeySize || len(userProof.Recipients) != 2 {
		t.Fatalf("incomplete user grant proof: %+v", userProof)
	}
	for _, recipient := range userProof.Recipients {
		if recipient.RecipientType != "user" || recipient.RecipientID != "grant-member" {
			t.Fatalf("recipient proof disclosed an unrelated recipient: %+v", recipient)
		}
	}

	// A separate MCP credential gets its own recipient-scoped proof.
	mcpPrivateKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	mcpKeyID := "grant-mcp-key"
	mcpKeyHash := sha256.Sum256([]byte("grant-mcp-key-secret"))
	if err := st.CreateMCPAPIKey(MCPAPIKey{
		KeyID: mcpKeyID, OwnerUserID: "grant-admin", Name: "grant fixture",
		KeyPrefix: "hcmcp_grant", KeyHash: base64.RawURLEncoding.EncodeToString(mcpKeyHash[:]),
		E2EEPubkey: mcpPrivateKey.PublicKey().Bytes(), CreatedBy: "grant-admin", CreatedAt: 101,
	}); err != nil {
		t.Fatal(err)
	}
	mcpEnvelope := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x42}, 32), mcpPrivateKey.PublicKey().Bytes(), 1, "mcp", mcpKeyID)
	mcpGrants := []RoomKeyGrant{{Epoch: 1, RecipientType: "mcp", RecipientID: mcpKeyID, EncryptedRoomKey: mcpEnvelope}}
	mcpBatchID := uuid.NewString()
	mcpSignature := signGrantBatchForStoreTest(t, "grant-admin", mcpBatchID, adminPrivateKey, mcpGrants)
	if created, err := st.SaveHistoricalRoomKeyGrantBatch("grant-admin", mcpBatchID, mcpSignature, mcpGrants, 201); err != nil || !created {
		t.Fatalf("save signed MCP grant batch: created=%t err=%v", created, err)
	}
	mcpKeys, err := st.GetMCPKeyRoomKeys(mcpKeyID)
	if err != nil || len(mcpKeys) != 1 || mcpKeys[0].GrantBatchID != mcpBatchID || mcpKeys[0].EncryptedRoomKey != mcpEnvelope {
		t.Fatalf("MCP grant row mismatch: keys=%+v err=%v", mcpKeys, err)
	}
	mcpProofs, err := st.ListRoomKeyGrantBatchProofsForRecipient("mcp", mcpKeyID)
	if err != nil || len(mcpProofs) != 1 || len(mcpProofs[0].Recipients) != 1 || mcpProofs[0].Recipients[0].RecipientType != "mcp" || mcpProofs[0].Recipients[0].RecipientID != mcpKeyID {
		t.Fatalf("MCP proof disclosed an unrelated recipient: proofs=%+v err=%v", mcpProofs, err)
	}

	created, err = st.SaveHistoricalRoomKeyGrantBatch("grant-admin", batchID, signature, userGrants, 202)
	if err != nil || created {
		t.Fatalf("exact retry must be idempotent: created=%t err=%v", created, err)
	}
	changedGrants := append([]RoomKeyGrant(nil), userGrants...)
	changedGrants[0].EncryptedRoomKey += "-modified"
	if _, err := st.SaveHistoricalRoomKeyGrantBatch("grant-admin", batchID, signature, changedGrants, 203); !errors.Is(err, ErrConflict) {
		t.Fatalf("batch ID replay with changed payload error=%v, want ErrConflict", err)
	}
	otherBatchID := uuid.NewString()
	otherSignature := signGrantBatchForStoreTest(t, "grant-admin", otherBatchID, adminPrivateKey, changedGrants)
	if _, err := st.SaveHistoricalRoomKeyGrantBatch("grant-admin", otherBatchID, otherSignature, changedGrants, 204); !errors.Is(err, ErrConflict) {
		t.Fatalf("second grant for immutable recipient/epoch error=%v, want ErrConflict", err)
	}

	// A batch for one recipient is atomic across epochs: a valid first entry
	// must roll back when a later envelope has the wrong context/format.
	_, secondMemberPublicKey := createGrantBatchTestUser(t, st, "grant-member-2", "member")
	secondUserEnvelope := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x53}, 32), secondMemberPublicKey, 1, "user", "grant-member-2")
	atomicGrants := []RoomKeyGrant{
		{Epoch: 1, RecipientType: "user", RecipientID: "grant-member-2", EncryptedRoomKey: secondUserEnvelope},
		{Epoch: 2, RecipientType: "user", RecipientID: "grant-member-2", EncryptedRoomKey: `{"v":3}`},
	}
	atomicBatchID := uuid.NewString()
	atomicSignature := signGrantBatchForStoreTest(t, "grant-admin", atomicBatchID, adminPrivateKey, atomicGrants)
	if _, err := st.SaveHistoricalRoomKeyGrantBatch("grant-admin", atomicBatchID, atomicSignature, atomicGrants, 205); !errors.Is(err, ErrConflict) {
		t.Fatalf("invalid same-recipient multi-epoch batch error=%v, want ErrConflict", err)
	}
	secondKeys, err := st.GetRoomKeysForUser("grant-member-2")
	if err != nil || len(secondKeys) != 0 {
		t.Fatalf("partial user grant survived rolled-back batch: keys=%+v err=%v", secondKeys, err)
	}
	if proofs, err := st.ListRoomKeyGrantBatchProofsForRecipient("user", "grant-member-2"); err != nil || len(proofs) != 0 {
		t.Fatalf("partial proof survived rolled-back batch: proofs=%+v err=%v", proofs, err)
	}

	// Invalid signatures and demoted signers cannot create new grants.
	invalidBatchID := uuid.NewString()
	invalidSignature := signGrantBatchForStoreTest(t, "grant-admin", invalidBatchID, adminPrivateKey, []RoomKeyGrant{{
		Epoch: 1, RecipientType: "user", RecipientID: "grant-member-2", EncryptedRoomKey: secondUserEnvelope,
	}})
	invalidSignature[0] ^= 0x80
	if _, err := st.SaveHistoricalRoomKeyGrantBatch("grant-admin", invalidBatchID, invalidSignature, []RoomKeyGrant{{
		Epoch: 1, RecipientType: "user", RecipientID: "grant-member-2", EncryptedRoomKey: secondUserEnvelope,
	}}, 206); !errors.Is(err, ErrConflict) {
		t.Fatalf("tampered batch signature error=%v, want ErrConflict", err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET role = 'member' WHERE user_id = 'grant-admin'`); err != nil {
		t.Fatal(err)
	}
	demotedBatchID := uuid.NewString()
	demotedGrants := []RoomKeyGrant{{Epoch: 1, RecipientType: "user", RecipientID: "grant-member-2", EncryptedRoomKey: secondUserEnvelope}}
	demotedSignature := signGrantBatchForStoreTest(t, "grant-admin", demotedBatchID, adminPrivateKey, demotedGrants)
	if _, err := st.SaveHistoricalRoomKeyGrantBatch("grant-admin", demotedBatchID, demotedSignature, demotedGrants, 207); !errors.Is(err, ErrConflict) {
		t.Fatalf("demoted admin grant error=%v, want ErrConflict", err)
	}
}

func TestSaveHistoricalRoomKeyGrantBatchRejectsCrossRecipientDisclosure(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	createGrantBatchTestUser(t, st, "scope-admin", "admin")
	_, memberPublicKey := createGrantBatchTestUser(t, st, "scope-member", "member")
	mcpPrivateKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	mcpKeyID := "scope-mcp-key"
	mcpKeyHash := sha256.Sum256([]byte("scope-mcp-secret"))
	if err := st.CreateMCPAPIKey(MCPAPIKey{
		KeyID: mcpKeyID, OwnerUserID: "scope-admin", Name: "scope fixture",
		KeyPrefix: "hcmcp_scope", KeyHash: base64.RawURLEncoding.EncodeToString(mcpKeyHash[:]),
		E2EEPubkey: mcpPrivateKey.PublicKey().Bytes(), CreatedBy: "scope-admin", CreatedAt: 101,
	}); err != nil {
		t.Fatal(err)
	}
	userEnvelope := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x81}, 32), memberPublicKey, 1, "user", "scope-member")
	mcpEnvelope := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x82}, 32), mcpPrivateKey.PublicKey().Bytes(), 1, "mcp", mcpKeyID)
	grants := []RoomKeyGrant{
		{Epoch: 1, RecipientType: "user", RecipientID: "scope-member", EncryptedRoomKey: userEnvelope},
		{Epoch: 1, RecipientType: "mcp", RecipientID: mcpKeyID, EncryptedRoomKey: mcpEnvelope},
	}
	batchID := uuid.NewString()
	// The store repeats the recipient-scope invariant before signature
	// verification, so this deliberately malformed signature is never used.
	signature := make([]byte, ed25519.SignatureSize)
	if _, err := st.SaveHistoricalRoomKeyGrantBatch("scope-admin", batchID, signature, grants, 200); !errors.Is(err, ErrConflict) {
		t.Fatalf("cross-recipient batch error=%v, want ErrConflict", err)
	}
	if keys, err := st.GetRoomKeysForUser("scope-member"); err != nil || len(keys) != 0 {
		t.Fatalf("cross-recipient batch partially wrote user keys: keys=%+v err=%v", keys, err)
	}
	if keys, err := st.GetMCPKeyRoomKeys(mcpKeyID); err != nil || len(keys) != 0 {
		t.Fatalf("cross-recipient batch partially wrote MCP keys: keys=%+v err=%v", keys, err)
	}
	if proofs, err := st.ListRoomKeyGrantBatchProofsForRecipient("user", "scope-member"); err != nil || len(proofs) != 0 {
		t.Fatalf("cross-recipient batch persisted a user proof: proofs=%+v err=%v", proofs, err)
	}
}

func TestConcurrentRoomKeyGrantBatchRetryIsIdempotent(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	adminPrivateKey, _ := createGrantBatchTestUser(t, st, "concurrent-admin", "admin")
	_, memberPublicKey := createGrantBatchTestUser(t, st, "concurrent-member", "member")
	envelope := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x61}, 32), memberPublicKey, 1, "user", "concurrent-member")
	grants := []RoomKeyGrant{{Epoch: 1, RecipientType: "user", RecipientID: "concurrent-member", EncryptedRoomKey: envelope}}
	batchID := uuid.NewString()
	signature := signGrantBatchForStoreTest(t, "concurrent-admin", batchID, adminPrivateKey, grants)

	var wg sync.WaitGroup
	wg.Add(2)
	created := make(chan bool, 2)
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			defer wg.Done()
			wasCreated, err := st.SaveHistoricalRoomKeyGrantBatch("concurrent-admin", batchID, signature, grants, time.Now().Unix())
			created <- wasCreated
			errs <- err
		}()
	}
	wg.Wait()
	close(created)
	close(errs)
	createdCount := 0
	for wasCreated := range created {
		if wasCreated {
			createdCount++
		}
	}
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent exact retry failed: %v", err)
		}
	}
	if createdCount != 1 {
		t.Fatalf("concurrent retries created %d batches, want exactly one", createdCount)
	}
}

func TestLegacyRoomKeyRowsRemainExplicitlyUnbatched(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	adminPrivateKey, _ := createGrantBatchTestUser(t, st, "legacy-admin", "admin")
	_ = adminPrivateKey
	_, memberPublicKey := createGrantBatchTestUser(t, st, "legacy-member", "member")
	envelope := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x71}, 32), memberPublicKey, 1, "user", "legacy-member")
	if _, err := st.DB.Exec(`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (1, 'legacy-member', ?, 'legacy-admin', 100)`, envelope); err != nil {
		t.Fatal(err)
	}
	keys, err := st.GetRoomKeysForUser("legacy-member")
	if err != nil || len(keys) != 1 || keys[0].GrantBatchID != "" {
		t.Fatalf("legacy row should be explicitly unbatched: keys=%+v err=%v", keys, err)
	}
}

func TestLegacyRoomKeyGrantBatchReattestationValidatesRecipientAndEnvelope(t *testing.T) {
	t.Run("rejects malformed legacy envelope", func(t *testing.T) {
		st, err := Open(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		defer st.Close()
		adminPrivateKey, _ := createGrantBatchTestUser(t, st, "reattest-admin", "admin")
		createGrantBatchTestUser(t, st, "reattest-member", "member")
		legacyEnvelope := "not-a-versioned-room-key-envelope"
		if _, err := st.DB.Exec(`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (1, 'reattest-member', ?, 'reattest-admin', 100)`, legacyEnvelope); err != nil {
			t.Fatal(err)
		}
		grants := []RoomKeyGrant{{Epoch: 1, RecipientType: "user", RecipientID: "reattest-member", EncryptedRoomKey: legacyEnvelope}}
		batchID := uuid.NewString()
		signature := signGrantBatchForStoreTest(t, "reattest-admin", batchID, adminPrivateKey, grants)
		if _, err := st.SaveHistoricalRoomKeyGrantBatch("reattest-admin", batchID, signature, grants, 200); !errors.Is(err, ErrConflict) {
			t.Fatalf("malformed legacy envelope re-attestation error=%v, want ErrConflict", err)
		}
		var storedBatchID string
		if err := st.DB.QueryRow(`SELECT grant_batch_id FROM room_keys WHERE epoch = 1 AND user_id = 'reattest-member'`).Scan(&storedBatchID); err != nil {
			t.Fatal(err)
		}
		if storedBatchID != "" {
			t.Fatalf("invalid legacy envelope was marked as signed: grant_batch_id=%q", storedBatchID)
		}
	})

	t.Run("rejects disabled recipient", func(t *testing.T) {
		st, err := Open(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		defer st.Close()
		adminPrivateKey, _ := createGrantBatchTestUser(t, st, "disabled-reattest-admin", "admin")
		_, memberPublicKey := createGrantBatchTestUser(t, st, "disabled-reattest-member", "member")
		envelope := sealGrantBatchTestEnvelope(t, bytes.Repeat([]byte{0x73}, 32), memberPublicKey, 1, "user", "disabled-reattest-member")
		if _, err := st.DB.Exec(`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (1, 'disabled-reattest-member', ?, 'disabled-reattest-admin', 100)`, envelope); err != nil {
			t.Fatal(err)
		}
		if _, err := st.DB.Exec(`UPDATE users SET disabled = 1 WHERE user_id = 'disabled-reattest-member'`); err != nil {
			t.Fatal(err)
		}
		grants := []RoomKeyGrant{{Epoch: 1, RecipientType: "user", RecipientID: "disabled-reattest-member", EncryptedRoomKey: envelope}}
		batchID := uuid.NewString()
		signature := signGrantBatchForStoreTest(t, "disabled-reattest-admin", batchID, adminPrivateKey, grants)
		if _, err := st.SaveHistoricalRoomKeyGrantBatch("disabled-reattest-admin", batchID, signature, grants, 200); !errors.Is(err, ErrConflict) {
			t.Fatalf("disabled recipient re-attestation error=%v, want ErrConflict", err)
		}
		var storedBatchID string
		if err := st.DB.QueryRow(`SELECT grant_batch_id FROM room_keys WHERE epoch = 1 AND user_id = 'disabled-reattest-member'`).Scan(&storedBatchID); err != nil {
			t.Fatal(err)
		}
		if storedBatchID != "" {
			t.Fatalf("disabled recipient legacy row was marked as signed: grant_batch_id=%q", storedBatchID)
		}
	})
}
