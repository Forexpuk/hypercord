package ws

import (
	"encoding/json"
	"log/slog"
	"testing"

	"hypercord/server/internal/store"
)

func TestQueuedChannelFrameKeepsTrustedRoutingMetadata(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateUserAndDevice(store.User{UserID: "actor", Username: "actor", Role: "member", KdfSalt: "fixture", AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32), EncKeyBundle: "fixture", CreatedAt: 1}, store.Device{DeviceID: "device", UserID: "actor", CreatedAt: 1, LastSeenAt: 1}, nil); err != nil {
		t.Fatal(err)
	}
	hub := NewHub(st, slog.Default())
	c := &Client{UserID: "actor", DeviceID: "device", Role: "member", Send: make(chan outboundFrame, 2)}
	hub.clients[c.DeviceID] = c
	hub.SendToDevice(c.DeviceID, "fixture.marker", nil)
	if !hub.BroadcastChannelEvent("general", "msg.delete", map[string]string{"message_id": "target", "channel_id": "untrusted-payload"}, "") {
		t.Fatal("broadcast failed")
	}
	// The single queue retains ordering and capacity for both kinds of frames.
	hub.SendToDevice(c.DeviceID, "fixture.overflow", nil)
	if len(c.Send) != 2 {
		t.Fatalf("queue length=%d", len(c.Send))
	}
	marker, frame := <-c.Send, <-c.Send
	if marker.channelID != "" || frame.channelID != "general" || marker.adminOnly || frame.adminOnly || marker.directRecipient || frame.directRecipient {
		t.Fatalf("unexpected routing metadata: marker=%q channel=%q", marker.channelID, frame.channelID)
	}
	var env Envelope
	if err := json.Unmarshal(marker.payload, &env); err != nil || env.Type != "fixture.marker" {
		t.Fatalf("marker: %s %v", marker.payload, err)
	}
	if err := json.Unmarshal(frame.payload, &env); err != nil || env.Type != "msg.delete" {
		t.Fatalf("event: %s %v", frame.payload, err)
	}
	var payload map[string]string
	if err := json.Unmarshal(env.Payload, &payload); err != nil || payload["channel_id"] != "untrusted-payload" || payload["message_id"] != "target" || len(payload) != 2 {
		t.Fatalf("wire payload changed: %s %v", env.Payload, err)
	}
	if err := st.UpdateUserRole("actor", "admin"); err != nil {
		t.Fatal(err)
	}
	hub.BroadcastAdminEvent("room.key_needed", map[string]string{"user_id": "target"}, "")
	hub.BroadcastEvent("room.key_needed", map[string]string{"user_id": "target"}, "")
	if len(c.Send) != 2 {
		t.Fatalf("admin and explicit unscoped queue length=%d", len(c.Send))
	}
	admin, unscoped := <-c.Send, <-c.Send
	if !admin.adminOnly || admin.channelID != "" || unscoped.adminOnly || unscoped.channelID != "" || admin.directRecipient || unscoped.directRecipient {
		t.Fatal("administrative audience metadata was lost or inferred from event type")
	}
	for _, frame := range []outboundFrame{admin, unscoped} {
		var env Envelope
		if err := json.Unmarshal(frame.payload, &env); err != nil || env.Type != "room.key_needed" {
			t.Fatalf("event: %s %v", frame.payload, err)
		}
		var payload map[string]string
		if err := json.Unmarshal(env.Payload, &payload); err != nil || len(payload) != 1 || payload["user_id"] != "target" {
			t.Fatalf("wire payload changed: %s %v", env.Payload, err)
		}
	}
}

func TestQueuedDirectFrameKeepsTrustedRecipientMetadata(t *testing.T) {
	hub := NewHub(nil, slog.Default())
	c := &Client{UserID: "actor", DeviceID: "device", Send: make(chan outboundFrame, 6)}
	other := &Client{UserID: "other", DeviceID: "other-device", Send: make(chan outboundFrame, 6)}
	mcp := &Client{UserID: c.UserID, DeviceID: "mcp-fixture", MCPKeyID: "fixture", Send: make(chan outboundFrame, 6)}
	hub.clients[c.DeviceID] = c
	hub.clients[other.DeviceID] = other
	hub.clients[mcp.DeviceID] = mcp
	payload := map[string]any{"call_id": "fixture", "blob": "ciphertext", "seq": int64(1)}
	hub.SendToUser(c.UserID, "signal", payload, "")
	hub.sendToDevice(c.DeviceID, "signal", payload, true)
	if !hub.queuePendingSignal(c.UserID, "fixture", payload) {
		t.Fatal("queue pending signal failed")
	}
	hub.deliverPendingSignals(c)
	// Identical event names are not authorization metadata. These unscoped
	// paths are reserved for control delivery and correlated responses.
	hub.SendToDevice(c.DeviceID, "signal", payload)
	hub.sendRaw(c, Envelope{Type: "signal", Payload: json.RawMessage(`{"call_id":"fixture","blob":"ciphertext","seq":1}`)})
	hub.SendToUser(c.UserID, "signal", payload, c.DeviceID)
	if len(c.Send) != 5 || len(other.Send) != 0 || len(mcp.Send) != 0 {
		t.Fatalf("unexpected queue lengths: recipient=%d other=%d mcp=%d", len(c.Send), len(other.Send), len(mcp.Send))
	}
	for i := 0; i < 5; i++ {
		frame := <-c.Send
		if frame.directRecipient != (i < 3) || frame.adminOnly || frame.channelID != "" {
			t.Fatalf("unexpected audience metadata at frame %d", i)
		}
		var env Envelope
		if err := json.Unmarshal(frame.payload, &env); err != nil || env.Type != "signal" {
			t.Fatalf("event %d: %s %v", i, frame.payload, err)
		}
		var got map[string]any
		if err := json.Unmarshal(env.Payload, &got); err != nil || len(got) != 3 || got["call_id"] != "fixture" || got["blob"] != "ciphertext" || got["seq"] != float64(1) {
			t.Fatalf("payload %d: %s %v", i, env.Payload, err)
		}
	}
}

func TestQueuedVoiceFrameMembershipIncarnation(t *testing.T) {
	hub := NewHub(nil, slog.Default())
	source := &Client{UserID: "source", DeviceID: "source-device", Send: make(chan outboundFrame, 4)}
	target := &Client{UserID: "target", DeviceID: "target-device", Send: make(chan outboundFrame, 4)}
	const room = "voice-fixture"
	hub.clients[source.DeviceID], hub.clients[target.DeviceID] = source, target
	hub.voiceDeviceRoom[source.DeviceID], hub.voiceDeviceRoom[target.DeviceID] = room, room
	old := &VoiceParticipant{UserID: target.UserID, DeviceID: target.DeviceID}
	hub.voiceRooms[room] = map[string]*VoiceParticipant{
		source.DeviceID: {UserID: source.UserID, DeviceID: source.DeviceID},
		target.DeviceID: old,
	}
	hub.queueVoiceKey(source, room, target.DeviceID, "voice.key_dist", map[string]string{"channel_id": "untrusted"})
	if len(target.Send) != 1 {
		t.Fatal("authorized key frame not queued")
	}
	frame := <-target.Send
	if frame.channelID != room || frame.voiceMember != old || frame.adminOnly || frame.directRecipient || !hub.currentVoiceRecipient(target, room, frame.voiceMember) {
		t.Fatal("trusted membership metadata missing")
	}
	old.Muted = true
	if !hub.currentVoiceRecipient(target, room, frame.voiceMember) {
		t.Fatal("in-room state change invalidated membership")
	}
	delete(hub.voiceRooms[room], target.DeviceID)
	if hub.currentVoiceRecipient(target, room, frame.voiceMember) {
		t.Fatal("departed recipient remains authorized")
	}
	hub.voiceRooms[room][target.DeviceID] = &VoiceParticipant{UserID: target.UserID, DeviceID: target.DeviceID}
	if hub.currentVoiceRecipient(target, room, frame.voiceMember) {
		t.Fatal("new membership authorized old frame")
	}
	replacement := &Client{UserID: target.UserID, DeviceID: target.DeviceID, Send: make(chan outboundFrame, 4)}
	hub.clients[target.DeviceID] = replacement
	if hub.currentVoiceRecipient(target, room, hub.voiceRooms[room][target.DeviceID]) {
		t.Fatal("replaced connection remains authorized")
	}
	delete(hub.clients, source.DeviceID)
	hub.queueVoiceKey(source, room, replacement.DeviceID, "voice.key_dist", nil)
	if len(replacement.Send) != 0 {
		t.Fatal("stale sender enqueued a key packet")
	}
}
