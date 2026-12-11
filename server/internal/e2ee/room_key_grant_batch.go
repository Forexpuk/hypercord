package e2ee

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"sort"
)

type RoomKeyGrantBatchRecipient struct {
	Epoch            int
	RecipientType    string
	RecipientID      string
	EncryptedRoomKey string
}

type RoomKeyGrantBatchRecipientProof struct {
	Epoch         int
	RecipientType string
	RecipientID   string
	EnvelopeHash  string
}

// RoomKeyGrantBatchHash creates the canonical digest signed by an administrator
// for a standalone batch of historical room-key grants.
func RoomKeyGrantBatchHash(actorUserID, batchID string, recipients []RoomKeyGrantBatchRecipient) ([32]byte, error) {
	proofs := make([]RoomKeyGrantBatchRecipientProof, 0, len(recipients))
	for _, recipient := range recipients {
		if recipient.EncryptedRoomKey == "" {
			return [32]byte{}, ErrInvalidSealed
		}
		hash := sha256.Sum256([]byte(recipient.EncryptedRoomKey))
		proofs = append(proofs, RoomKeyGrantBatchRecipientProof{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EnvelopeHash: hex.EncodeToString(hash[:]),
		})
	}
	return RoomKeyGrantBatchHashFromProof(actorUserID, batchID, proofs)
}

// RoomKeyGrantBatchHashFromProof reconstructs the canonical digest from public
// envelope hashes, so recipients can verify the signature without other keys.
func RoomKeyGrantBatchHashFromProof(actorUserID, batchID string, recipients []RoomKeyGrantBatchRecipientProof) ([32]byte, error) {
	if actorUserID == "" || batchID == "" || len(actorUserID) > 256 || len(batchID) > 128 || len(recipients) == 0 || len(recipients) > 2000 {
		return [32]byte{}, ErrInvalidSealed
	}
	ordered := append([]RoomKeyGrantBatchRecipientProof(nil), recipients...)
	sort.Slice(ordered, func(i, j int) bool {
		if ordered[i].Epoch != ordered[j].Epoch {
			return ordered[i].Epoch < ordered[j].Epoch
		}
		if ordered[i].RecipientType != ordered[j].RecipientType {
			return ordered[i].RecipientType < ordered[j].RecipientType
		}
		return ordered[i].RecipientID < ordered[j].RecipientID
	})

	transcript := []byte("hypercord:room-key-grant-batch:v1\x00")
	batchRecipientType, batchRecipientID := ordered[0].RecipientType, ordered[0].RecipientID
	var err error
	for _, field := range []string{GlobalRoomScope, batchID, actorUserID} {
		transcript, err = appendContextField(transcript, field)
		if err != nil {
			return [32]byte{}, err
		}
	}
	var count [4]byte
	binary.BigEndian.PutUint32(count[:], uint32(len(ordered)))
	transcript = append(transcript, count[:]...)
	for i, recipient := range ordered {
		if recipient.Epoch < 1 || (recipient.RecipientType != "user" && recipient.RecipientType != "mcp") || recipient.RecipientID == "" || len(recipient.RecipientID) > 256 {
			return [32]byte{}, ErrInvalidSealed
		}
		if recipient.RecipientType != batchRecipientType || recipient.RecipientID != batchRecipientID {
			return [32]byte{}, ErrInvalidSealed
		}
		if i > 0 && recipient.Epoch == ordered[i-1].Epoch && recipient.RecipientType == ordered[i-1].RecipientType && recipient.RecipientID == ordered[i-1].RecipientID {
			return [32]byte{}, ErrInvalidSealed
		}
		envelopeHash, err := hex.DecodeString(recipient.EnvelopeHash)
		if err != nil || len(envelopeHash) != sha256.Size {
			return [32]byte{}, ErrInvalidSealed
		}
		var recipientEpoch [8]byte
		binary.BigEndian.PutUint64(recipientEpoch[:], uint64(recipient.Epoch))
		transcript = append(transcript, recipientEpoch[:]...)
		transcript, err = appendContextField(transcript, recipient.RecipientType)
		if err != nil {
			return [32]byte{}, err
		}
		transcript, err = appendContextField(transcript, recipient.RecipientID)
		if err != nil {
			return [32]byte{}, err
		}
		transcript = append(transcript, envelopeHash...)
	}
	return sha256.Sum256(transcript), nil
}

// RoomKeyGrantBatchSigningMessage prevents grant-batch signatures from being
// replayed as account, voice, or epoch-transition signatures.
func RoomKeyGrantBatchSigningMessage(grantHash [32]byte) []byte {
	message := []byte("hypercord:room-key-grant-batch-signature:v1\x00")
	return append(message, grantHash[:]...)
}

func VerifyRoomKeyGrantBatchSignature(publicKey []byte, grantHash [32]byte, signature []byte) error {
	if len(publicKey) != ed25519.PublicKeySize || len(signature) != ed25519.SignatureSize {
		return ErrInvalidKey
	}
	if !ed25519.Verify(ed25519.PublicKey(publicKey), RoomKeyGrantBatchSigningMessage(grantHash), signature) {
		return errors.New("e2ee: invalid room-key grant-batch signature")
	}
	return nil
}
