package ws

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"
	"hypercord/server/internal/store"
)

func TestQueuedSFUICERecipientAuthority(t *testing.T) {
	for _, change := range []string{"voice", "text", "acl", "permission", "expiry", "logout", "device", "disabled", "deleted", "dm", "malformed_acl", "storage_error", "leave", "rejoin"} {
		t.Run(change, func(t *testing.T) {
			h, st, admin, user, _ := setupHubWithUsersAndChannels(t)
			t.Cleanup(h.CloseSFU)
			h.SetSFUICEServers([]webrtc.ICEServer{})
			const channel, room, device, session = "ice-fixture", "room_ice-fixture", "dev-bob", "ice-fixture-session"
			kind := "voice"
			if change == "text" {
				kind = "text"
			}
			if err := st.CreateChannelWithACL(store.Channel{ChannelID: channel, Kind: kind, Name: channel, CreatedBy: admin, CreatedAt: 1, AllowedUsers: []string{admin, user}}); err != nil {
				t.Fatal(err)
			}
			if err := st.CreateSession(session, user, device, time.Now().Add(time.Hour).Unix()); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			var armed atomic.Bool
			arrived, released := make(chan struct{}), make(chan struct{})
			var once sync.Once
			release := func() { once.Do(func() { close(released) }) }
			conn, closeConn := dialTestWS(t, func(w http.ResponseWriter, r *http.Request) {
				h.HandleWSWithOptions(w, r, user, device, "member", ClientOptions{SessionTokenHash: session, ValidateMCPLive: func() ([]string, []string, error) {
					if armed.CompareAndSwap(true, false) {
						close(arrived)
						select {
						case <-released:
						case <-r.Context().Done():
							return nil, nil, r.Context().Err()
						}
					}
					return nil, nil, nil
				}})
			})
			defer closeConn()
			defer release()
			send := func(typ string, payload any) {
				t.Helper()
				raw, err := json.Marshal(payload)
				if err != nil {
					t.Fatal(err)
				}
				wire, err := json.Marshal(Envelope{Type: typ, ID: "fixture-" + typ, Payload: raw})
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
				var env Envelope
				if err := json.Unmarshal(raw, &env); err != nil {
					t.Fatal(err)
				}
				return env
			}
			send("ping", nil)
			for read().Type != "pong" {
			}
			h.mu.RLock()
			c := h.clients[device]
			h.mu.RUnlock()
			if c == nil {
				t.Fatal("recipient not registered")
			}
			armed.Store(true)
			h.SendToDevice(device, "fixture.before", nil)
			select {
			case <-arrived:
			case <-ctx.Done():
				t.Fatal("writer barrier not reached")
			}
			join := func() *webrtc.PeerConnection {
				t.Helper()
				pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = pc.Close() })
				if _, err := pc.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
					t.Fatal(err)
				}
				offer, err := pc.CreateOffer(nil)
				if err != nil {
					t.Fatal(err)
				}
				if err := pc.SetLocalDescription(offer); err != nil {
					t.Fatal(err)
				}
				send("sfu.join", map[string]any{"room_id": room, "sdp": offer.SDP})
				return pc
			}
			// Observe a real candidate from the Manager callback, not a fixture
			// payload. The writer is blocked; restore the entire observed prefix
			// to the same FIFO before releasing it. Hold the Hub publication
			// lock while restoring so concurrent producers cannot reorder it.
			observeICE := func() (string, string) {
				t.Helper()
				var held []outboundFrame
				answerID := ""
				for {
					select {
					case frame := <-c.Send:
						held = append(held, frame)
						var env Envelope
						if err := json.Unmarshal(frame.payload, &env); err != nil {
							t.Fatal(err)
						}
						if env.Type == "sfu.answer" {
							answerID = env.ID
						}
						if env.Type != "sfu.ice" {
							continue
						}
						if answerID == "" || env.ID == "" {
							t.Fatal("candidate before answer or missing ID")
						}
						h.mu.Lock()
						for len(c.Send) > 0 {
							held = append(held, <-c.Send)
						}
						if len(held) > cap(c.Send) {
							h.mu.Unlock()
							t.Fatal("unexpected fixture queue overflow")
						}
						for _, queued := range held {
							c.Send <- queued
						}
						h.mu.Unlock()
						return answerID, env.ID
					case <-ctx.Done():
						t.Fatal("no real ICE candidate enqueued")
					}
				}
			}
			pc := join()
			answerID, iceID := observeICE()
			want := change == "voice" || change == "text"
			oldICE := map[string]bool{iceID: true}
			var err error
			switch change {
			case "acl":
				err = st.UpdateChannel(channel, channel, []string{admin})
			case "permission":
				_, err = st.UpdateUserPermissions(user, map[string]bool{"can_use_voice": false})
			case "expiry":
				_, err = st.DB.Exec("UPDATE sessions SET expires_at=1 WHERE user_id=?", user)
			case "logout":
				_, err = st.DB.Exec("DELETE FROM sessions WHERE user_id=?", user)
			case "device":
				err = st.RevokeDevice(user, device)
			case "disabled":
				err = st.DisableUser(user)
			case "deleted":
				err = st.DeleteChannel(channel)
			case "dm":
				_, err = st.DB.Exec("UPDATE channels SET kind='dm' WHERE channel_id=?", channel)
			case "malformed_acl":
				_, err = st.DB.Exec("UPDATE channels SET allowed_users='not-json' WHERE channel_id=?", channel)
			case "storage_error":
				_, err = st.DB.Exec("ALTER TABLE channels RENAME TO unavailable_channels")
			case "leave", "rejoin":
				h.sfu.Leave(room, device)
				if h.SFUMetrics().ActivePeers != 0 {
					t.Fatal("peer not removed")
				}
				if change == "rejoin" {
					// Drain the old prefix temporarily so the observed ICE is
					// unambiguously from the fresh real peer; then restore both
					// prefixes in their original order with writer still paused.
					h.mu.Lock()
					var old []outboundFrame
					for len(c.Send) > 0 {
						old = append(old, <-c.Send)
					}
					h.mu.Unlock()
					for _, queued := range old {
						var env Envelope
						if err := json.Unmarshal(queued.payload, &env); err != nil {
							t.Fatal(err)
						}
						if env.Type == "sfu.ice" {
							oldICE[env.ID] = true
						}
					}
					pc = join()
					answerID, iceID = observeICE()
					h.mu.Lock()
					for len(c.Send) > 0 {
						old = append(old, <-c.Send)
					}
					if len(old) > cap(c.Send) {
						h.mu.Unlock()
						t.Fatal("fixture queue overflow")
					}
					for _, queued := range old {
						c.Send <- queued
					}
					h.mu.Unlock()
					want = true
				}
			}
			if err != nil {
				t.Fatal(err)
			}
			h.SendToDevice(device, "fixture.after", nil)
			release()
			answerSeen, iceSeen, staleSeen := false, false, false
			iceCount := 0
			for {
				ev := read()
				if ev.Type == "fixture.after" {
					break
				}
				if ev.Type == "sfu.ice" {
					iceCount++
					if change == "rejoin" && oldICE[ev.ID] {
						staleSeen = true
					}
				}
				if ev.ID == answerID {
					answerSeen = true
					var p struct {
						SDP string `json:"sdp"`
					}
					if err := json.Unmarshal(ev.Payload, &p); err != nil {
						t.Fatal(err)
					}
					if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: p.SDP}); err != nil {
						t.Fatal(err)
					}
				}
				if ev.ID == iceID {
					iceSeen = true
					if want {
						if !answerSeen {
							t.Fatal("candidate arrived before surviving answer")
						}
						var p struct {
							RoomID    string                  `json:"room_id"`
							Candidate webrtc.ICECandidateInit `json:"candidate"`
						}
						if err := json.Unmarshal(ev.Payload, &p); err != nil || p.RoomID != room || p.Candidate.Candidate == "" {
							t.Fatalf("invalid candidate payload: %v", err)
						}
						if err := pc.AddICECandidate(p.Candidate); err != nil {
							t.Fatal(err)
						}
					}
				}
			}
			if answerSeen != want {
				t.Errorf("answer delivered=%v want=%v", answerSeen, want)
			}
			if iceSeen != want || staleSeen || (!want && iceCount != 0) {
				t.Errorf("ICE delivery captured=%v stale=%v total=%d want=%v", iceSeen, staleSeen, iceCount, want)
			}
		})
	}
}
