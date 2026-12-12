package ws

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"log/slog"
	"testing"

	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

func createVoiceKeyTestUser(t *testing.T, st *store.Store, userID, deviceID string, hybrid bool) (store.User, ed25519.PrivateKey, []byte) {
	t.Helper()
	authPub, authPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivate, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var pqcPub []byte
	generation := int64(1)
	if hybrid {
		_, pqcPub, err = e2ee.GenerateMLKEM1024KeyPair()
		if err != nil {
			t.Fatal(err)
		}
		generation = 2
	}
	identityPub := identityPrivate.PublicKey().Bytes()
	message, err := e2ee.AccountKeyRecordMessage(userID, uint64(generation), identityPub, pqcPub)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(authPriv, message)
	user := store.User{
		UserID: userID, Username: userID, Role: "member", KdfSalt: "fixture",
		AuthPubkey: authPub, IdentityPubkey: identityPub, PQCKEMPubkey: pqcPub,
		KeyGeneration: generation, KeyRecordSignature: signature, KeyRecordSignerUserID: userID,
		EncKeyBundle: "fixture", CreatedAt: 1,
	}
	device := store.Device{DeviceID: deviceID, UserID: userID, DeviceName: "fixture", CreatedAt: 1, LastSeenAt: 1}
	if err := st.CreateUserAndDevice(user, device, nil); err != nil {
		t.Fatal(err)
	}
	return user, authPriv, identityPrivate.Bytes()
}

func TestVoiceKeyDistributionRequiresSignedV3ContextAndHybridRecipientMode(t *testing.T) {
	t.Run("accepts signed context-bound hybrid key for PQC recipient", func(t *testing.T) {
		assertVoiceKeyDistribution(t, true, "voice:voice-test", false, false, true)
	})
	t.Run("rejects classical downgrade for PQC recipient", func(t *testing.T) {
		assertVoiceKeyDistribution(t, true, "voice:voice-test", false, true, false)
	})
	t.Run("rejects cross-channel envelope context", func(t *testing.T) {
		assertVoiceKeyDistribution(t, false, "voice:other-channel", false, false, false)
	})
	t.Run("rejects modified signature", func(t *testing.T) {
		assertVoiceKeyDistribution(t, false, "voice:voice-test", true, false, false)
	})
	t.Run("rejects non-leader sender", func(t *testing.T) {
		assertVoiceKeyDistribution(t, false, "voice:voice-test", false, false, false, "z-sender", "a-target")
	})
}

func assertVoiceKeyDistribution(t *testing.T, recipientHybrid bool, envelopeScope string, tamperSignature, forceClassical, wantQueued bool, deviceIDs ...string) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	senderDeviceID, targetDeviceID := "a-sender", "b-target"
	if len(deviceIDs) == 2 {
		senderDeviceID, targetDeviceID = deviceIDs[0], deviceIDs[1]
	}
	senderUser, senderPrivate, _ := createVoiceKeyTestUser(t, st, "sender", senderDeviceID, false)
	targetUser, _, _ := createVoiceKeyTestUser(t, st, "target", targetDeviceID, recipientHybrid)
	hub := NewHub(st, slog.Default())
	sender := &Client{UserID: senderUser.UserID, DeviceID: senderDeviceID, Send: make(chan outboundFrame, 2)}
	target := &Client{UserID: targetUser.UserID, DeviceID: targetDeviceID, Send: make(chan outboundFrame, 2)}
	hub.clients[senderDeviceID], hub.clients[targetDeviceID] = sender, target
	hub.voiceDeviceRoom[senderDeviceID], hub.voiceDeviceRoom[targetDeviceID] = "voice-test", "voice-test"
	hub.voiceRooms["voice-test"] = map[string]*VoiceParticipant{
		senderDeviceID: {UserID: senderUser.UserID, DeviceID: senderDeviceID, MediaE2EE: true},
		targetDeviceID: {UserID: targetUser.UserID, DeviceID: targetDeviceID, MediaE2EE: true},
	}
	roomKey := make([]byte, 32)
	if _, err := rand.Read(roomKey); err != nil {
		t.Fatal(err)
	}
	var kemPub []byte
	if recipientHybrid && !forceClassical {
		kemPub = targetUser.PQCKEMPubkey
	}
	sealed, err := e2ee.SealRoomKeyV3(roomKey, targetUser.IdentityPubkey, kemPub, e2ee.RoomKeyContext{
		RoomScope: envelopeScope, Epoch: 7, RecipientType: "user", RecipientID: targetUser.UserID,
	})
	if err != nil {
		t.Fatal(err)
	}
	distribution := e2ee.VoiceMediaKeyDistribution{
		ChannelID: "voice-test", SenderUserID: senderUser.UserID, SenderDeviceID: senderDeviceID,
		RecipientUserID: targetUser.UserID, RecipientDeviceID: targetDeviceID,
		Epoch: 7, SealedKey: sealed, RevokeOldKeys: true,
	}
	message, err := e2ee.VoiceMediaKeyDistributionMessage(distribution)
	if err != nil {
		t.Fatal(err)
	}
	signature := ed25519.Sign(senderPrivate, message)
	if tamperSignature {
		signature[0] ^= 0x80
	}
	hub.handleVoiceKeyDist(sender, "voice-test", targetDeviceID, 7, sealed, "", true, base64.RawURLEncoding.EncodeToString(signature))
	if got := len(target.Send); (got == 1) != wantQueued {
		t.Fatalf("queued frames=%d, want queued=%v", got, wantQueued)
	}
	expectedFloor := int64(0)
	if wantQueued {
		expectedFloor = 7
	}
	if got := hub.voiceMediaEpochFloor["voice-test"]; got != expectedFloor {
		t.Fatalf("epoch floor=%d, want %d", got, expectedFloor)
	}
	if wantQueued {
		frame := <-target.Send
		var envelope Envelope
		if err := json.Unmarshal(frame.payload, &envelope); err != nil || envelope.Type != "voice.key_dist" {
			t.Fatalf("unexpected queued frame: %s (%v)", frame.payload, err)
		}
		var payload map[string]any
		if err := json.Unmarshal(envelope.Payload, &payload); err != nil || payload["to_user_id"] != targetUser.UserID || payload["to_device_id"] != targetDeviceID || payload["signature"] == "" {
			t.Fatalf("recipient binding/signature missing from queued payload: %s (%v)", envelope.Payload, err)
		}
	}
}

// Test that only admitted metadata is published and scoped to the live room.
func TestVoiceMediaEpochFloorMembershipLifecycle(t *testing.T) {
	hub, st := openVoiceTestHub(t)
	t.Cleanup(hub.CloseSFU)
	for _, id := range []string{"a", "b", "c"} {
		seedWSTestPrincipal(t, st, id, id, "member", "dev-"+id)
	}
	a := &Client{UserID: "a", DeviceID: "dev-a", Role: "member", Send: make(chan outboundFrame, 32)}
	b := &Client{UserID: "b", DeviceID: "dev-b", Role: "member", Send: make(chan outboundFrame, 32)}
	c := &Client{UserID: "c", DeviceID: "dev-c", Role: "member", Send: make(chan outboundFrame, 32)}
	for _, client := range []*Client{a, b, c} {
		hub.clients[client.DeviceID] = client
	}
	hub.handleVoiceJoin(a, "voice-1", false, false, false, false, true)
	hub.handleVoiceJoin(b, "voice-1", false, false, false, false, true)
	for _, client := range []*Client{a, b, c} {
		drainClientEvents(client)
	}
	// Crypto verification is exercised by TestVoiceKeyDistributionRequiresSignedV3ContextAndHybridRecipientMode.
	// Here exercise the already-verified queue admission and metadata lifecycle.
	hub.queueVoiceKeyForUser(a, "voice-1", b.DeviceID, b.UserID, true, 101, "voice.key_dist", nil)
	hub.queueVoiceKeyForUser(a, "voice-1", b.DeviceID, b.UserID, true, 100, "voice.key_dist", nil)
	hub.queueVoiceKeyForUser(b, "voice-1", a.DeviceID, a.UserID, true, 102, "voice.key_dist", nil)
	hub.queueVoiceKeyForUser(a, "voice-1", c.DeviceID, c.UserID, true, 103, "voice.key_dist", nil)
	for _, client := range []*Client{a, b, c} {
		drainClientEvents(client)
	}
	// A full outbound queue is not an admitted distribution.
	for len(b.Send) < cap(b.Send) {
		b.Send <- outboundFrame{}
	}
	hub.queueVoiceKeyForUser(a, "voice-1", b.DeviceID, b.UserID, true, 104, "voice.key_dist", nil)
	drainClientEvents(b)
	if got := hub.voiceMediaEpochFloor["voice-1"]; got != 101 {
		t.Fatalf("epoch floor after valid and rejected queue admissions = %d, want 101", got)
	}
	hub.handleVoiceJoin(c, "voice-1", false, false, false, false, true)
	found := false
	for _, event := range drainClientEvents(c) {
		if event.Type != "voice.room_update" {
			continue
		}
		var room VoiceRoomSnapshot
		if err := json.Unmarshal(event.Payload, &room); err != nil {
			t.Fatal(err)
		}
		if room.ChannelID == "voice-1" && room.MediaKeyEpochFloor == 101 && len(room.Participants) == 3 {
			found = true
		}
	}
	if !found {
		t.Fatal("new member did not receive published epoch floor with roster")
	}
	rooms := hub.VoiceRoomsSnapshotForUser(c.UserID, c.Role)
	if len(rooms) != 1 || rooms[0].MediaKeyEpochFloor != 101 {
		t.Fatalf("snapshot did not preserve floor: %+v", rooms)
	}
	hub.handleVoiceLeave(a, "voice-1")
	if got := hub.voiceMediaEpochFloor["voice-1"]; got != 101 {
		t.Fatalf("leader departure lost epoch floor: %d", got)
	}
	hub.handleVoiceLeave(b, "voice-1")
	hub.handleVoiceLeave(c, "voice-1")
	if _, ok := hub.voiceMediaEpochFloor["voice-1"]; ok {
		t.Fatal("empty room retained epoch floor")
	}
	hub.handleVoiceJoin(c, "voice-1", false, false, false, false, true)
	if got := hub.voiceMediaEpochFloor["voice-1"]; got != 0 {
		t.Fatalf("new room incarnation retained epoch floor: %d", got)
	}
}
