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
	if marker.channelID != "" || frame.channelID != "general" || marker.adminOnly || frame.adminOnly {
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
	if !admin.adminOnly || admin.channelID != "" || unscoped.adminOnly || unscoped.channelID != "" {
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
