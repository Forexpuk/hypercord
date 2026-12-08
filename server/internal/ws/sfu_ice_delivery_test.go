package ws

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"hypercord/server/internal/store"
)

func TestQueuedSFUICERecipientAuthority(t *testing.T) {
	testQueuedSFUPeerEventAuthority(t, "sfu.ice")
}

func TestQueuedSFUOfferRecipientAuthority(t *testing.T) {
	testQueuedSFUPeerEventAuthority(t, "sfu.offer")
}

func TestQueuedSFUTelemetryRecipientAuthority(t *testing.T) {
	testQueuedSFUPeerEventAuthority(t, "sfu.telemetry")
}

func TestQueuedSFUTrackMetaRecipientAuthority(t *testing.T) {
	testQueuedSFUPeerEventAuthority(t, "sfu.track_meta")
}

func TestQueuedSFUPeerLeftRecipientAuthority(t *testing.T) {
	testQueuedSFUPeerEventAuthority(t, "sfu.peer_left")
}

func TestQueuedSFUTrackMetaSourceGeneration(t *testing.T) {
	testQueuedSFUPeerEventAuthority(t, "sfu.track_meta", "voice", "source_leave", "source_evicted", "source_rejoin")
}

func TestQueuedSFUTrackMetaSourceSessionAuthority(t *testing.T) {
	testQueuedSFUPeerEventAuthority(t, "sfu.track_meta", "source_session_valid", "source_session_acl", "source_session_permission", "source_session_expired", "source_session_deleted", "source_session_replaced", "source_session_device", "source_session_disabled", "source_session_wrong_binding")
}

func testQueuedSFUPeerEventAuthority(t *testing.T, eventType string, changes ...string) {
	t.Helper()
	if len(changes) == 0 {
		changes = []string{"voice", "text", "acl", "permission", "expiry", "logout", "device", "disabled", "deleted", "dm", "malformed_acl", "storage_error", "leave", "rejoin"}
	}
	for _, change := range changes {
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
			publishers := 0
			sourceSessionCase := strings.HasPrefix(change, "source_session_")
			const sourceSession = "source-fixture-session"
			if sourceSessionCase {
				// Exercise a member's actual persisted permission and ACL,
				// rather than the administrator's implicit authority.
				if _, err := st.DB.Exec("UPDATE users SET role='member' WHERE user_id=?", admin); err != nil {
					t.Fatal(err)
				}
				if err := st.CreateSession(sourceSession, admin, "dev-admin", time.Now().Add(time.Hour).Unix()); err != nil {
					t.Fatal(err)
				}
			}
			if eventType == "sfu.offer" || eventType == "sfu.track_meta" {
				if sourceSessionCase {
					startSFUOfferPublisher(t, ctx, h, admin, room, sourceSession)
				} else {
					startSFUOfferPublisher(t, ctx, h, admin, room)
				}
				publishers = 1
			}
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
				if eventType == "sfu.peer_left" {
					source, err := webrtc.NewPeerConnection(webrtc.Configuration{})
					if err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = source.Close() })
					if _, err := source.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
						t.Fatal(err)
					}
					offer, err := source.CreateOffer(nil)
					if err != nil {
						t.Fatal(err)
					}
					if err := source.SetLocalDescription(offer); err != nil {
						t.Fatal(err)
					}
					answer, count, ref, err := h.sfu.JoinWithLimitRef(room, admin, "dev-admin", offer.SDP, 10)
					if err != nil || count != 1 {
						t.Fatalf("source join count=%d err=%v", count, err)
					}
					if err := source.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: answer}); err != nil {
						t.Fatal(err)
					}
					h.sfu.OnJoinAnswerSentForPeer(room, "dev-admin", ref)
				}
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
			// Observe a real signaling event from the Manager callback, not a fixture
			// payload. The writer is blocked; restore the entire observed prefix
			// to the same FIFO before releasing it. Hold the Hub publication
			// lock while restoring so concurrent producers cannot reorder it.
			observeEvent := func(answerID string) (string, string) {
				t.Helper()
				var held []outboundFrame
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
							if eventType == "sfu.peer_left" {
								// Real Manager departure after the recipient was
								// admitted and its initial answer was enqueued.
								if h.SFUMetrics().ActivePeers != 2 {
									t.Fatal("expected two admitted peers")
								}
								h.sfu.Leave(room, "dev-admin")
								if h.SFUMetrics().ActivePeers != 1 {
									t.Fatal("departing peer not removed")
								}
							}
						}
						if env.Type != eventType {
							continue
						}
						if answerID == "" || env.ID == "" {
							t.Fatal("signaling event before answer or missing ID")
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
						t.Fatal("no real scoped signaling event enqueued")
					}
				}
			}
			pc := join()
			answerID, eventID := observeEvent("")
			want := change == "voice" || change == "text" || change == "source_session_valid"
			oldEvents := map[string]bool{eventID: true}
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
			case "source_session_acl":
				err = st.UpdateChannel(channel, channel, []string{user})
			case "source_session_permission":
				_, err = st.UpdateUserPermissions(admin, map[string]bool{"can_use_voice": false})
			case "source_session_expired":
				_, err = st.DB.Exec("UPDATE sessions SET expires_at=1 WHERE token_hash=?", sourceSession)
			case "source_session_deleted", "source_session_replaced":
				_, err = st.DB.Exec("DELETE FROM sessions WHERE token_hash=?", sourceSession)
				if err == nil && change == "source_session_replaced" {
					err = st.CreateSession("source-fresh-session", admin, "dev-admin", time.Now().Add(time.Hour).Unix())
				}
			case "source_session_device":
				err = st.RevokeDevice(admin, "dev-admin")
			case "source_session_disabled":
				err = st.DisableUser(admin)
			case "source_session_wrong_binding":
				_, err = st.DB.Exec("UPDATE sessions SET user_id=?, device_id=? WHERE token_hash=?", user, device, sourceSession)
			case "source_leave", "source_evicted", "source_rejoin":
				if change == "source_evicted" {
					h.sfu.EvictUserFromRoom(room, admin)
				} else {
					h.sfu.Leave(room, "dev-admin")
				}
				if stats := h.SFUMetrics(); stats.ActivePeers != 1 || stats.ActiveTracks != 0 {
					t.Fatalf("source removal incomplete: %+v", stats)
				}
				if change == "source_rejoin" {
					// Keep the recipient incarnation unchanged, but publish
					// a fresh real track with the same wire track identity.
					h.mu.Lock()
					var old []outboundFrame
					for len(c.Send) > 0 {
						old = append(old, <-c.Send)
					}
					h.mu.Unlock()
					// A second independent ICE publication has its own
					// operation budget; the original peer already left.
					// No pending recipient read or write uses the old context.
					var cancelRejoin context.CancelFunc
					ctx, cancelRejoin = context.WithTimeout(context.Background(), 10*time.Second)
					defer cancelRejoin()
					startSFUOfferPublisher(t, ctx, h, admin, room)
					_, eventID = observeEvent(answerID)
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
			case "leave", "rejoin":
				h.sfu.Leave(room, device)
				if h.SFUMetrics().ActivePeers != publishers {
					t.Fatal("peer not removed")
				}
				if change == "rejoin" {
					// Drain the old prefix temporarily so the observed event is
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
						if env.Type == eventType {
							oldEvents[env.ID] = true
						}
					}
					pc = join()
					answerID, eventID = observeEvent("")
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
			if sourceSessionCase {
				// The Manager still has the original publisher and track.
				// This isolates persisted entitlement from eviction.
				if stats := h.SFUMetrics(); stats.ActivePeers != 2 || stats.ActiveTracks != 1 {
					t.Fatalf("source no longer admitted before delivery: %+v", stats)
				}
			}
			h.SendToDevice(device, "fixture.after", nil)
			release()
			answerSeen, eventSeen, staleSeen := false, false, false
			eventCount := 0
			for {
				ev := read()
				if ev.Type == "fixture.after" {
					break
				}
				if ev.Type == eventType {
					eventCount++
					if (change == "rejoin" || change == "source_rejoin") && oldEvents[ev.ID] {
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
				if ev.ID == eventID {
					eventSeen = true
					if want {
						if !answerSeen {
							t.Fatal("candidate arrived before surviving answer")
						}
						if eventType == "sfu.offer" {
							var p struct {
								RoomID string `json:"room_id"`
								SDP    string `json:"sdp"`
								Type   string `json:"type"`
							}
							if err := json.Unmarshal(ev.Payload, &p); err != nil || p.RoomID != room || p.Type != "offer" || p.SDP == "" {
								t.Fatalf("invalid server offer: %v", err)
							}
							if err := pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: p.SDP}); err != nil {
								t.Fatal(err)
							}
							answer, err := pc.CreateAnswer(nil)
							if err != nil {
								t.Fatal(err)
							}
							if err := pc.SetLocalDescription(answer); err != nil {
								t.Fatal(err)
							}
							send("sfu.answer", map[string]any{"room_id": room, "sdp": answer.SDP})
							continue
						}
						if eventType == "sfu.peer_left" {
							var p map[string]any
							if err := json.Unmarshal(ev.Payload, &p); err != nil || len(p) != 4 || p["room_id"] != room || p["user_id"] != admin || p["device_id"] != "dev-admin" || p["peer_count"] != float64(1) {
								t.Fatalf("invalid departure notification: %v %v", p, err)
							}
							continue
						}
						if eventType == "sfu.track_meta" {
							var p map[string]any
							if err := json.Unmarshal(ev.Payload, &p); err != nil || len(p) != 6 || p["room_id"] != room || p["track_id"] != "dev-admin-fixture-audio" || p["stream_id"] != admin || p["user_id"] != admin || p["device_id"] != "dev-admin" || p["kind"] != "audio" {
								t.Fatalf("invalid track metadata: %v %v", p, err)
							}
							continue
						}
						if eventType == "sfu.telemetry" {
							var p map[string]any
							if err := json.Unmarshal(ev.Payload, &p); err != nil || len(p) != 11 || p["room_id"] != room || p["active_peers"] != float64(1) || p["active_tracks"] != float64(0) || p["senders_count"] != float64(0) {
								t.Fatalf("invalid telemetry: %v %v", p, err)
							}
							for _, key := range []string{"rx_packets", "rx_bytes", "forwarded_packets"} {
								if n, ok := p[key].(float64); !ok || n < 0 {
									t.Fatalf("invalid telemetry counter: %s=%v", key, p[key])
								}
							}
							for _, key := range []string{"ice_state", "conn_state", "selected_pair"} {
								if _, ok := p[key].(string); !ok {
									t.Fatalf("invalid telemetry state: %s=%v", key, p[key])
								}
							}
							if _, ok := p["direct_mux"].(bool); !ok {
								t.Fatal("invalid telemetry direct_mux")
							}
							continue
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
			wantAnswer := want || sourceSessionCase || change == "source_leave" || change == "source_evicted"
			if answerSeen != wantAnswer {
				t.Errorf("answer delivered=%v want=%v", answerSeen, wantAnswer)
			}
			if eventSeen != want || staleSeen || (!want && eventCount != 0) {
				t.Errorf("%s delivery captured=%v stale=%v total=%d want=%v", eventType, eventSeen, staleSeen, eventCount, want)
			}
		})
	}
}

// Publish a real RTP track before subscriber admission, so the real Manager
// must generate a server-initiated offer when it attaches that track.
func startSFUOfferPublisher(t *testing.T, ctx context.Context, h *Hub, admin, room string, session ...string) {
	t.Helper()
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pc.Close() })
	track, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeOpus, ClockRate: 48000, Channels: 2}, "fixture-audio", "fixture-stream")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pc.AddTrack(track); err != nil {
		t.Fatal(err)
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	gathered := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-gathered:
	case <-ctx.Done():
		t.Fatal("publisher gathering did not complete")
	}
	conn, closeConn := dialTestWS(t, func(w http.ResponseWriter, r *http.Request) {
		if len(session) > 0 {
			h.HandleWSWithOptions(w, r, admin, "dev-admin", "member", ClientOptions{SessionTokenHash: session[0]})
		} else {
			h.HandleWS(w, r, admin, "dev-admin", "admin")
		}
	})
	t.Cleanup(func() { _ = conn.CloseNow(); closeConn() })
	publisherCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	t.Cleanup(func() { cancel(); <-done })
	errors := make(chan error, 1)
	go func() {
		defer close(done)
		for {
			_, raw, err := conn.Read(publisherCtx)
			if err != nil {
				errors <- err
				return
			}
			var env Envelope
			if err := json.Unmarshal(raw, &env); err != nil {
				errors <- err
				return
			}
			switch env.Type {
			case "sfu.answer":
				var p struct {
					SDP string `json:"sdp"`
				}
				if err = json.Unmarshal(env.Payload, &p); err == nil {
					err = pc.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeAnswer, SDP: p.SDP})
				}
			case "sfu.ice":
				var p struct {
					Candidate webrtc.ICECandidateInit `json:"candidate"`
				}
				if err = json.Unmarshal(env.Payload, &p); err == nil {
					err = pc.AddICECandidate(p.Candidate)
				}
			case "sfu.error":
				err = fmt.Errorf("publisher SFU rejected: %s", env.Payload)
			}
			if err != nil {
				errors <- err
				return
			}
		}
	}()
	payload, err := json.Marshal(map[string]any{"room_id": room, "sdp": pc.LocalDescription().SDP})
	if err != nil {
		t.Fatal(err)
	}
	wire, err := json.Marshal(Envelope{Type: "sfu.join", Payload: payload})
	if err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(ctx, websocket.MessageText, wire); err != nil {
		t.Fatal(err)
	}
	ticker := time.NewTicker(25 * time.Millisecond)
	defer ticker.Stop()
	var seq uint16
	for {
		select {
		case err := <-errors:
			t.Fatal(err)
		case <-ctx.Done():
			t.Fatal("publisher track not admitted")
		case <-ticker.C:
			seq++
			if err := track.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, SequenceNumber: seq, Timestamp: uint32(seq) * 960, SSRC: 1}, Payload: []byte{0xf8, 0xff, 0xfe}}); err != nil {
				t.Fatal(err)
			}
			if h.SFUMetrics().ActiveTracks == 1 {
				return
			}
		}
	}
}
