package ws

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"

	"hypercord/server/internal/sfu"
	"hypercord/server/internal/store"
)

type sfuOnlyTextPeerFixture struct {
	h         *Hub
	st        *store.Store
	adminID   string
	memberID  string
	deviceID  string
	readUntil func(string) Envelope
}

func setupSFUOnlyTextPeer(t *testing.T, channelID string) *sfuOnlyTextPeerFixture {
	t.Helper()
	h, st, adminID, memberID, _ := setupHubWithUsersAndChannels(t)
	t.Cleanup(h.CloseSFU)
	h.SetSFUICEServers([]webrtc.ICEServer{})
	const deviceID = "dev-bob"
	const sessionHash = "sfu-acl-no-voice-roster-session"
	if err := st.CreateChannelWithACL(store.Channel{
		ChannelID:    channelID,
		Name:         channelID,
		Kind:         "text",
		CreatedBy:    adminID,
		CreatedAt:    time.Now().Unix(),
		AllowedUsers: []string{adminID, memberID},
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession(sessionHash, memberID, deviceID, time.Now().Add(time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	conn, closeConn := dialTestWS(t, func(w http.ResponseWriter, r *http.Request) {
		h.HandleWSWithOptions(w, r, memberID, deviceID, "member", ClientOptions{SessionTokenHash: sessionHash})
	})
	t.Cleanup(closeConn)
	send := func(eventType string, payload any) {
		t.Helper()
		payloadRaw, err := json.Marshal(payload)
		if err != nil {
			t.Fatal(err)
		}
		wire, err := json.Marshal(Envelope{Type: eventType, ID: "fixture-" + eventType, Payload: payloadRaw})
		if err != nil {
			t.Fatal(err)
		}
		if err := conn.Write(ctx, websocket.MessageText, wire); err != nil {
			t.Fatal(err)
		}
	}
	read := func() Envelope {
		t.Helper()
		_, raw, err := conn.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var event Envelope
		if err := json.Unmarshal(raw, &event); err != nil {
			t.Fatal(err)
		}
		return event
	}
	readUntil := func(want string) Envelope {
		t.Helper()
		for {
			event := read()
			if event.Type == "sfu.error" {
				t.Fatalf("SFU admission failed before %s: %s", want, event.Payload)
			}
			if event.Type == want {
				return event
			}
		}
	}
	send("ping", nil)
	_ = readUntil("pong")
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	if _, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendrecv}); err != nil {
		t.Fatal(err)
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	send("sfu.join", map[string]any{"room_id": "room_" + channelID, "sdp": offer.SDP})
	answer := readUntil("sfu.answer")
	var answerPayload struct {
		RoomID string `json:"room_id"`
		SDP    string `json:"sdp"`
	}
	if err := json.Unmarshal(answer.Payload, &answerPayload); err != nil {
		t.Fatal(err)
	}
	if answerPayload.RoomID != "room_"+channelID || answerPayload.SDP == "" {
		t.Fatalf("invalid SFU answer: %+v", answerPayload)
	}
	if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answerPayload.SDP}); err != nil {
		t.Fatal(err)
	}
	if got := h.SFUMetrics().ActivePeers; got != 1 {
		t.Fatalf("expected one admitted SFU peer, got %d", got)
	}
	h.mu.RLock()
	voiceRosterEmpty := len(h.voiceRooms[channelID]) == 0 && h.voiceDeviceRoom[deviceID] == ""
	h.mu.RUnlock()
	if !voiceRosterEmpty {
		t.Fatal("test precondition failed: SFU peer unexpectedly has a voice roster entry")
	}
	return &sfuOnlyTextPeerFixture{h: h, st: st, adminID: adminID, memberID: memberID, deviceID: deviceID, readUntil: readUntil}
}

func TestEvictUnauthorizedSFUPeerWithoutVoiceRoster(t *testing.T) {
	f := setupSFUOnlyTextPeer(t, "sfu-acl-no-voice-roster")
	// A name-only change leaves the ACL intact and must not evict the peer.
	if err := f.st.UpdateChannelName("sfu-acl-no-voice-roster", "renamed without ACL change"); err != nil {
		t.Fatal(err)
	}
	f.h.EvictUnauthorizedVoiceUsers("sfu-acl-no-voice-roster")
	if got := f.h.SFUMetrics().ActivePeers; got != 1 {
		t.Fatalf("name-only update evicted an authorized SFU peer: %d", got)
	}
	if err := f.st.UpdateChannel("sfu-acl-no-voice-roster", "renamed without ACL change", []string{f.adminID}); err != nil {
		t.Fatal(err)
	}
	f.h.EvictUnauthorizedVoiceUsers("sfu-acl-no-voice-roster")
	assertSFUOnlyPeerEvicted(t, f, "access_revoked")
}

func TestEvictVoicePermissionRevokedSFUPeerWithoutVoiceRoster(t *testing.T) {
	f := setupSFUOnlyTextPeer(t, "sfu-permission-no-voice-roster")
	if _, err := f.st.UpdateUserPermissions(f.memberID, map[string]bool{"can_use_voice": false}); err != nil {
		t.Fatal(err)
	}
	f.h.EvictVoiceUser(f.memberID)
	assertSFUOnlyPeerEvicted(t, f, "permission_revoked")
}

func assertSFUOnlyPeerEvicted(t *testing.T, f *sfuOnlyTextPeerFixture, reason string) {
	t.Helper()
	if got := f.h.SFUMetrics().ActivePeers; got != 0 {
		t.Fatalf("revoked SFU peer without a voice roster entry remains active: %d", got)
	}
	if ref := f.h.sfu.CaptureDevicePeer(f.deviceID); ref != (sfu.PeerRef{}) {
		t.Fatal("revoked SFU peer is still indexed")
	}
	evicted := f.readUntil("sfu.evicted")
	var payload map[string]any
	if err := json.Unmarshal(evicted.Payload, &payload); err != nil {
		t.Fatal(err)
	}
	if payload["reason"] != reason {
		t.Fatalf("expected %s eviction, got %+v", reason, payload)
	}
}
