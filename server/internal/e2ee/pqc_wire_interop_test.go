package e2ee

import (
	"bytes"
	"encoding/base64"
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

func TestPQCWireInteropV3GoAndWebEnvelopes(t *testing.T) {
	raw, err := os.ReadFile("testdata/pqc-wire-interop-v3.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		IdentitySeed string `json:"identity_seed"`
		MLKEMSeed    string `json:"mlkem_seed"`
		RoomKey      string `json:"room_key"`
		Context      struct {
			RoomScope     string `json:"room_scope"`
			Epoch         int    `json:"epoch"`
			RecipientType string `json:"recipient_type"`
			RecipientID   string `json:"recipient_id"`
		} `json:"context"`
		Envelopes map[string]json.RawMessage `json:"envelopes"`
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	decode := func(value string) []byte {
		decoded, err := base64.RawURLEncoding.DecodeString(value)
		if err != nil {
			t.Fatal(err)
		}
		return decoded
	}
	identitySeed, mlkemSeed, expectedRoomKey := decode(fixture.IdentitySeed), decode(fixture.MLKEMSeed), decode(fixture.RoomKey)
	context := RoomKeyContext{RoomScope: fixture.Context.RoomScope, Epoch: fixture.Context.Epoch, RecipientType: fixture.Context.RecipientType, RecipientID: fixture.Context.RecipientID}
	if len(fixture.Envelopes) != 2 {
		t.Fatalf("expected Go and Web v3 envelopes, got %d", len(fixture.Envelopes))
	}
	for producer, envelope := range fixture.Envelopes {
		t.Run(producer, func(t *testing.T) {
			sealed := string(envelope)
			version, err := ValidateSealedRoomKeyEnvelope(sealed)
			if err != nil || version != 3 {
				t.Fatalf("validate v3 envelope: version=%d err=%v", version, err)
			}
			if err := ValidateRoomKeyEnvelopeV3ForContext(sealed, context); err != nil {
				t.Fatalf("validate v3 context: %v", err)
			}
			actual, err := UnsealRoomKeyAny(sealed, identitySeed, mlkemSeed, context)
			if err != nil {
				t.Fatalf("unseal %s-produced v3 envelope: %v", producer, err)
			}
			if !bytes.Equal(actual, expectedRoomKey) {
				t.Fatalf("%s-produced v3 envelope yielded wrong room key", producer)
			}
		})
	}
}
