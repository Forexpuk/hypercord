package e2ee

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/binary"
	"testing"
)

func TestPad256AndUnpad256Boundaries(t *testing.T) {
	sizes := []int{0, 1, 251, 252, 253, 507, 508, 509, 1024}
	for _, sz := range sizes {
		in := make([]byte, sz)
		for i := range in {
			in[i] = byte(i%251 + 1)
		}
		padded := Pad256(in)
		if len(padded)%padBlock != 0 || len(padded) < padBlock {
			t.Fatalf("size %d: padded length %d not aligned to 256", sz, len(padded))
		}
		got, err := Unpad256(padded)
		if err != nil {
			t.Fatalf("size %d: unpad failed: %v", sz, err)
		}
		if !bytes.Equal(got, in) {
			t.Fatalf("size %d: roundtrip mismatch", sz)
		}
	}

	// Malformed inputs must fail closed.
	if _, err := Unpad256([]byte{1, 2, 3}); err == nil {
		t.Fatal("expected short block to fail")
	}
	bad := make([]byte, 256)
	binary.BigEndian.PutUint32(bad[:4], 9999)
	if _, err := Unpad256(bad); err == nil {
		t.Fatal("expected out-of-bounds length prefix to fail")
	}
}

func TestEncryptDecryptMessageRoundtripAndAADBinding(t *testing.T) {
	roomKey := make([]byte, KeySize)
	if _, err := rand.Read(roomKey); err != nil {
		t.Fatal(err)
	}
	body := map[string]any{"text": "Hello HyperCord E2EE!", "reply_to": "msg-0"}
	ct, nonce, err := EncryptMessage(roomKey, "msg-1", "dev-1", 3, body)
	if err != nil {
		t.Fatalf("EncryptMessage: %v", err)
	}

	got, err := DecryptMessage(roomKey, "msg-1", "dev-1", 3, ct, nonce)
	if err != nil {
		t.Fatalf("DecryptMessage: %v", err)
	}
	if got["text"] != "Hello HyperCord E2EE!" || got["reply_to"] != "msg-0" {
		t.Fatalf("decrypted body mismatch: %#v", got)
	}

	// Wrong AAD fields must fail authentication.
	if _, err := DecryptMessage(roomKey, "msg-2", "dev-1", 3, ct, nonce); err == nil {
		t.Fatal("expected wrong messageID to fail")
	}
	if _, err := DecryptMessage(roomKey, "msg-1", "dev-2", 3, ct, nonce); err == nil {
		t.Fatal("expected wrong deviceID to fail")
	}
	if _, err := DecryptMessage(roomKey, "msg-1", "dev-1", 4, ct, nonce); err == nil {
		t.Fatal("expected wrong epoch to fail")
	}

	// Tampered ciphertext or wrong key must fail.
	wrongKey := make([]byte, KeySize)
	if _, err := DecryptMessage(wrongKey, "msg-1", "dev-1", 3, ct, nonce); err == nil {
		t.Fatal("expected wrong key to fail")
	}
	rawCT, _ := base64.RawURLEncoding.DecodeString(ct)
	rawCT[0] ^= 0xff
	if _, err := DecryptMessage(roomKey, "msg-1", "dev-1", 3, base64.RawURLEncoding.EncodeToString(rawCT), nonce); err == nil {
		t.Fatal("expected tampered ciphertext to fail")
	}
}

func TestSealAndUnsealRoomKey(t *testing.T) {
	curve := ecdh.X25519()
	alicePriv, err := curve.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	bobPriv, err := curve.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	roomKey := make([]byte, KeySize)
	if _, err := rand.Read(roomKey); err != nil {
		t.Fatal(err)
	}

	sealed, err := SealRoomKey(roomKey, alicePriv.PublicKey().Bytes())
	if err != nil {
		t.Fatalf("SealRoomKey: %v", err)
	}
	unsealed, err := UnsealRoomKey(sealed, alicePriv.Bytes())
	if err != nil {
		t.Fatalf("UnsealRoomKey: %v", err)
	}
	if !bytes.Equal(unsealed, roomKey) {
		t.Fatal("unsealed room key mismatch")
	}
	if _, err := UnsealRoomKey(sealed, bobPriv.Bytes()); err == nil {
		t.Fatal("expected wrong recipient private key to fail")
	}
}
