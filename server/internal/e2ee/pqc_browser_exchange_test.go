package e2ee

import (
	"bytes"
	"crypto/ecdh"
	"crypto/mlkem"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// TestPQCBrowserWireExchange is the Go half of the opt-in real Firefox
// helper exchange. It only handles public synthetic inputs in a test directory.
func TestPQCBrowserWireExchange(t *testing.T) {
	dir := os.Getenv("HC_TEST_CRYPTO_WIRE_DIR")
	if dir == "" {
		t.Skip("run HC_CRYPTO_WIRE_EXCHANGE=1 npm run test:e2e:client-flows from web")
	}
	room, identity, seed := make([]byte, 32), make([]byte, 32), make([]byte, 64)
	for i := range room {
		room[i] = byte(i)
		identity[i] = byte(0x20 + i)
	}
	for i := range seed {
		seed[i] = byte(0x10 + i)
	}
	expected := map[string]any{"text": "HyperCord: 日本語 · 🔐 " + strings.Repeat("a", 260), "sequence": float64(7), "tags": []any{"compatibility", "fixture"}, "detail": map[string]any{"ok": true}}
	switch os.Getenv("HC_TEST_CRYPTO_WIRE_PHASE") {
	case "generate":
		priv, err := ecdh.X25519().NewPrivateKey(identity)
		if err != nil {
			t.Fatal(err)
		}
		kem, err := mlkem.NewDecapsulationKey1024(seed)
		if err != nil {
			t.Fatal(err)
		}
		seal, err := SealRoomKeyHybridV2(room, priv.PublicKey().Bytes(), kem.EncapsulationKey().Bytes())
		if err != nil {
			t.Fatal(err)
		}
		c1, n1, err := EncryptMessage(room, "wire-fixture", "device-go", 7, expected)
		if err != nil {
			t.Fatal(err)
		}
		c3, n3, err := EncryptMessageV3(room, "wire-fixture", "device-go", 7, expected)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(wireInteropFixture{SealV2: seal, MessageV1: wireInteropMessage{Ciphertext: c1, Nonce: n1}, MessageV3: wireInteropMessage{Ciphertext: c3, Nonce: n3}})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "go.json"), raw, 0600); err != nil {
			t.Fatal(err)
		}
	case "verify":
		raw, err := os.ReadFile(filepath.Join(dir, "browser.json"))
		if err != nil {
			t.Fatal(err)
		}
		var f wireInteropFixture
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatal(err)
		}
		key, err := UnsealRoomKeyHybridV2(f.SealV2, identity, seed)
		if err != nil || !bytes.Equal(key, room) {
			t.Fatalf("browser hybrid exchange failed: %v", err)
		}
		for _, version := range []struct {
			name      string
			message   wireInteropMessage
			nonceSize int
		}{{"v1", f.MessageV1, NonceSize}, {"v3", f.MessageV3, AESGCMNonceSize}} {
			t.Run(version.name, func(t *testing.T) {
				nonce, err := decodeB64URL(version.message.Nonce)
				if err != nil || len(nonce) != version.nonceSize {
					t.Fatal("unexpected message format")
				}
				body, err := DecryptMessageAny(room, "wire-fixture", "device-browser", 7, version.message.Ciphertext, version.message.Nonce)
				if err != nil || !reflect.DeepEqual(body, expected) {
					t.Fatalf("browser message exchange failed: %v", err)
				}
			})
		}
	default:
		t.Fatal("unknown crypto wire exchange phase")
	}
}
