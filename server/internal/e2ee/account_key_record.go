package e2ee

import (
	"crypto/ed25519"
	"encoding/binary"
	"errors"
)

const accountKeyRecordDomain = "hypercord:account-key-record:v1\x00"

// AccountKeyRecordMessage returns the canonical, domain-separated transcript
// signed by an account's Ed25519 authentication key. It binds the account ID,
// generation, protocol suite, X25519 identity key, and optional ML-KEM-1024 key.
func AccountKeyRecordMessage(userID string, generation uint64, identityPub, pqcPub []byte) ([]byte, error) {
	if userID == "" || len(userID) > 128 || generation == 0 {
		return nil, errors.New("invalid account key record identity or generation")
	}
	if err := ValidateX25519PublicKey(identityPub); err != nil {
		return nil, errors.New("invalid account X25519 identity public key")
	}
	if len(pqcPub) != 0 {
		if len(pqcPub) != 1568 || ValidateMLKEM1024PublicKey(pqcPub) != nil {
			return nil, errors.New("invalid account ML-KEM-1024 public key")
		}
	}

	message := make([]byte, 0, len(accountKeyRecordDomain)+4+len(userID)+8+4+len("hc-seal-v3")+4+len(identityPub)+4+len(pqcPub))
	message = append(message, accountKeyRecordDomain...)
	message = appendAccountKeyRecordField(message, []byte(userID))
	var encodedGeneration [8]byte
	binary.BigEndian.PutUint64(encodedGeneration[:], generation)
	message = append(message, encodedGeneration[:]...)
	message = appendAccountKeyRecordField(message, []byte("hc-seal-v3"))
	message = appendAccountKeyRecordField(message, identityPub)
	message = appendAccountKeyRecordField(message, pqcPub)
	return message, nil
}

func appendAccountKeyRecordField(dst, value []byte) []byte {
	var length [4]byte
	binary.BigEndian.PutUint32(length[:], uint32(len(value)))
	dst = append(dst, length[:]...)
	return append(dst, value...)
}

// VerifyAccountKeyRecord validates the supported generation/capability pairing
// and verifies the account's self-signature over its canonical public-key
// transcript. A valid signature proves possession of the account auth key; it
// does not establish first-contact trust in that key (clients still TOFU-pin it).
func VerifyAccountKeyRecord(userID string, generation uint64, authPub, identityPub, pqcPub, signature []byte) error {
	if len(authPub) != ed25519.PublicKeySize || len(signature) != ed25519.SignatureSize {
		return errors.New("invalid account authentication key or key-record signature length")
	}
	switch generation {
	case 1:
		if len(pqcPub) != 0 {
			return errors.New("generation 1 account key record cannot contain an ML-KEM key")
		}
	case 2:
		if len(pqcPub) != 1568 {
			return errors.New("generation 2 account key record requires an ML-KEM-1024 key")
		}
	default:
		return errors.New("unsupported account key record generation")
	}
	message, err := AccountKeyRecordMessage(userID, generation, identityPub, pqcPub)
	if err != nil {
		return err
	}
	if !ed25519.Verify(ed25519.PublicKey(authPub), message, signature) {
		return errors.New("invalid account key record signature")
	}
	return nil
}

const botAccountKeyRecordDomain = "hypercord:bot-account-key-record:v1\x00"

// BotAccountKeyRecordMessage binds a bot's client-generated identity key to
// the human owner who authorizes it. Bot keys are not self-authenticating: the
// owner signs this transcript with the owner's account authentication key.
func BotAccountKeyRecordMessage(botUserID, ownerUserID string, generation uint64, identityPub, pqcPub []byte) ([]byte, error) {
	if botUserID == "" || len(botUserID) > 128 || ownerUserID == "" || len(ownerUserID) > 128 || botUserID == ownerUserID {
		return nil, errors.New("invalid bot or owner account identity")
	}
	if generation != 1 || len(pqcPub) != 0 {
		return nil, errors.New("unsupported bot account key generation or PQC capability")
	}
	if _, err := AccountKeyRecordMessage(botUserID, generation, identityPub, pqcPub); err != nil {
		return nil, err
	}
	message := make([]byte, 0, len(botAccountKeyRecordDomain)+4+len(botUserID)+4+len(ownerUserID)+8+4+len("hc-seal-v3")+4+len(identityPub)+4)
	message = append(message, botAccountKeyRecordDomain...)
	message = appendAccountKeyRecordField(message, []byte(botUserID))
	message = appendAccountKeyRecordField(message, []byte(ownerUserID))
	var encodedGeneration [8]byte
	binary.BigEndian.PutUint64(encodedGeneration[:], generation)
	message = append(message, encodedGeneration[:]...)
	message = appendAccountKeyRecordField(message, []byte("hc-seal-v3"))
	message = appendAccountKeyRecordField(message, identityPub)
	message = appendAccountKeyRecordField(message, pqcPub)
	return message, nil
}

// VerifyBotAccountKeyRecord verifies a bot identity-key attestation against
// the owner's Ed25519 key. The owner account itself must be verified separately.
func VerifyBotAccountKeyRecord(botUserID, ownerUserID string, generation uint64, ownerAuthPub, identityPub, pqcPub, signature []byte) error {
	if len(ownerAuthPub) != ed25519.PublicKeySize || len(signature) != ed25519.SignatureSize {
		return errors.New("invalid bot owner authentication key or signature length")
	}
	message, err := BotAccountKeyRecordMessage(botUserID, ownerUserID, generation, identityPub, pqcPub)
	if err != nil {
		return err
	}
	if !ed25519.Verify(ed25519.PublicKey(ownerAuthPub), message, signature) {
		return errors.New("invalid bot owner key-record signature")
	}
	return nil
}
