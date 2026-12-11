package e2ee

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"os"
	"testing"
)

type accountKeyRecordInteropFixture struct {
	AuthSeed                    string `json:"auth_seed"`
	AuthPubkey                  string `json:"auth_pubkey"`
	AccountUserID               string `json:"account_user_id"`
	AccountIdentitySeed         string `json:"account_identity_seed"`
	AccountIdentityPub          string `json:"account_identity_pubkey"`
	AccountGeneration           uint64 `json:"account_generation"`
	AccountSignature            string `json:"account_signature"`
	AccountGeneration2          uint64 `json:"account_generation2_generation"`
	AccountGeneration2PQC       string `json:"account_generation2_pqc_pubkey"`
	AccountGeneration2Signature string `json:"account_generation2_signature"`
	BotOwnerUserID              string `json:"bot_owner_user_id"`
	BotUserID                   string `json:"bot_user_id"`
	BotIdentitySeed             string `json:"bot_identity_seed"`
	BotIdentityPub              string `json:"bot_identity_pubkey"`
	BotGeneration               uint64 `json:"bot_generation"`
	BotSignature                string `json:"bot_signature"`
}

func TestAccountKeyRecordCrossRuntimeFixture(t *testing.T) {
	raw, err := os.ReadFile("testdata/account-key-record-interop.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture accountKeyRecordInteropFixture
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	decode := func(value string) []byte {
		t.Helper()
		decoded, err := base64.RawURLEncoding.DecodeString(value)
		if err != nil {
			t.Fatal(err)
		}
		return decoded
	}

	authSeed := decode(fixture.AuthSeed)
	if len(authSeed) != ed25519.SeedSize {
		t.Fatalf("auth seed length=%d", len(authSeed))
	}
	authPrivate := ed25519.NewKeyFromSeed(authSeed)
	authPublic := authPrivate.Public().(ed25519.PublicKey)
	if !bytes.Equal(authPublic, decode(fixture.AuthPubkey)) {
		t.Fatal("fixture auth public key does not match its synthetic seed")
	}

	accountIdentityPrivate, err := ecdh.X25519().NewPrivateKey(decode(fixture.AccountIdentitySeed))
	if err != nil {
		t.Fatal(err)
	}
	accountIdentityPublic := accountIdentityPrivate.PublicKey().Bytes()
	if !bytes.Equal(accountIdentityPublic, decode(fixture.AccountIdentityPub)) {
		t.Fatal("fixture account identity public key does not match its synthetic seed")
	}
	accountMessage, err := AccountKeyRecordMessage(fixture.AccountUserID, fixture.AccountGeneration, accountIdentityPublic, nil)
	if err != nil {
		t.Fatal(err)
	}
	accountSignature := decode(fixture.AccountSignature)
	if !bytes.Equal(ed25519.Sign(authPrivate, accountMessage), accountSignature) {
		t.Fatal("fixture account signature is not the canonical Go signature")
	}
	if err := VerifyAccountKeyRecord(fixture.AccountUserID, fixture.AccountGeneration, authPublic, accountIdentityPublic, nil, accountSignature); err != nil {
		t.Fatalf("account key record fixture rejected: %v", err)
	}
	generation2PQC := decode(fixture.AccountGeneration2PQC)
	generation2Message, err := AccountKeyRecordMessage(fixture.AccountUserID, fixture.AccountGeneration2, accountIdentityPublic, generation2PQC)
	if err != nil {
		t.Fatal(err)
	}
	generation2Signature := decode(fixture.AccountGeneration2Signature)
	if !bytes.Equal(ed25519.Sign(authPrivate, generation2Message), generation2Signature) {
		t.Fatal("fixture generation-2 signature does not bind the canonical ML-KEM public key")
	}
	if err := VerifyAccountKeyRecord(fixture.AccountUserID, fixture.AccountGeneration2, authPublic, accountIdentityPublic, generation2PQC, generation2Signature); err != nil {
		t.Fatalf("generation-2 account key record fixture rejected: %v", err)
	}

	botIdentityPrivate, err := ecdh.X25519().NewPrivateKey(decode(fixture.BotIdentitySeed))
	if err != nil {
		t.Fatal(err)
	}
	botIdentityPublic := botIdentityPrivate.PublicKey().Bytes()
	if !bytes.Equal(botIdentityPublic, decode(fixture.BotIdentityPub)) {
		t.Fatal("fixture bot identity public key does not match its synthetic seed")
	}
	botMessage, err := BotAccountKeyRecordMessage(fixture.BotUserID, fixture.BotOwnerUserID, fixture.BotGeneration, botIdentityPublic, nil)
	if err != nil {
		t.Fatal(err)
	}
	botSignature := decode(fixture.BotSignature)
	if !bytes.Equal(ed25519.Sign(authPrivate, botMessage), botSignature) {
		t.Fatal("fixture bot signature is not the canonical Go signature")
	}
	if err := VerifyBotAccountKeyRecord(fixture.BotUserID, fixture.BotOwnerUserID, fixture.BotGeneration, authPublic, botIdentityPublic, nil, botSignature); err != nil {
		t.Fatalf("bot account key record fixture rejected: %v", err)
	}
}
