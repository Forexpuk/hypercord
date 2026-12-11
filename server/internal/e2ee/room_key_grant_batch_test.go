package e2ee

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"testing"
)

func TestRoomKeyGrantBatchCanonicalSignature(t *testing.T) {
	seed := make([]byte, ed25519.SeedSize)
	for i := range seed {
		seed[i] = byte(i)
	}
	privateKey := ed25519.NewKeyFromSeed(seed)
	recipients := []RoomKeyGrantBatchRecipient{
		{Epoch: 3, RecipientType: "user", RecipientID: "user-old", EncryptedRoomKey: `{"v":3,"c":"history-envelope-3"}`},
		{Epoch: 1, RecipientType: "user", RecipientID: "user-old", EncryptedRoomKey: `{"v":3,"c":"history-envelope-1"}`},
		{Epoch: 2, RecipientType: "user", RecipientID: "user-old", EncryptedRoomKey: `{"v":3,"c":"history-envelope-2"}`},
	}
	const actorID = "admin-123"
	const batchID = "123e4567-e89b-42d3-a456-426614174000"
	hash, err := RoomKeyGrantBatchHash(actorID, batchID, recipients)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(privateKey, RoomKeyGrantBatchSigningMessage(hash))
	proofs := make([]RoomKeyGrantBatchRecipientProof, 0, len(recipients))
	for _, recipient := range recipients {
		envelopeHash := sha256.Sum256([]byte(recipient.EncryptedRoomKey))
		proofs = append(proofs, RoomKeyGrantBatchRecipientProof{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EnvelopeHash: hex.EncodeToString(envelopeHash[:]),
		})
	}
	proofHash, err := RoomKeyGrantBatchHashFromProof(actorID, batchID, proofs)
	if err != nil || proofHash != hash {
		t.Fatalf("proof-only grant-batch hash mismatch: hash=%x proof=%x err=%v", hash, proofHash, err)
	}
	if err := VerifyRoomKeyGrantBatchSignature(privateKey.Public().(ed25519.PublicKey), hash, signature); err != nil {
		t.Fatalf("verify grant-batch signature: %v", err)
	}
	reordered := []RoomKeyGrantBatchRecipient{recipients[2], recipients[0], recipients[1]}
	reorderedHash, err := RoomKeyGrantBatchHash(actorID, batchID, reordered)
	if err != nil || reorderedHash != hash {
		t.Fatalf("recipient order changed canonical hash: hash=%x reordered=%x err=%v", hash, reorderedHash, err)
	}
	if other, err := RoomKeyGrantBatchHash(actorID, "123e4567-e89b-42d3-a456-426614174001", recipients); err != nil || other == hash {
		t.Fatalf("batch ID was not bound: other=%x err=%v", other, err)
	}
	changed := append([]RoomKeyGrantBatchRecipient(nil), recipients...)
	changed[1].EncryptedRoomKey += "-tampered"
	changedHash, err := RoomKeyGrantBatchHash(actorID, batchID, changed)
	if err != nil {
		t.Fatal(err)
	}
	if VerifyRoomKeyGrantBatchSignature(privateKey.Public().(ed25519.PublicKey), changedHash, signature) == nil {
		t.Fatal("signature accepted a modified envelope")
	}
}

func TestRoomKeyGrantBatchRejectsInvalidAndDuplicateRecipients(t *testing.T) {
	base := RoomKeyGrantBatchRecipient{Epoch: 2, RecipientType: "user", RecipientID: "user-1", EncryptedRoomKey: `{"v":3}`}
	cases := [][]RoomKeyGrantBatchRecipient{
		{base, base},
		{{Epoch: 0, RecipientType: "user", RecipientID: "user-1", EncryptedRoomKey: `{"v":3}`}},
		{{Epoch: 2, RecipientType: "service", RecipientID: "service-1", EncryptedRoomKey: `{"v":3}`}},
		{{Epoch: 2, RecipientType: "user", RecipientID: "", EncryptedRoomKey: `{"v":3}`}},
		{{Epoch: 2, RecipientType: "user", RecipientID: "user-1", EncryptedRoomKey: ""}},
		{base, {Epoch: 3, RecipientType: "user", RecipientID: "other-user", EncryptedRoomKey: `{"v":3}`}},
		{base, {Epoch: 3, RecipientType: "mcp", RecipientID: "mcp-key-1", EncryptedRoomKey: `{"v":3}`}},
	}
	for i, recipients := range cases {
		if _, err := RoomKeyGrantBatchHash("admin", "batch", recipients); err == nil {
			t.Fatalf("invalid recipient case %d was accepted", i)
		}
	}
	if _, err := RoomKeyGrantBatchHashFromProof("admin", "batch", []RoomKeyGrantBatchRecipientProof{{
		Epoch: 2, RecipientType: "user", RecipientID: "user-1", EnvelopeHash: "not-hex",
	}}); err == nil {
		t.Fatal("malformed envelope hash was accepted")
	}
}

func TestRoomKeyGrantBatchGoTypeScriptInteropFixture(t *testing.T) {
	var fixture struct {
		ActorUserID string `json:"actor_user_id"`
		BatchID     string `json:"batch_id"`
		AuthSeed    string `json:"auth_seed"`
		AuthPubkey  string `json:"auth_pubkey"`
		GrantHash   string `json:"grant_hash"`
		Signature   string `json:"signature"`
		Recipients  []struct {
			Epoch            int    `json:"epoch"`
			RecipientType    string `json:"recipient_type"`
			RecipientID      string `json:"recipient_id"`
			EncryptedRoomKey string `json:"encrypted_room_key"`
			EnvelopeHash     string `json:"envelope_hash"`
		} `json:"recipients"`
	}
	data, err := os.ReadFile("testdata/room-key-grant-batch-interop.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	seed, err := base64.RawURLEncoding.DecodeString(fixture.AuthSeed)
	if err != nil || len(seed) != ed25519.SeedSize {
		t.Fatalf("invalid fixture auth seed: %v", err)
	}
	privateKey := ed25519.NewKeyFromSeed(seed)
	publicKey := privateKey.Public().(ed25519.PublicKey)
	if base64.RawURLEncoding.EncodeToString(publicKey) != fixture.AuthPubkey {
		t.Fatal("fixture public key does not match its seed")
	}
	recipients := make([]RoomKeyGrantBatchRecipient, 0, len(fixture.Recipients))
	proofs := make([]RoomKeyGrantBatchRecipientProof, 0, len(fixture.Recipients))
	for _, recipient := range fixture.Recipients {
		recipients = append(recipients, RoomKeyGrantBatchRecipient{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EncryptedRoomKey: recipient.EncryptedRoomKey,
		})
		hash := sha256.Sum256([]byte(recipient.EncryptedRoomKey))
		if hex.EncodeToString(hash[:]) != recipient.EnvelopeHash {
			t.Fatalf("fixture envelope hash mismatch for %s/%s", recipient.RecipientType, recipient.RecipientID)
		}
		proofs = append(proofs, RoomKeyGrantBatchRecipientProof{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EnvelopeHash: recipient.EnvelopeHash,
		})
	}
	grantHash, err := RoomKeyGrantBatchHash(fixture.ActorUserID, fixture.BatchID, recipients)
	if err != nil {
		t.Fatal(err)
	}
	if hex.EncodeToString(grantHash[:]) != fixture.GrantHash {
		t.Fatalf("Go grant-batch hash=%x, fixture=%s", grantHash, fixture.GrantHash)
	}
	proofHash, err := RoomKeyGrantBatchHashFromProof(fixture.ActorUserID, fixture.BatchID, proofs)
	if err != nil || proofHash != grantHash {
		t.Fatalf("proof digest mismatch: %x != %x (err=%v)", proofHash, grantHash, err)
	}
	signature := ed25519.Sign(privateKey, RoomKeyGrantBatchSigningMessage(grantHash))
	if base64.RawURLEncoding.EncodeToString(signature) != fixture.Signature {
		t.Fatal("Go signature does not match the frozen TypeScript interoperability fixture")
	}
	decodedSignature, err := base64.RawURLEncoding.DecodeString(fixture.Signature)
	if err != nil || VerifyRoomKeyGrantBatchSignature(publicKey, grantHash, decodedSignature) != nil {
		t.Fatalf("fixture signature did not verify: %v", err)
	}
}
