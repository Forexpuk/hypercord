package api

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"hypercord/server/internal/auth"
	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

func createAccountKeyRecordFixture(t *testing.T, srv *Server, username string) (string, string, ed25519.PrivateKey, []byte) {
	t.Helper()
	authPub, authPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	userID := uuid.NewString()
	deviceID := uuid.NewString()
	now := time.Now().Unix()
	if err := srv.store.CreateUserAndDevice(store.User{
		UserID:         userID,
		Username:       username,
		Role:           "member",
		KdfSalt:        "fixture-salt",
		AuthPubkey:     authPub,
		IdentityPubkey: identityPriv.PublicKey().Bytes(),
		EncKeyBundle:   "fixture-encrypted-bundle",
		BundleVersion:  2,
		CreatedAt:      now,
	}, store.Device{
		DeviceID: deviceID, UserID: userID, DeviceName: "fixture", CreatedAt: now, LastSeenAt: now,
	}, nil); err != nil {
		t.Fatal(err)
	}
	token, hash, err := auth.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.store.CreateSession(hash, userID, deviceID, time.Now().Add(auth.SessionTTL).Unix()); err != nil {
		t.Fatal(err)
	}
	return token, userID, authPriv, identityPriv.PublicKey().Bytes()
}

func TestAccountKeyRecordRegistrationAndImmutability(t *testing.T) {
	srv, h := newTestServer(t, 4)
	token, userID, authPriv, identityPub := createAccountKeyRecordFixture(t, srv, "key-record-member")

	initial := doJSON(t, h, http.MethodGet, "/api/users/me/key-record", token, nil)
	if initial.Code != http.StatusOK {
		t.Fatalf("initial key record read failed: %d %s", initial.Code, initial.Body.String())
	}
	var initialView map[string]any
	if err := json.Unmarshal(initial.Body.Bytes(), &initialView); err != nil {
		t.Fatal(err)
	}
	if initialView["user_id"] != userID || initialView["key_generation"] != float64(0) || initialView["key_record_signature"] != "" {
		t.Fatalf("unexpected legacy key record state: %#v", initialView)
	}

	message, err := e2ee.AccountKeyRecordMessage(userID, 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(authPriv, message)
	payload := map[string]any{
		"key_generation":       1,
		"key_record_signature": base64.RawURLEncoding.EncodeToString(signature),
	}
	registered := doJSON(t, h, http.MethodPut, "/api/users/me/key-record", token, payload)
	if registered.Code != http.StatusOK {
		t.Fatalf("key record registration failed: %d %s", registered.Code, registered.Body.String())
	}
	idempotent := doJSON(t, h, http.MethodPut, "/api/users/me/key-record", token, payload)
	if idempotent.Code != http.StatusOK {
		t.Fatalf("exact key record retry failed: %d %s", idempotent.Code, idempotent.Body.String())
	}

	changedSignature := append([]byte(nil), signature...)
	changedSignature[0] ^= 0x80
	changed := doJSON(t, h, http.MethodPut, "/api/users/me/key-record", token, map[string]any{
		"key_generation": 1, "key_record_signature": base64.RawURLEncoding.EncodeToString(changedSignature),
	})
	if changed.Code != http.StatusBadRequest {
		t.Fatalf("invalid signature should fail, got %d %s", changed.Code, changed.Body.String())
	}

	changedGenerationMessage, err := e2ee.AccountKeyRecordMessage(userID, 2, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	changedGenerationSignature := ed25519.Sign(authPriv, changedGenerationMessage)
	changedGeneration := doJSON(t, h, http.MethodPut, "/api/users/me/key-record", token, map[string]any{
		"key_generation": 2, "key_record_signature": base64.RawURLEncoding.EncodeToString(changedGenerationSignature),
	})
	if changedGeneration.Code != http.StatusBadRequest {
		t.Fatalf("generation 2 must not be accepted before a PQC key exists, got %d %s", changedGeneration.Code, changedGeneration.Body.String())
	}

	_, pqcPublicKey, err := e2ee.GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	fixtureUser, err := srv.store.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	fixtureTx, err := srv.store.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := fixtureTx.Exec(`INSERT INTO bundle_revision_write_authorizations (user_id, expected_revision, generation)
		SELECT ?, ?, value FROM server_meta WHERE name = 'bundle_revision_generation' `, userID, fixtureUser.BundleRevision); err != nil {
		t.Fatal(err)
	}
	if _, err := fixtureTx.Exec(`UPDATE users SET pqc_kem_pubkey = ?, bundle_revision = bundle_revision + 1 WHERE user_id = ?`, pqcPublicKey, userID); err != nil {
		t.Fatal(err)
	}
	if err := fixtureTx.Commit(); err != nil {
		t.Fatal(err)
	}
	generation2Message, err := e2ee.AccountKeyRecordMessage(userID, 2, identityPub, pqcPublicKey)
	if err != nil {
		t.Fatal(err)
	}
	generation2Signature := ed25519.Sign(authPriv, generation2Message)
	generation2Payload := map[string]any{
		"key_generation":       2,
		"key_record_signature": base64.RawURLEncoding.EncodeToString(generation2Signature),
	}
	upgraded := doJSON(t, h, http.MethodPut, "/api/users/me/key-record", token, generation2Payload)
	if upgraded.Code != http.StatusOK {
		t.Fatalf("signed PQC generation upgrade failed: %d %s", upgraded.Code, upgraded.Body.String())
	}
	upgradedRetry := doJSON(t, h, http.MethodPut, "/api/users/me/key-record", token, generation2Payload)
	if upgradedRetry.Code != http.StatusOK {
		t.Fatalf("exact generation-2 retry failed: %d %s", upgradedRetry.Code, upgradedRetry.Body.String())
	}

	final := doJSON(t, h, http.MethodGet, "/api/users/me/key-record", token, nil)
	if final.Code != http.StatusOK || !json.Valid(final.Body.Bytes()) {
		t.Fatalf("final key record read failed: %d %s", final.Code, final.Body.String())
	}
	var finalView map[string]any
	if err := json.Unmarshal(final.Body.Bytes(), &finalView); err != nil {
		t.Fatal(err)
	}
	if finalView["key_generation"] != float64(2) || finalView["key_record_signature"] != generation2Payload["key_record_signature"] {
		t.Fatalf("key record changed after rejected update: %#v", finalView)
	}

	members := doJSON(t, h, http.MethodGet, "/api/room/members", token, nil)
	if members.Code != http.StatusOK {
		t.Fatalf("member directory failed: %d %s", members.Code, members.Body.String())
	}
	if !containsJSONKeyRecord(members.Body.Bytes(), userID, generation2Payload["key_record_signature"].(string)) {
		t.Fatalf("member directory omitted the signed key record: %s", members.Body.String())
	}
}

func containsJSONKeyRecord(body []byte, userID, signature string) bool {
	var response struct {
		Members []struct {
			UserID             string `json:"user_id"`
			KeyGeneration      int64  `json:"key_generation"`
			KeyRecordSignature string `json:"key_record_signature"`
		} `json:"members"`
	}
	if json.Unmarshal(body, &response) != nil {
		return false
	}
	for _, member := range response.Members {
		if member.UserID == userID {
			return member.KeyGeneration == 2 && member.KeyRecordSignature == signature
		}
	}
	return false
}
