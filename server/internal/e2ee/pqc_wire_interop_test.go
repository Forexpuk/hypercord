package e2ee

import (
	"bytes"
	"encoding/json"
	"os"
	"reflect"
	"strings"
	"testing"
)

// The fixture is public synthetic data, generated once using the production
// Go and TypeScript writers. Never regenerate it during a reader test.
type wireInteropMessage struct {
	Ciphertext string `json:"ciphertext"`
	Nonce      string `json:"nonce"`
}
type wireInteropFixture struct {
	SealV2    string             `json:"seal_v2"`
	MessageV1 wireInteropMessage `json:"message_v1"`
	MessageV3 wireInteropMessage `json:"message_v3"`
}

func TestPQCWireInteropFixtures(t *testing.T) {
	raw, err := os.ReadFile("testdata/pqc-wire-interop.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures map[string]wireInteropFixture
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	if len(fixtures) != 2 {
		t.Fatal("expected exactly two fixture producers")
	}
	room, identity, seed := make([]byte, 32), make([]byte, 32), make([]byte, 64)
	for i := range room {
		room[i] = byte(i)
		identity[i] = byte(0x20 + i)
	}
	for i := range seed {
		seed[i] = byte(0x10 + i)
	}
	expected := map[string]any{
		"text":     "HyperCord: 日本語 · 🔐 " + strings.Repeat("a", 260),
		"sequence": float64(7),
		"tags":     []any{"compatibility", "fixture"},
		"detail":   map[string]any{"ok": true},
	}
	for _, producer := range []string{"go", "web"} {
		f, ok := fixtures[producer]
		if !ok {
			t.Fatalf("missing producer %s", producer)
		}
		t.Run(producer+"/hybrid", func(t *testing.T) {
			recovered, err := UnsealRoomKeyHybridV2(f.SealV2, identity, seed)
			if err != nil || !bytes.Equal(recovered, room) {
				t.Fatalf("hybrid fixture did not recover expected room key: %v", err)
			}
			recovered, err = UnsealRoomKeyAny(f.SealV2, identity, seed)
			if err != nil || !bytes.Equal(recovered, room) {
				t.Fatalf("hybrid dispatch did not recover expected room key: %v", err)
			}
		})
		for _, version := range []struct {
			name    string
			message wireInteropMessage
		}{{"v1", f.MessageV1}, {"v3", f.MessageV3}} {
			t.Run(producer+"/"+version.name, func(t *testing.T) {
				body, err := DecryptMessageAny(room, "wire-fixture", "device-"+producer, 7, version.message.Ciphertext, version.message.Nonce)
				if err != nil || !reflect.DeepEqual(body, expected) {
					t.Fatalf("message fixture did not recover expected body: %v", err)
				}
			})
		}
	}
}
