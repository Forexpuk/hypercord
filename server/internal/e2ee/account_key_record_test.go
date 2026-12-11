package e2ee

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"testing"
)

func TestAccountKeyRecordMessageCanonicalVector(t *testing.T) {
	identity := make([]byte, 32)
	for i := range identity {
		identity[i] = 1
	}
	message, err := AccountKeyRecordMessage("123e4567-e89b-12d3-a456-426614174000", 1, identity, nil)
	if err != nil {
		t.Fatal(err)
	}
	const expected = "6879706572636f72643a6163636f756e742d6b65792d7265636f72643a7631000000002431323365343536372d653839622d313264332d613435362d34323636313431373430303000000000000000010000000a68632d7365616c2d763300000020010101010101010101010101010101010101010101010101010101010101010100000000"
	if actual := hex.EncodeToString(message); actual != expected {
		t.Fatalf("account key record transcript mismatch:\n got %s\nwant %s", actual, expected)
	}
}

func TestAccountKeyRecordMessageRejectsMalformedInputs(t *testing.T) {
	validIdentity := make([]byte, 32)
	for i := range validIdentity {
		validIdentity[i] = byte(i + 1)
	}
	if _, err := AccountKeyRecordMessage("", 1, validIdentity, nil); err == nil {
		t.Fatal("empty user ID must be rejected")
	}
	if _, err := AccountKeyRecordMessage("user", 0, validIdentity, nil); err == nil {
		t.Fatal("zero generation must be rejected")
	}
	if _, err := AccountKeyRecordMessage("user", 1, make([]byte, 32), nil); err == nil {
		t.Fatal("low-order X25519 public key must be rejected")
	}
	if _, err := AccountKeyRecordMessage("user", 1, validIdentity, []byte{1, 2, 3}); err == nil {
		t.Fatal("malformed ML-KEM public key must be rejected")
	}
}

func TestVerifyAccountKeyRecordEnforcesSignatureAndGenerationPairing(t *testing.T) {
	authPub, authPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivate, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPub := identityPrivate.PublicKey().Bytes()
	message, err := AccountKeyRecordMessage("signed-user", 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(authPriv, message)
	if err := VerifyAccountKeyRecord("signed-user", 1, authPub, identityPub, nil, signature); err != nil {
		t.Fatalf("valid generation-1 account record rejected: %v", err)
	}
	if err := VerifyAccountKeyRecord("other-user", 1, authPub, identityPub, nil, signature); err == nil {
		t.Fatal("account ID substitution must invalidate the signature")
	}
	if err := VerifyAccountKeyRecord("signed-user", 2, authPub, identityPub, nil, signature); err == nil {
		t.Fatal("generation 2 without ML-KEM key must be rejected")
	}
	if err := VerifyAccountKeyRecord("signed-user", 1, authPub, identityPub, []byte{1}, signature); err == nil {
		t.Fatal("generation 1 with an ML-KEM key must be rejected")
	}
	if err := VerifyAccountKeyRecord("signed-user", 1, authPub, identityPub, nil, make([]byte, 64)); err == nil {
		t.Fatal("invalid Ed25519 signature must be rejected")
	}
}

func TestBotAccountKeyRecordRequiresOwnerAndBindsBotIdentity(t *testing.T) {
	ownerAuthPub, ownerAuthPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	botIdentityPrivate, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPub := botIdentityPrivate.PublicKey().Bytes()
	message, err := BotAccountKeyRecordMessage("bot-123", "owner-456", 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(ownerAuthPriv, message)
	if err := VerifyBotAccountKeyRecord("bot-123", "owner-456", 1, ownerAuthPub, identityPub, nil, signature); err != nil {
		t.Fatalf("valid bot owner attestation rejected: %v", err)
	}
	if err := VerifyBotAccountKeyRecord("bot-123", "mallory", 1, ownerAuthPub, identityPub, nil, signature); err == nil {
		t.Fatal("owner substitution must invalidate the bot attestation")
	}
	if err := VerifyBotAccountKeyRecord("bot-456", "owner-456", 1, ownerAuthPub, identityPub, nil, signature); err == nil {
		t.Fatal("bot substitution must invalidate the bot attestation")
	}
	if _, err := BotAccountKeyRecordMessage("bot-123", "owner-456", 2, identityPub, nil); err == nil {
		t.Fatal("unsupported bot generation must be rejected")
	}
}

func TestBotAccountKeyRecordCanonicalTranscriptVector(t *testing.T) {
	identityPub := make([]byte, 32)
	for i := range identityPub {
		identityPub[i] = byte(i + 1)
	}
	message, err := BotAccountKeyRecordMessage("bot-123", "owner-456", 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	const want = "6879706572636f72643a626f742d6163636f756e742d6b65792d7265636f72643a76310000000007626f742d313233000000096f776e65722d34353600000000000000010000000a68632d7365616c2d7633000000200102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2000000000"
	if got := hex.EncodeToString(message); got != want {
		t.Fatalf("bot account-key transcript mismatch:\n got %s\nwant %s", got, want)
	}
}

func TestAccountKeyRecordRejectsNonCanonicalMLKEM1024PublicKey(t *testing.T) {
	identityPrivate, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	malformed := make([]byte, 1568)
	malformed[0], malformed[1], malformed[2] = 0xff, 0xff, 0xff
	if _, err := AccountKeyRecordMessage("signed-user", 2, identityPrivate.PublicKey().Bytes(), malformed); err == nil {
		t.Fatal("non-canonical ML-KEM-1024 polynomial coefficients must be rejected")
	}
}
