package e2ee

import (
	"bytes"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"testing"
)

func TestRoomKeyV3CanonicalAADAndContextBinding(t *testing.T) {
	ctx := RoomKeyContext{RoomScope: GlobalRoomScope, Epoch: 42, RecipientType: "user", RecipientID: "user-123"}
	aad, err := RoomKeyContextAAD(ctx, RoomKeySealAlgV3Hybrid)
	if err != nil {
		t.Fatal(err)
	}
	const wantAAD = "6879706572636f72643a726f6f6d2d6b65792d656e76656c6f70653a763300000000215832353531392d4d4c4b454d313032342d41455332353647434d2d53484133383400000006676c6f62616c000000000000002a000000047573657200000008757365722d313233"
	if hex.EncodeToString(aad) != wantAAD {
		t.Fatalf("canonical AAD mismatch: %x", aad)
	}

	xPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	roomKey := bytes.Repeat([]byte{0x5a}, KeySize)

	classic, err := SealRoomKeyV3(roomKey, xPriv.PublicKey().Bytes(), nil, ctx)
	if err != nil {
		t.Fatalf("SealRoomKeyV3 classic: %v", err)
	}
	if version, err := ValidateSealedRoomKeyEnvelope(classic); err != nil || version != 3 {
		t.Fatalf("classic v3 envelope version=%d err=%v", version, err)
	}
	got, err := UnsealRoomKeyAny(classic, xPriv.Bytes(), nil, ctx)
	if err != nil || !bytes.Equal(got, roomKey) {
		t.Fatalf("classic v3 unseal: err=%v", err)
	}
	if _, err := UnsealRoomKeyAny(classic, xPriv.Bytes(), nil); err == nil {
		t.Fatal("v3 envelope must not be unsealed without an expected context")
	}

	wrongContexts := []RoomKeyContext{
		{RoomScope: GlobalRoomScope, Epoch: 43, RecipientType: "user", RecipientID: "user-123"},
		{RoomScope: "other-room", Epoch: 42, RecipientType: "user", RecipientID: "user-123"},
		{RoomScope: GlobalRoomScope, Epoch: 42, RecipientType: "user", RecipientID: "other-user"},
		{RoomScope: GlobalRoomScope, Epoch: 42, RecipientType: "mcp", RecipientID: "user-123"},
	}
	for i, wrong := range wrongContexts {
		if _, err := UnsealRoomKeyAny(classic, xPriv.Bytes(), nil, wrong); err == nil {
			t.Fatalf("wrong context %d unexpectedly unsealed v3 envelope", i)
		}
	}

	var changed map[string]any
	if err := json.Unmarshal([]byte(classic), &changed); err != nil {
		t.Fatal(err)
	}
	changed["epoch"] = float64(43)
	changedJSON, err := json.Marshal(changed)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UnsealRoomKeyAny(string(changedJSON), xPriv.Bytes(), nil, ctx); err == nil {
		t.Fatal("tampered epoch in v3 envelope must fail authentication")
	}
}

func TestRoomKeyV3HybridRequiresBothRecipientSecrets(t *testing.T) {
	xPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	seed64, kemPublic, err := GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	roomKey := bytes.Repeat([]byte{0x6b}, KeySize)
	ctx := RoomKeyContext{RoomScope: GlobalRoomScope, Epoch: 9, RecipientType: "user", RecipientID: "pqc-user"}
	sealed, err := SealRoomKeyV3(roomKey, xPriv.PublicKey().Bytes(), kemPublic, ctx)
	if err != nil {
		t.Fatal(err)
	}
	got, err := UnsealRoomKeyV3(sealed, xPriv.Bytes(), seed64, ctx)
	if err != nil || !bytes.Equal(got, roomKey) {
		t.Fatalf("hybrid v3 unseal: err=%v", err)
	}
	wrongSeed, _, err := GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := UnsealRoomKeyV3(sealed, xPriv.Bytes(), wrongSeed, ctx); err == nil {
		t.Fatal("wrong ML-KEM seed must fail hybrid v3 unseal")
	}
}
