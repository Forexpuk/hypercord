package e2ee

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/binary"
	"errors"
)

const voiceMediaKeyDistributionDomain = "hypercord:voice-media-key-distribution:v1\x00"

type VoiceMediaKeyDistribution struct {
	ChannelID         string
	SenderUserID      string
	SenderDeviceID    string
	RecipientUserID   string
	RecipientDeviceID string
	Epoch             uint64
	SealedKey         string
	RevokeOldKeys     bool
}

// VoiceMediaKeyDistributionMessage binds an encrypted voice media key to its
// exact channel, epoch, sender session, recipient session, and rotation policy.
// The envelope hash prevents substitution without the sender's auth private key.
func VoiceMediaKeyDistributionMessage(distribution VoiceMediaKeyDistribution) ([]byte, error) {
	if distribution.ChannelID == "" || len(distribution.ChannelID) > 128 ||
		distribution.SenderUserID == "" || len(distribution.SenderUserID) > 128 ||
		distribution.SenderDeviceID == "" || len(distribution.SenderDeviceID) > 256 ||
		distribution.RecipientUserID == "" || len(distribution.RecipientUserID) > 128 ||
		distribution.RecipientDeviceID == "" || len(distribution.RecipientDeviceID) > 256 ||
		distribution.Epoch == 0 || distribution.SealedKey == "" || len(distribution.SealedKey) > 8192 {
		return nil, errors.New("invalid voice media-key distribution transcript")
	}
	message := []byte(voiceMediaKeyDistributionDomain)
	for _, field := range []string{
		distribution.ChannelID,
		distribution.SenderUserID,
		distribution.SenderDeviceID,
		distribution.RecipientUserID,
		distribution.RecipientDeviceID,
	} {
		message = appendAccountKeyRecordField(message, []byte(field))
	}
	var epoch [8]byte
	binary.BigEndian.PutUint64(epoch[:], distribution.Epoch)
	message = append(message, epoch[:]...)
	envelopeHash := sha256.Sum256([]byte(distribution.SealedKey))
	message = append(message, envelopeHash[:]...)
	if distribution.RevokeOldKeys {
		message = append(message, 1)
	} else {
		message = append(message, 0)
	}
	return message, nil
}

func VerifyVoiceMediaKeyDistribution(publicKey []byte, distribution VoiceMediaKeyDistribution, signature []byte) error {
	if len(publicKey) != ed25519.PublicKeySize || len(signature) != ed25519.SignatureSize {
		return errors.New("invalid voice media-key distribution authentication key or signature length")
	}
	message, err := VoiceMediaKeyDistributionMessage(distribution)
	if err != nil {
		return err
	}
	if !ed25519.Verify(ed25519.PublicKey(publicKey), message, signature) {
		return errors.New("invalid voice media-key distribution signature")
	}
	return nil
}
