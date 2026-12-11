package e2e

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"testing"

	"github.com/google/uuid"

	"hypercord/server/internal/e2ee"
)

const e2eEncryptedBundleEnvelope = `{"n":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","c":"AAAAAAAAAAAAAAAAAAAAAA"}`

func newE2EAccountKeyMaterial(t *testing.T) (userID string, authPublicKey, identityPublicKey []byte, keyRecordSignature string, authPrivateKey ed25519.PrivateKey) {
	t.Helper()
	authPublicKey, authPrivateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivateKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPublicKey = identityPrivateKey.PublicKey().Bytes()
	userID = uuid.NewString()
	message, err := e2ee.AccountKeyRecordMessage(userID, 1, identityPublicKey, nil)
	if err != nil {
		t.Fatal(err)
	}
	keyRecordSignature = base64.RawURLEncoding.EncodeToString(ed25519.Sign(authPrivateKey, message))
	return userID, authPublicKey, identityPublicKey, keyRecordSignature, authPrivateKey
}

func sealE2EInitialRoomKey(t *testing.T, userID string, identityPublicKey, roomKey []byte) string {
	t.Helper()
	sealed, err := e2ee.SealRoomKeyV3(roomKey, identityPublicKey, nil, e2ee.RoomKeyContext{
		RoomScope: e2ee.GlobalRoomScope, Epoch: 1, RecipientType: "user", RecipientID: userID,
	})
	if err != nil {
		t.Fatal(err)
	}
	return sealed
}

func signE2ERoomKeyGrantBatch(t *testing.T, actorUserID string, authPrivateKey ed25519.PrivateKey, recipientType, recipientID string, epoch int, envelope string) map[string]any {
	t.Helper()
	batchID := uuid.NewString()
	hash, err := e2ee.RoomKeyGrantBatchHash(actorUserID, batchID, []e2ee.RoomKeyGrantBatchRecipient{{
		Epoch: epoch, RecipientType: recipientType, RecipientID: recipientID, EncryptedRoomKey: envelope,
	}})
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(authPrivateKey, e2ee.RoomKeyGrantBatchSigningMessage(hash))
	return map[string]any{
		"batch_id":  batchID,
		"signature": base64.RawURLEncoding.EncodeToString(signature),
	}
}
