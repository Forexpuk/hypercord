package api

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"net/http"
	"testing"
	"time"

	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/mcp"
	"hypercord/server/internal/store"
)

func TestBotKeyRecordRequiresOwnerAttestationAndFreezesIdentity(t *testing.T) {
	srv, h := newTestServer(t, 10)
	token, ownerID, ownerAuthPrivate, _ := createTestSessionWithKeys(t, srv, "bot-key-owner", "admin")
	botIdentity, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	bot, _, err := srv.mcp.CreateBot(ownerID, mcp.CreateBotParams{
		Username: "attested-bot", IdentityPubkey: base64.RawURLEncoding.EncodeToString(botIdentity.PublicKey().Bytes()),
	})
	if err != nil {
		t.Fatal(err)
	}
	message, err := e2ee.BotAccountKeyRecordMessage(bot.UserID, ownerID, 1, bot.IdentityPubkey, nil)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(ownerAuthPrivate, message)
	wrongSignature := make([]byte, ed25519.SignatureSize)
	wrong := doJSON(t, h, http.MethodPut, "/api/bots/"+bot.BotID+"/key-record", token, map[string]any{
		"key_generation": 1, "key_record_signature": base64.RawURLEncoding.EncodeToString(wrongSignature),
	})
	if wrong.Code != http.StatusBadRequest {
		t.Fatalf("invalid owner signature status=%d, want 400: %s", wrong.Code, wrong.Body.String())
	}
	attested := doJSON(t, h, http.MethodPut, "/api/bots/"+bot.BotID+"/key-record", token, map[string]any{
		"key_generation": 1, "key_record_signature": base64.RawURLEncoding.EncodeToString(signature),
	})
	if attested.Code != http.StatusOK {
		t.Fatalf("valid owner signature status=%d, want 200: %s", attested.Code, attested.Body.String())
	}
	stored, err := srv.store.GetUserByID(bot.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.KeyGeneration != 1 || stored.KeyRecordSignerUserID != ownerID || len(stored.KeyRecordSignature) != 64 {
		t.Fatalf("stored bot key record has wrong owner/generation: %+v", stored)
	}
	retry := doJSON(t, h, http.MethodPut, "/api/bots/"+bot.BotID+"/key-record", token, map[string]any{
		"key_generation": 1, "key_record_signature": base64.RawURLEncoding.EncodeToString(signature),
	})
	if retry.Code != http.StatusOK {
		t.Fatalf("exact owner-attestation retry status=%d, want 200: %s", retry.Code, retry.Body.String())
	}
	changedIdentity, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	changedIdentityPub := changedIdentity.PublicKey().Bytes()
	if _, err := srv.store.UpdateBot(bot.BotID, store.BotPatch{IdentityPubkey: &changedIdentityPub}, time.Now().Unix()); err == nil {
		t.Fatal("identity key mutation after owner attestation must be rejected")
	}
	roomKey := make([]byte, 32)
	if _, err := rand.Read(roomKey); err != nil {
		t.Fatal(err)
	}
	envelope, err := e2ee.SealRoomKeyV3(roomKey, bot.IdentityPubkey, nil, e2ee.RoomKeyContext{
		RoomScope: e2ee.GlobalRoomScope, Epoch: 1, RecipientType: "user", RecipientID: bot.UserID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := saveRoomKeyGrantBatchTest(t, srv.store, ownerID, ownerAuthPrivate, []store.RoomKeyGrant{{
		Epoch: 1, RecipientType: "user", RecipientID: bot.UserID, EncryptedRoomKey: envelope,
	}}); err != nil {
		t.Fatalf("valid owner-attested bot room-key grant failed: %v", err)
	}
}

func TestBotKeyAttestationSerializesAgainstIdentityMutation(t *testing.T) {
	srv, _ := newTestServer(t, 10)
	_, ownerID, ownerAuthPrivate, _ := createTestSessionWithKeys(t, srv, "bot-race-owner", "admin")
	identity1, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	bot, _, err := srv.mcp.CreateBot(ownerID, mcp.CreateBotParams{
		Username: "bot-race", IdentityPubkey: base64.RawURLEncoding.EncodeToString(identity1.PublicKey().Bytes()),
	})
	if err != nil {
		t.Fatal(err)
	}
	message, err := e2ee.BotAccountKeyRecordMessage(bot.UserID, ownerID, 1, identity1.PublicKey().Bytes(), nil)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(ownerAuthPrivate, message)
	identity2, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identity2Pub := identity2.PublicKey().Bytes()

	start := make(chan struct{})
	attestationResult := make(chan error, 1)
	mutationResult := make(chan error, 1)
	go func() {
		<-start
		attestationResult <- srv.store.SetBotKeyRecord(bot.UserID, ownerID, 1, signature)
	}()
	go func() {
		<-start
		_, updateErr := srv.store.UpdateBot(bot.BotID, store.BotPatch{IdentityPubkey: &identity2Pub}, time.Now().Unix())
		mutationResult <- updateErr
	}()
	close(start)

	attestationErr := <-attestationResult
	mutationErr := <-mutationResult
	if (attestationErr == nil) == (mutationErr == nil) {
		t.Fatalf("expected exactly one serialized operation to succeed; attestation=%v identity_mutation=%v", attestationErr, mutationErr)
	}
	if attestationErr != nil && !errors.Is(attestationErr, store.ErrConflict) {
		t.Fatalf("attestation lost the race with a non-conflict error: %v", attestationErr)
	}
	if mutationErr != nil && !errors.Is(mutationErr, store.ErrConflict) {
		t.Fatalf("identity mutation lost the race with a non-conflict error: %v", mutationErr)
	}

	storedBot, err := srv.store.GetBot(bot.BotID)
	if err != nil {
		t.Fatal(err)
	}
	storedUser, err := srv.store.GetUserByID(bot.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if attestationErr == nil {
		if !bytes.Equal(storedBot.IdentityPubkey, identity1.PublicKey().Bytes()) || storedUser.KeyGeneration != 1 ||
			storedUser.KeyRecordSignerUserID != ownerID || !bytes.Equal(storedUser.KeyRecordSignature, signature) {
			t.Fatalf("attestation-first state is inconsistent: bot=%+v user=%+v", storedBot, storedUser)
		}
		if err := e2ee.VerifyBotAccountKeyRecord(bot.UserID, ownerID, 1, ownerAuthPrivate.Public().(ed25519.PublicKey), storedBot.IdentityPubkey, nil, storedUser.KeyRecordSignature); err != nil {
			t.Fatalf("stored bot record does not verify after concurrent identity mutation: %v", err)
		}
	} else if !bytes.Equal(storedBot.IdentityPubkey, identity2Pub) || storedUser.KeyGeneration != 0 ||
		storedUser.KeyRecordSignerUserID != "" || len(storedUser.KeyRecordSignature) != 0 {
		t.Fatalf("identity-mutation-first state retained a stale attestation: bot=%+v user=%+v", storedBot, storedUser)
	}
}
