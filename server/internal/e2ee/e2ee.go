package e2ee

import (
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"

	"golang.org/x/crypto/chacha20poly1305"
)

const (
	// KeySize is the 32-byte symmetric key length used across HyperCord E2EE.
	KeySize = 32
	// NonceSize is the 24-byte XChaCha20-Poly1305 nonce length.
	NonceSize = chacha20poly1305.NonceSizeX
	padBlock  = 256
)

var (
	ErrInvalidKey     = errors.New("e2ee: key must be 32 bytes")
	ErrInvalidPadding = errors.New("e2ee: invalid padded block")
	ErrInvalidSealed  = errors.New("e2ee: invalid sealed room key")
)

// Pad256 prepends a 4-byte big-endian length prefix and zero-pads to a 256-byte boundary,
// matching web/src/lib/crypto.ts pad256 wire-for-wire.
func Pad256(data []byte) []byte {
	total := ((len(data) + 4 + padBlock - 1) / padBlock) * padBlock
	if total < padBlock {
		total = padBlock
	}
	out := make([]byte, total)
	binary.BigEndian.PutUint32(out[:4], uint32(len(data)))
	copy(out[4:], data)
	return out
}

// Unpad256 recovers the plaintext bytes from a 256-byte-padded block.
func Unpad256(padded []byte) ([]byte, error) {
	if len(padded) < 4 || len(padded)%padBlock != 0 {
		return nil, ErrInvalidPadding
	}
	n := int(binary.BigEndian.Uint32(padded[:4]))
	if n < 0 || 4+n > len(padded) {
		return nil, ErrInvalidPadding
	}
	out := make([]byte, n)
	copy(out, padded[4:4+n])
	return out, nil
}

// DeriveSubkey derives a 32-byte domain-separated subkey using HKDF-SHA256,
// matching web/src/lib/crypto.ts deriveSubkey.
func DeriveSubkey(roomKey []byte, context8 string, subkeyID int, salt []byte) ([]byte, error) {
	if len(roomKey) != KeySize {
		return nil, ErrInvalidKey
	}
	info := fmt.Sprintf("%s:%d", context8, subkeyID)
	return hkdf.Key(sha256.New, roomKey, salt, info, KeySize)
}

// EncryptMessage encrypts a chat message body with XChaCha20-Poly1305 using the
// room key's hc_msg01:1 subkey and AAD "<messageID>|<senderDeviceID>|<epoch>".
func EncryptMessage(roomKey []byte, messageID, senderDeviceID string, epoch int, body map[string]any) (ciphertextB64, nonceB64 string, err error) {
	msgKey, err := DeriveSubkey(roomKey, "hc_msg01", 1, nil)
	if err != nil {
		return "", "", err
	}
	aead, err := chacha20poly1305.NewX(msgKey)
	if err != nil {
		return "", "", err
	}
	plainJSON, err := json.Marshal(body)
	if err != nil {
		return "", "", err
	}
	nonce := make([]byte, NonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return "", "", err
	}
	aad := []byte(fmt.Sprintf("%s|%s|%d", messageID, senderDeviceID, epoch))
	padded := Pad256(plainJSON)
	ct := aead.Seal(nil, nonce, padded, aad)
	return base64.RawURLEncoding.EncodeToString(ct), base64.RawURLEncoding.EncodeToString(nonce), nil
}

// DecryptMessage authenticates and decrypts a chat message envelope using the
// room key's hc_msg01:1 subkey and AAD "<messageID>|<senderDeviceID>|<epoch>".
func DecryptMessage(roomKey []byte, messageID, senderDeviceID string, epoch int, ciphertextB64, nonceB64 string) (map[string]any, error) {
	msgKey, err := DeriveSubkey(roomKey, "hc_msg01", 1, nil)
	if err != nil {
		return nil, err
	}
	aead, err := chacha20poly1305.NewX(msgKey)
	if err != nil {
		return nil, err
	}
	nonce, err := decodeB64URL(nonceB64)
	if err != nil || len(nonce) != NonceSize {
		return nil, errors.New("e2ee: invalid nonce")
	}
	ct, err := decodeB64URL(ciphertextB64)
	if err != nil {
		return nil, errors.New("e2ee: invalid ciphertext")
	}
	aad := []byte(fmt.Sprintf("%s|%s|%d", messageID, senderDeviceID, epoch))
	padded, err := aead.Open(nil, nonce, ct, aad)
	if err != nil {
		return nil, err
	}
	raw, err := Unpad256(padded)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

type sealedRoomKeyJSON struct {
	EPK string `json:"epk"`
	N   string `json:"n"`
	C   string `json:"c"`
}

// SealRoomKey wraps a 32-byte room key for an X25519 recipient public key,
// matching web/src/lib/crypto.ts sealRoomKey ("hc-seal-v1").
func SealRoomKey(roomKey, recipientPub []byte) (string, error) {
	if len(roomKey) != KeySize || len(recipientPub) != KeySize {
		return "", ErrInvalidKey
	}
	curve := ecdh.X25519()
	recipPub, err := curve.NewPublicKey(recipientPub)
	if err != nil {
		return "", err
	}
	ephPriv, err := curve.GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	ephPub := ephPriv.PublicKey().Bytes()
	shared, err := ephPriv.ECDH(recipPub)
	if err != nil {
		return "", err
	}
	wrapKey, err := hkdf.Key(sha256.New, shared, ephPub, "hc-seal-v1", KeySize)
	if err != nil {
		return "", err
	}
	aead, err := chacha20poly1305.NewX(wrapKey)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, NonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}
	ct := aead.Seal(nil, nonce, roomKey, ephPub)
	payload := sealedRoomKeyJSON{
		EPK: base64.RawURLEncoding.EncodeToString(ephPub),
		N:   base64.RawURLEncoding.EncodeToString(nonce),
		C:   base64.RawURLEncoding.EncodeToString(ct),
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// UnsealRoomKey decrypts a sealed room key JSON payload using the recipient's 32-byte X25519 private key.
func UnsealRoomKey(sealedJSON string, identityPriv32 []byte) ([]byte, error) {
	if len(identityPriv32) != KeySize {
		return nil, ErrInvalidKey
	}
	var payload sealedRoomKeyJSON
	if err := json.Unmarshal([]byte(sealedJSON), &payload); err != nil {
		return nil, ErrInvalidSealed
	}
	epkBytes, err := decodeB64URL(payload.EPK)
	if err != nil || len(epkBytes) != KeySize {
		return nil, ErrInvalidSealed
	}
	nonce, err := decodeB64URL(payload.N)
	if err != nil || len(nonce) != NonceSize {
		return nil, ErrInvalidSealed
	}
	ct, err := decodeB64URL(payload.C)
	if err != nil {
		return nil, ErrInvalidSealed
	}
	curve := ecdh.X25519()
	priv, err := curve.NewPrivateKey(identityPriv32)
	if err != nil {
		return nil, err
	}
	ephPub, err := curve.NewPublicKey(epkBytes)
	if err != nil {
		return nil, ErrInvalidSealed
	}
	shared, err := priv.ECDH(ephPub)
	if err != nil {
		return nil, err
	}
	wrapKey, err := hkdf.Key(sha256.New, shared, epkBytes, "hc-seal-v1", KeySize)
	if err != nil {
		return nil, err
	}
	aead, err := chacha20poly1305.NewX(wrapKey)
	if err != nil {
		return nil, err
	}
	roomKey, err := aead.Open(nil, nonce, ct, epkBytes)
	if err != nil {
		return nil, err
	}
	if len(roomKey) != KeySize {
		return nil, ErrInvalidKey
	}
	return roomKey, nil
}

func decodeB64URL(s string) ([]byte, error) {
	if b, err := base64.RawURLEncoding.DecodeString(s); err == nil {
		return b, nil
	}
	return base64.StdEncoding.DecodeString(s)
}
