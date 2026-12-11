package e2ee

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"testing"
)

func TestVoiceMediaKeyDistributionTranscriptAndSignature(t *testing.T) {
	const sealed = `{"v":3,"alg":"X25519-AES256GCM-SHA384","room_scope":"voice:voice-chan","epoch":42,"recipient_type":"user","recipient_id":"bob","epk":"abc","n":"nonce","c":"cipher"}`
	distribution := VoiceMediaKeyDistribution{
		ChannelID: "voice-chan", SenderUserID: "alice", SenderDeviceID: "dev-a",
		RecipientUserID: "bob", RecipientDeviceID: "dev-b", Epoch: 42,
		SealedKey: sealed, RevokeOldKeys: true,
	}
	message, err := VoiceMediaKeyDistributionMessage(distribution)
	if err != nil {
		t.Fatal(err)
	}
	const expected = "6879706572636f72643a766f6963652d6d656469612d6b65792d646973747269627574696f6e3a7631000000000a766f6963652d6368616e00000005616c696365000000056465762d6100000003626f62000000056465762d62000000000000002a93bbddc88b30665d05cdfdea0309658df0aeac306870c507098f1110b69feae301"
	if hex.EncodeToString(message) != expected {
		t.Fatalf("voice key transcript mismatch: %x", message)
	}
	publicKey, privateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(privateKey, message)
	if err := VerifyVoiceMediaKeyDistribution(publicKey, distribution, signature); err != nil {
		t.Fatalf("valid voice key signature rejected: %v", err)
	}
	distribution.RecipientDeviceID = "other-device"
	if err := VerifyVoiceMediaKeyDistribution(publicKey, distribution, signature); err == nil {
		t.Fatal("recipient-device substitution must invalidate the signature")
	}
}
