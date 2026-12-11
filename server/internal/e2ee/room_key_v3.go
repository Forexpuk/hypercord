package e2ee

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/mlkem"
	"crypto/rand"
	"crypto/sha512"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
)

const (
	// GlobalRoomScope identifies the single room-key namespace currently used by HyperCord.
	GlobalRoomScope = "global"
	// RoomKeySealAlgV3X25519 is the context-bound classical envelope for non-PQC recipients.
	RoomKeySealAlgV3X25519 = "X25519-AES256GCM-SHA384"
	// RoomKeySealAlgV3Hybrid is the context-bound hybrid envelope for PQC-enrolled recipients.
	RoomKeySealAlgV3Hybrid = "X25519-MLKEM1024-AES256GCM-SHA384"
)

type RoomKeyContext struct {
	RoomScope     string
	Epoch         int
	RecipientType string
	RecipientID   string
}

type sealedRoomKeyV3JSON struct {
	V             int    `json:"v"`
	Alg           string `json:"alg"`
	RoomScope     string `json:"room_scope"`
	Epoch         int    `json:"epoch"`
	RecipientType string `json:"recipient_type"`
	RecipientID   string `json:"recipient_id"`
	EPK           string `json:"epk"`
	KemCT         string `json:"kem_ct,omitempty"`
	N             string `json:"n"`
	C             string `json:"c"`
}

func validateRoomKeyContext(ctx RoomKeyContext) error {
	if ctx.RoomScope == "" || len(ctx.RoomScope) > 128 || ctx.Epoch < 1 || ctx.RecipientID == "" || len(ctx.RecipientID) > 256 {
		return ErrInvalidSealed
	}
	if ctx.RecipientType != "user" && ctx.RecipientType != "mcp" {
		return ErrInvalidSealed
	}
	return nil
}

func appendContextField(dst []byte, value string) ([]byte, error) {
	if len(value) > 0xffff {
		return nil, ErrInvalidSealed
	}
	var length [4]byte
	binary.BigEndian.PutUint32(length[:], uint32(len(value)))
	dst = append(dst, length[:]...)
	dst = append(dst, []byte(value)...)
	return dst, nil
}

// RoomKeyContextAAD returns the canonical, cross-language v3 context transcript.
// The format is domain || len(alg)||alg || len(scope)||scope || uint64(epoch) ||
// len(type)||type || len(id)||id, with all lengths and integers big-endian.
func RoomKeyContextAAD(ctx RoomKeyContext, alg string) ([]byte, error) {
	if err := validateRoomKeyContext(ctx); err != nil {
		return nil, err
	}
	if alg != RoomKeySealAlgV3X25519 && alg != RoomKeySealAlgV3Hybrid {
		return nil, ErrInvalidSealed
	}
	aad := []byte("hypercord:room-key-envelope:v3\x00")
	var err error
	if aad, err = appendContextField(aad, alg); err != nil {
		return nil, err
	}
	if aad, err = appendContextField(aad, ctx.RoomScope); err != nil {
		return nil, err
	}
	var epoch [8]byte
	binary.BigEndian.PutUint64(epoch[:], uint64(ctx.Epoch))
	aad = append(aad, epoch[:]...)
	if aad, err = appendContextField(aad, ctx.RecipientType); err != nil {
		return nil, err
	}
	if aad, err = appendContextField(aad, ctx.RecipientID); err != nil {
		return nil, err
	}
	return aad, nil
}

func v3Salt(ephemeralPublic, kemCiphertext []byte) []byte {
	input := append([]byte(nil), ephemeralPublic...)
	if len(kemCiphertext) > 0 {
		kemHash := sha512.Sum384(kemCiphertext)
		input = append(input, kemHash[:]...)
	}
	salt := sha512.Sum384(input)
	return salt[:]
}

// SealRoomKeyV3 wraps a room key with an authenticated recipient/epoch context.
// A non-empty ML-KEM public key selects the hybrid X25519 + ML-KEM-1024 mode;
// otherwise the envelope uses X25519-only v3 for legacy non-PQC recipients.
func SealRoomKeyV3(roomKey32, recipientX25519Pub32, recipientMLKEM1024Pub []byte, ctx RoomKeyContext) (string, error) {
	if len(roomKey32) != KeySize || len(recipientX25519Pub32) != KeySize {
		return "", ErrInvalidKey
	}
	curve := ecdh.X25519()
	recipientX25519, err := curve.NewPublicKey(recipientX25519Pub32)
	if err != nil {
		return "", ErrInvalidKey
	}
	ephemeralPrivate, err := curve.GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	ephemeralPublic := ephemeralPrivate.PublicKey().Bytes()
	x25519Secret, err := ephemeralPrivate.ECDH(recipientX25519)
	if err != nil {
		return "", err
	}

	alg := RoomKeySealAlgV3X25519
	ikm := append([]byte(nil), x25519Secret...)
	var kemCiphertext []byte
	if len(recipientMLKEM1024Pub) > 0 {
		kemPublic, err := mlkem.NewEncapsulationKey1024(recipientMLKEM1024Pub)
		if err != nil {
			return "", fmt.Errorf("%w: invalid ML-KEM-1024 public key", ErrInvalidKey)
		}
		mlkemSecret, ciphertext := kemPublic.Encapsulate()
		alg = RoomKeySealAlgV3Hybrid
		ikm = append(ikm, mlkemSecret...)
		kemCiphertext = ciphertext
	}
	aad, err := RoomKeyContextAAD(ctx, alg)
	if err != nil {
		return "", err
	}
	wrapKey, err := hkdf.Key(sha512.New384, ikm, v3Salt(ephemeralPublic, kemCiphertext), string(aad), KeySize)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(wrapKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, AESGCMNonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	ciphertext := gcm.Seal(nil, nonce, roomKey32, aad)
	payload := sealedRoomKeyV3JSON{
		V:             3,
		Alg:           alg,
		RoomScope:     ctx.RoomScope,
		Epoch:         ctx.Epoch,
		RecipientType: ctx.RecipientType,
		RecipientID:   ctx.RecipientID,
		EPK:           base64.RawURLEncoding.EncodeToString(ephemeralPublic),
		N:             base64.RawURLEncoding.EncodeToString(nonce),
		C:             base64.RawURLEncoding.EncodeToString(ciphertext),
	}
	if len(kemCiphertext) > 0 {
		payload.KemCT = base64.RawURLEncoding.EncodeToString(kemCiphertext)
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

func validateRoomKeyEnvelopeV3(payload sealedRoomKeyV3JSON) error {
	ctx := RoomKeyContext{RoomScope: payload.RoomScope, Epoch: payload.Epoch, RecipientType: payload.RecipientType, RecipientID: payload.RecipientID}
	if err := validateRoomKeyContext(ctx); err != nil {
		return err
	}
	if _, err := RoomKeyContextAAD(ctx, payload.Alg); err != nil {
		return err
	}
	ephemeralPublic, err := decodeB64URL(payload.EPK)
	if err != nil || len(ephemeralPublic) != KeySize || ValidateX25519PublicKey(ephemeralPublic) != nil {
		return ErrInvalidSealed
	}
	switch payload.Alg {
	case RoomKeySealAlgV3X25519:
		if payload.KemCT != "" {
			return ErrInvalidSealed
		}
	case RoomKeySealAlgV3Hybrid:
		kemCiphertext, err := decodeB64URL(payload.KemCT)
		if err != nil || len(kemCiphertext) != mlkem.CiphertextSize1024 {
			return ErrInvalidSealed
		}
	default:
		return ErrInvalidSealed
	}
	nonce, err := decodeB64URL(payload.N)
	if err != nil || len(nonce) != AESGCMNonceSize {
		return ErrInvalidSealed
	}
	ciphertext, err := decodeB64URL(payload.C)
	if err != nil || len(ciphertext) != KeySize+16 {
		return ErrInvalidSealed
	}
	return nil
}

// ValidateRoomKeyEnvelopeV3ForContext rejects a structurally valid v3 envelope
// if its authenticated context does not match the database recipient row.
func ValidateRoomKeyEnvelopeV3ForContext(sealedJSON string, expected RoomKeyContext) error {
	if err := validateRoomKeyContext(expected); err != nil {
		return err
	}
	version, err := ValidateSealedRoomKeyEnvelope(sealedJSON)
	if err != nil || version != 3 {
		return ErrInvalidSealed
	}
	var payload sealedRoomKeyV3JSON
	if err := json.Unmarshal([]byte(sealedJSON), &payload); err != nil || payload.V != 3 {
		return ErrInvalidSealed
	}
	if err := validateRoomKeyEnvelopeV3(payload); err != nil {
		return err
	}
	if payload.RoomScope != expected.RoomScope || payload.Epoch != expected.Epoch || payload.RecipientType != expected.RecipientType || payload.RecipientID != expected.RecipientID {
		return ErrInvalidSealed
	}
	return nil
}

// ValidateRoomKeyEnvelopeV3ForRecipient enforces the v3 context and the
// recipient's negotiated classical/hybrid capability.
func ValidateRoomKeyEnvelopeV3ForRecipient(sealedJSON string, expected RoomKeyContext, requireHybrid bool) error {
	if err := ValidateRoomKeyEnvelopeV3ForContext(sealedJSON, expected); err != nil {
		return err
	}
	var payload sealedRoomKeyV3JSON
	if err := json.Unmarshal([]byte(sealedJSON), &payload); err != nil {
		return ErrInvalidSealed
	}
	if requireHybrid != (payload.Alg == RoomKeySealAlgV3Hybrid) {
		return ErrInvalidSealed
	}
	return nil
}

// UnsealRoomKeyV3 decrypts a v3 envelope only when its authenticated context
// exactly matches the caller's expected room scope, epoch and recipient.
func UnsealRoomKeyV3(sealedJSON string, identityPriv32, mlkemSeed64 []byte, expected RoomKeyContext) ([]byte, error) {
	if len(identityPriv32) != KeySize {
		return nil, ErrInvalidKey
	}
	if err := ValidateRoomKeyEnvelopeV3ForContext(sealedJSON, expected); err != nil {
		return nil, err
	}
	var payload sealedRoomKeyV3JSON
	if err := json.Unmarshal([]byte(sealedJSON), &payload); err != nil {
		return nil, ErrInvalidSealed
	}
	ephemeralPublic, err := decodeB64URL(payload.EPK)
	if err != nil || len(ephemeralPublic) != KeySize {
		return nil, ErrInvalidSealed
	}
	nonce, err := decodeB64URL(payload.N)
	if err != nil || len(nonce) != AESGCMNonceSize {
		return nil, ErrInvalidSealed
	}
	ciphertext, err := decodeB64URL(payload.C)
	if err != nil || len(ciphertext) != KeySize+16 {
		return nil, ErrInvalidSealed
	}
	curve := ecdh.X25519()
	identityPrivate, err := curve.NewPrivateKey(identityPriv32)
	if err != nil {
		return nil, ErrInvalidKey
	}
	ephemeralPublicKey, err := curve.NewPublicKey(ephemeralPublic)
	if err != nil {
		return nil, ErrInvalidSealed
	}
	x25519Secret, err := identityPrivate.ECDH(ephemeralPublicKey)
	if err != nil {
		return nil, err
	}
	ikm := append([]byte(nil), x25519Secret...)
	var kemCiphertext []byte
	switch payload.Alg {
	case RoomKeySealAlgV3X25519:
		if payload.KemCT != "" {
			return nil, ErrInvalidSealed
		}
	case RoomKeySealAlgV3Hybrid:
		if len(mlkemSeed64) != 64 {
			return nil, ErrInvalidKey
		}
		kemCiphertext, err = decodeB64URL(payload.KemCT)
		if err != nil || len(kemCiphertext) != mlkem.CiphertextSize1024 {
			return nil, ErrInvalidSealed
		}
		decapsulationKey, err := mlkem.NewDecapsulationKey1024(mlkemSeed64)
		if err != nil {
			return nil, err
		}
		mlkemSecret, err := decapsulationKey.Decapsulate(kemCiphertext)
		if err != nil {
			return nil, err
		}
		ikm = append(ikm, mlkemSecret...)
	default:
		return nil, ErrInvalidSealed
	}
	aad, err := RoomKeyContextAAD(expected, payload.Alg)
	if err != nil {
		return nil, err
	}
	wrapKey, err := hkdf.Key(sha512.New384, ikm, v3Salt(ephemeralPublic, kemCiphertext), string(aad), KeySize)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(wrapKey)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	roomKey, err := gcm.Open(nil, nonce, ciphertext, aad)
	if err != nil || len(roomKey) != KeySize {
		return nil, errors.New("e2ee: v3 room-key context authentication failed")
	}
	return roomKey, nil
}
