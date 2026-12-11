package api

import (
	"crypto/ed25519"
	"encoding/base64"
	"testing"
	"time"

	"github.com/google/uuid"

	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

func signRoomKeyGrantBatchTest(t *testing.T, actorUserID string, privateKey ed25519.PrivateKey, grants []store.RoomKeyGrant) (string, string) {
	t.Helper()
	batchID := uuid.NewString()
	recipients := make([]e2ee.RoomKeyGrantBatchRecipient, 0, len(grants))
	for _, grant := range grants {
		recipients = append(recipients, e2ee.RoomKeyGrantBatchRecipient{
			Epoch: grant.Epoch, RecipientType: grant.RecipientType,
			RecipientID: grant.RecipientID, EncryptedRoomKey: grant.EncryptedRoomKey,
		})
	}
	hash, err := e2ee.RoomKeyGrantBatchHash(actorUserID, batchID, recipients)
	if err != nil {
		t.Fatalf("hash historical room-key grant batch: %v", err)
	}
	signature := ed25519.Sign(privateKey, e2ee.RoomKeyGrantBatchSigningMessage(hash))
	return batchID, base64.RawURLEncoding.EncodeToString(signature)
}

func saveRoomKeyGrantBatchTest(t *testing.T, st *store.Store, actorUserID string, privateKey ed25519.PrivateKey, grants []store.RoomKeyGrant) error {
	t.Helper()
	batchID, signatureText := signRoomKeyGrantBatchTest(t, actorUserID, privateKey, grants)
	signature, err := base64.RawURLEncoding.DecodeString(signatureText)
	if err != nil {
		t.Fatal(err)
	}
	_, err = st.SaveHistoricalRoomKeyGrantBatch(actorUserID, batchID, signature, grants, time.Now().Unix())
	return err
}

func attachRoomKeyGrantBatchTest(t *testing.T, actorUserID string, privateKey ed25519.PrivateKey, body map[string]any, grants []store.RoomKeyGrant) {
	t.Helper()
	batchID, signature := signRoomKeyGrantBatchTest(t, actorUserID, privateKey, grants)
	body["grant_batch"] = map[string]any{"id": batchID, "signature": signature}
}
