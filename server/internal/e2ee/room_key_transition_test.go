package e2ee

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"testing"
)

func TestRoomKeyEpochTransitionCanonicalSignature(t *testing.T) {
	seed := make([]byte, ed25519.SeedSize)
	for i := range seed {
		seed[i] = byte(i)
	}
	privateKey := ed25519.NewKeyFromSeed(seed)
	recipients := []RoomKeyTransitionRecipient{
		{Epoch: 3, RecipientType: "mcp", RecipientID: "mcp-key-2", EncryptedRoomKey: `{"v":3,"c":"mcp-envelope"}`},
		{Epoch: 1, RecipientType: "user", RecipientID: "user-old", EncryptedRoomKey: `{"v":3,"c":"history-envelope"}`},
		{Epoch: 3, RecipientType: "user", RecipientID: "user-admin", EncryptedRoomKey: `{"v":3,"c":"admin-envelope"}`},
	}
	hash, err := RoomKeyEpochTransitionHash("admin-123", "123e4567-e89b-42d3-a456-426614174000", 2, 3, recipients)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(privateKey, RoomKeyEpochTransitionSigningMessage(hash))
	proofRecipients := make([]RoomKeyTransitionRecipientProof, 0, len(recipients))
	for _, recipient := range recipients {
		envelopeHash := sha256.Sum256([]byte(recipient.EncryptedRoomKey))
		proofRecipients = append(proofRecipients, RoomKeyTransitionRecipientProof{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EnvelopeHash: hex.EncodeToString(envelopeHash[:]),
		})
	}
	proofHash, err := RoomKeyEpochTransitionHashFromProof("admin-123", "123e4567-e89b-42d3-a456-426614174000", 2, 3, proofRecipients)
	if err != nil || proofHash != hash {
		t.Fatalf("proof-only transition hash mismatch: hash=%x proof=%x err=%v", hash, proofHash, err)
	}
	if err := VerifyRoomKeyEpochTransitionSignature(privateKey.Public().(ed25519.PublicKey), hash, signature); err != nil {
		t.Fatalf("verify deterministic transition signature: %v", err)
	}
	reordered := []RoomKeyTransitionRecipient{recipients[2], recipients[0], recipients[1]}
	reorderedHash, err := RoomKeyEpochTransitionHash("admin-123", "123e4567-e89b-42d3-a456-426614174000", 2, 3, reordered)
	if err != nil || reorderedHash != hash {
		t.Fatalf("recipient ordering changed canonical hash: hash=%x reordered=%x err=%v", hash, reorderedHash, err)
	}
	if err := VerifyRoomKeyEpochTransitionSignature(privateKey.Public().(ed25519.PublicKey), reorderedHash, signature); err != nil {
		t.Fatalf("verify signature after recipient reordering: %v", err)
	}
	if _, err := RoomKeyEpochTransitionHash("admin-123", "123e4567-e89b-42d3-a456-426614174001", 2, 3, recipients); err != nil {
		t.Fatal(err)
	} else {
		otherIDHash, _ := RoomKeyEpochTransitionHash("admin-123", "123e4567-e89b-42d3-a456-426614174001", 2, 3, recipients)
		if otherIDHash == hash {
			t.Fatal("transition ID was not bound into the signature hash")
		}
	}
	changed := append([]RoomKeyTransitionRecipient(nil), recipients...)
	changed[1].EncryptedRoomKey += "-tampered"
	changedHash, err := RoomKeyEpochTransitionHash("admin-123", "123e4567-e89b-42d3-a456-426614174000", 2, 3, changed)
	if err != nil {
		t.Fatal(err)
	}
	if err := VerifyRoomKeyEpochTransitionSignature(privateKey.Public().(ed25519.PublicKey), changedHash, signature); err == nil {
		t.Fatal("signature accepted a modified historical envelope")
	}
	if hex.EncodeToString(hash[:]) == "" || base64.RawURLEncoding.EncodeToString(signature) == "" {
		t.Fatal("canonical signature vector is empty")
	}
	t.Logf("transition_hash=%s", hex.EncodeToString(hash[:]))
	t.Logf("transition_signature=%s", base64.RawURLEncoding.EncodeToString(signature))
}

func TestRoomKeyEpochTransitionRejectsDuplicateAndInvalidRecipients(t *testing.T) {
	base := RoomKeyTransitionRecipient{Epoch: 2, RecipientType: "user", RecipientID: "user-1", EncryptedRoomKey: `{"v":3}`}
	cases := [][]RoomKeyTransitionRecipient{
		{base, base},
		{{Epoch: 3, RecipientType: "user", RecipientID: "future", EncryptedRoomKey: `{"v":3}`}},
		{{Epoch: 2, RecipientType: "service", RecipientID: "service-1", EncryptedRoomKey: `{"v":3}`}},
		{{Epoch: 2, RecipientType: "user", RecipientID: "user-1", EncryptedRoomKey: ""}},
	}
	for i, recipients := range cases {
		if _, err := RoomKeyEpochTransitionHash("admin", "transition", 1, 2, recipients); err == nil {
			t.Fatalf("invalid recipient case %d was accepted", i)
		}
	}
	if _, err := RoomKeyEpochTransitionHash("admin", "transition", 2, 2, []RoomKeyTransitionRecipient{base}); err == nil {
		t.Fatal("non-incrementing epoch transition was accepted")
	}
}
