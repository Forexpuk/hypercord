package e2ee

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"sort"
)

type RoomKeyTransitionRecipient struct {
	Epoch            int
	RecipientType    string
	RecipientID      string
	EncryptedRoomKey string
}

type RoomKeyTransitionRecipientProof struct {
	Epoch         int
	RecipientType string
	RecipientID   string
	EnvelopeHash  string
}

// RoomKeyEpochTransitionHash creates the canonical digest signed by an admin
// for a room-key epoch transition. It covers every user and MCP envelope in
// the request, including historical grants.
func RoomKeyEpochTransitionHash(actorUserID, transitionID string, previousEpoch, epoch int, recipients []RoomKeyTransitionRecipient) ([32]byte, error) {
	proofs := make([]RoomKeyTransitionRecipientProof, 0, len(recipients))
	for _, recipient := range recipients {
		if recipient.EncryptedRoomKey == "" {
			return [32]byte{}, ErrInvalidSealed
		}
		hash := sha256.Sum256([]byte(recipient.EncryptedRoomKey))
		proofs = append(proofs, RoomKeyTransitionRecipientProof{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EnvelopeHash: hex.EncodeToString(hash[:]),
		})
	}
	return RoomKeyEpochTransitionHashFromProof(actorUserID, transitionID, previousEpoch, epoch, proofs)
}

// RoomKeyEpochTransitionHashFromProof reconstructs the canonical transition
// digest using only public envelope hashes. Clients can therefore verify the
// administrator signature without receiving other recipients' ciphertexts.
func RoomKeyEpochTransitionHashFromProof(actorUserID, transitionID string, previousEpoch, epoch int, recipients []RoomKeyTransitionRecipientProof) ([32]byte, error) {
	if actorUserID == "" || transitionID == "" || previousEpoch < 1 || epoch != previousEpoch+1 || len(recipients) == 0 || len(recipients) > 2000 {
		return [32]byte{}, ErrInvalidSealed
	}
	ordered := append([]RoomKeyTransitionRecipientProof(nil), recipients...)
	sort.Slice(ordered, func(i, j int) bool {
		if ordered[i].Epoch != ordered[j].Epoch {
			return ordered[i].Epoch < ordered[j].Epoch
		}
		if ordered[i].RecipientType != ordered[j].RecipientType {
			return ordered[i].RecipientType < ordered[j].RecipientType
		}
		return ordered[i].RecipientID < ordered[j].RecipientID
	})

	transcript := []byte("hypercord:room-key-epoch-transition:v1\x00")
	var err error
	for _, field := range []string{GlobalRoomScope, transitionID, actorUserID} {
		transcript, err = appendContextField(transcript, field)
		if err != nil {
			return [32]byte{}, err
		}
	}
	var epochs [16]byte
	binary.BigEndian.PutUint64(epochs[:8], uint64(previousEpoch))
	binary.BigEndian.PutUint64(epochs[8:], uint64(epoch))
	transcript = append(transcript, epochs[:]...)
	var count [4]byte
	binary.BigEndian.PutUint32(count[:], uint32(len(ordered)))
	transcript = append(transcript, count[:]...)
	for i, recipient := range ordered {
		if recipient.Epoch < 1 || recipient.Epoch > epoch || (recipient.RecipientType != "user" && recipient.RecipientType != "mcp") || recipient.RecipientID == "" {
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

// RoomKeyEpochTransitionSigningMessage domain-separates the Ed25519 signature
// from login signatures and other signed protocol messages.
func RoomKeyEpochTransitionSigningMessage(transitionHash [32]byte) []byte {
	message := []byte("hypercord:room-key-epoch-transition-signature:v1\x00")
	return append(message, transitionHash[:]...)
}

func VerifyRoomKeyEpochTransitionSignature(publicKey []byte, transitionHash [32]byte, signature []byte) error {
	if len(publicKey) != ed25519.PublicKeySize || len(signature) != ed25519.SignatureSize {
		return ErrInvalidKey
	}
	if !ed25519.Verify(ed25519.PublicKey(publicKey), RoomKeyEpochTransitionSigningMessage(transitionHash), signature) {
		return errors.New("e2ee: invalid room-key epoch transition signature")
	}
	return nil
}
