package api

import (
	"context"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"hypercord/server/internal/auth"
	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
)

func TestQueuedVoiceRecipientAuthority(t *testing.T) {
	testQueuedVoiceAuthority(t, []string{"unchanged", "duplicate_join", "leave", "switch", "leave_rejoin", "evict", "acl", "permission", "disabled", "expiry", "device", "logout", "deleted", "malformed_acl", "storage_error"})
}

func TestQueuedVoiceSourceAuthority(t *testing.T) {
	testQueuedVoiceAuthority(t, []string{"source_unchanged", "source_duplicate_join", "source_leave", "source_switch", "source_leave_rejoin", "source_evict", "source_acl", "source_permission", "source_disabled", "source_expiry", "source_device", "source_logout", "source_replace"})
}

func testQueuedVoiceAuthority(t *testing.T, changes []string) {
	t.Helper()
	for _, change := range changes {
		t.Run(change, func(t *testing.T) {
			srv, router := newTestServer(t, 5)
			senderRole := "admin"
			if strings.HasPrefix(change, "source_") {
				senderRole = "member"
			}
			senderDeviceID := "00000000-0000-4000-8000-000000000001"
			recipientDeviceID := "00000000-0000-4000-8000-000000000002"
			senderToken, senderUser, senderAuthPrivate := createVoiceAuthorityTestSession(t, srv, "voice-sender", senderRole, senderDeviceID)
			recipientToken, recipientUser, _ := createVoiceAuthorityTestSession(t, srv, "voice-recipient", "member", recipientDeviceID)
			const room, second = "voice-fixture", "voice-second"
			for _, id := range []string{room, second} {
				if err := srv.store.CreateChannelWithACL(store.Channel{ChannelID: id, Name: id, Kind: "voice", CreatedBy: senderUser.UserID, CreatedAt: 1, AllowedUsers: []string{senderUser.UserID, recipientUser.UserID}}); err != nil {
					t.Fatal(err)
				}
			}
			senderDevice, senderCtx, sender, releaseSender := openPausedRecipientSocket(t, srv, router, "/api/ws-ticket", senderToken)
			releaseSender()
			senderReadyAt := time.Now()
			recipientDevice, recipientCtx, recipient, releaseRecipient := openPausedRecipientSocket(t, srv, router, "/api/ws-ticket", recipientToken)
			write := func(ctx context.Context, conn *websocket.Conn, typ string, payload map[string]any) {
				t.Helper()
				b, err := json.Marshal(map[string]any{"t": typ, "payload": payload})
				if err != nil {
					t.Fatal(err)
				}
				if err := conn.Write(ctx, websocket.MessageText, b); err != nil {
					t.Fatal(err)
				}
			}
			type event struct {
				Type    string         `json:"t"`
				ID      string         `json:"id"`
				Payload map[string]any `json:"payload"`
			}
			read := func(ctx context.Context, conn *websocket.Conn) event {
				t.Helper()
				_, b, err := conn.Read(ctx)
				if err != nil {
					t.Fatal(err)
				}
				var ev event
				if err := json.Unmarshal(b, &ev); err != nil {
					t.Fatal(err)
				}
				return ev
			}
			waitRoster := func(channel string, want ...string) {
				t.Helper()
				for {
					ev := read(senderCtx, sender)
					if ev.Type != "voice.room_update" || ev.Payload["channel_id"] != channel {
						continue
					}
					var got []string
					for _, p := range ev.Payload["participants"].([]any) {
						got = append(got, p.(map[string]any)["device_id"].(string))
					}
					slices.Sort(got)
					slices.Sort(want)
					if slices.Equal(got, want) {
						return
					}
				}
			}
			join := func(ctx context.Context, conn *websocket.Conn, channel string) {
				write(ctx, conn, "voice.join", map[string]any{"channel_id": channel, "media_e2ee": true})
			}
			join(senderCtx, sender, room)
			waitRoster(room, senderDevice)
			join(recipientCtx, recipient, room)
			waitRoster(room, senderDevice, recipientDevice)
			sealedVoiceKey, err := e2ee.SealRoomKeyV3(make([]byte, 32), recipientUser.IdentityPubkey, nil, e2ee.RoomKeyContext{
				RoomScope: "voice:" + room, Epoch: 1, RecipientType: "user", RecipientID: recipientUser.UserID,
			})
			if err != nil {
				t.Fatal(err)
			}
			voiceDistribution := e2ee.VoiceMediaKeyDistribution{
				ChannelID: room, SenderUserID: senderUser.UserID, SenderDeviceID: senderDevice,
				RecipientUserID: recipientUser.UserID, RecipientDeviceID: recipientDevice,
				Epoch: 1, SealedKey: sealedVoiceKey, RevokeOldKeys: true,
			}
			voiceDistributionMessage, err := e2ee.VoiceMediaKeyDistributionMessage(voiceDistribution)
			if err != nil {
				t.Fatal(err)
			}
			voiceDistributionSignature := ed25519.Sign(senderAuthPrivate, voiceDistributionMessage)
			write(senderCtx, sender, "voice.key_dist", map[string]any{
				"channel_id": room, "to_device_id": recipientDevice, "epoch": 1,
				"sealed_key": sealedVoiceKey, "nonce": "", "revoke_old_keys": true,
				"signature": base64.RawURLEncoding.EncodeToString(voiceDistributionSignature),
			})
			write(senderCtx, sender, "voice.key_request", map[string]any{"channel_id": room, "to_device_id": recipientDevice, "reason": "direct"})
			write(senderCtx, sender, "voice.key_request", map[string]any{"channel_id": room, "reason": "broadcast"})
			if err := sender.Write(senderCtx, websocket.MessageText, []byte(`{"t":"ping","id":"keys-enqueued"}`)); err != nil {
				t.Fatal(err)
			}
			for {
				ev := read(senderCtx, sender)
				if ev.Type == "pong" && ev.ID == "keys-enqueued" {
					break
				}
			}

			freshSourceRequest := func() {
				t.Helper()
				write(senderCtx, sender, "voice.key_request", map[string]any{"channel_id": room, "to_device_id": recipientDevice, "reason": "new-source"})
				if err := sender.Write(senderCtx, websocket.MessageText, []byte(`{"t":"ping","id":"source-enqueued"}`)); err != nil {
					t.Fatal(err)
				}
				for {
					ev := read(senderCtx, sender)
					if ev.Type == "pong" && ev.ID == "source-enqueued" {
						break
					}
				}
			}
			switch change {
			case "source_duplicate_join":
				join(senderCtx, sender, room)
				waitRoster(room, senderDevice, recipientDevice)
			case "source_leave", "source_leave_rejoin":
				write(senderCtx, sender, "voice.leave", map[string]any{"channel_id": room})
				waitRoster(room, recipientDevice)
				if change == "source_leave_rejoin" {
					join(senderCtx, sender, room)
					waitRoster(room, senderDevice, recipientDevice)
					freshSourceRequest()
				}
			case "source_switch":
				join(senderCtx, sender, second)
				waitRoster(room, recipientDevice)
				waitRoster(second, senderDevice)
			case "source_evict":
				srv.hub.EvictVoiceUser(senderUser.UserID)
				waitRoster(room, recipientDevice)
			case "source_acl":
				err = srv.store.UpdateChannel(room, room, []string{recipientUser.UserID})
			case "source_permission":
				_, err = srv.store.UpdateUserPermissions(senderUser.UserID, map[string]bool{"can_use_voice": false})
			case "source_disabled":
				err = srv.store.DisableUser(senderUser.UserID)
			case "source_expiry":
				_, err = srv.store.DB.Exec("UPDATE sessions SET expires_at=1 WHERE user_id=?", senderUser.UserID)
			case "source_device":
				err = srv.store.RevokeDevice(senderUser.UserID, senderDevice)
			case "source_logout":
				_, err = srv.store.DB.Exec("DELETE FROM sessions WHERE user_id=?", senderUser.UserID)
			case "source_replace":
				// Honor the auth manager's one-second per-device ticket
				// interval. The delivery barrier remains held throughout.
				timer := time.NewTimer(time.Until(senderReadyAt.Add(time.Second)))
				defer timer.Stop()
				select {
				case <-timer.C:
				case <-senderCtx.Done():
					t.Fatal("ticket interval exceeded fixture deadline")
				}
				// Read the old close handshake while the new ticket is redeemed.
				old, oldCtx := sender, senderCtx
				drained := make(chan struct{})
				go func() {
					defer close(drained)
					for {
						if _, _, err := old.Read(oldCtx); err != nil {
							return
						}
					}
				}()
				var nextDevice string
				var release func()
				nextDevice, senderCtx, sender, release = openPausedRecipientSocket(t, srv, router, "/api/ws-ticket", senderToken)
				release()
				if nextDevice != senderDevice {
					t.Fatal("replacement changed device")
				}
				select {
				case <-drained:
				case <-senderCtx.Done():
					t.Fatal("old transport did not close")
				}
				join(senderCtx, sender, room)
				waitRoster(room, senderDevice, recipientDevice)
				freshSourceRequest()
			case "duplicate_join":
				join(recipientCtx, recipient, room)
				waitRoster(room, senderDevice, recipientDevice)
			case "leave", "leave_rejoin":
				write(recipientCtx, recipient, "voice.leave", map[string]any{"channel_id": room})
				waitRoster(room, senderDevice)
				if change == "leave_rejoin" {
					join(recipientCtx, recipient, room)
					waitRoster(room, senderDevice, recipientDevice)
					write(senderCtx, sender, "voice.key_request", map[string]any{"channel_id": room, "to_device_id": recipientDevice, "reason": "new-membership"})
					if err := sender.Write(senderCtx, websocket.MessageText, []byte(`{"t":"ping","id":"fresh-enqueued"}`)); err != nil {
						t.Fatal(err)
					}
					for {
						ev := read(senderCtx, sender)
						if ev.Type == "pong" && ev.ID == "fresh-enqueued" {
							break
						}
					}
				}
			case "switch":
				join(recipientCtx, recipient, second)
				waitRoster(room, senderDevice)
				waitRoster(second, recipientDevice)
			case "evict":
				srv.hub.EvictVoiceUser(recipientUser.UserID)
				waitRoster(room, senderDevice)
			case "acl":
				err = srv.store.UpdateChannel(room, room, []string{senderUser.UserID})
			case "permission":
				_, err = srv.store.UpdateUserPermissions(recipientUser.UserID, map[string]bool{"can_use_voice": false})
			case "disabled":
				err = srv.store.DisableUser(recipientUser.UserID)
			case "expiry":
				_, err = srv.store.DB.Exec("UPDATE sessions SET expires_at=1 WHERE user_id=?", recipientUser.UserID)
			case "device":
				err = srv.store.RevokeDevice(recipientUser.UserID, recipientDevice)
			case "logout":
				_, err = srv.store.DB.Exec("DELETE FROM sessions WHERE user_id=?", recipientUser.UserID)
			case "deleted":
				err = srv.store.DeleteChannel(room)
			case "malformed_acl":
				_, err = srv.store.DB.Exec("UPDATE channels SET allowed_users='not-json' WHERE channel_id=?", room)
			case "storage_error":
				_, err = srv.store.DB.Exec("ALTER TABLE channels RENAME TO unavailable_channels")
			}
			if err != nil {
				t.Fatal(err)
			}
			srv.hub.SendToDevice(recipientDevice, "fixture.after", nil)
			releaseRecipient()
			var order []string
			for {
				ev := read(recipientCtx, recipient)
				switch ev.Type {
				case "fixture.before", "fixture.after":
					order = append(order, ev.Type)
				case "voice.evicted":
					order = append(order, ev.Type)
					if ev.Payload["reason"] != "permission_revoked" {
						t.Errorf("unexpected eviction: %+v", ev.Payload)
					}
				case "voice.key_dist", "voice.key_request":
					if ev.Payload["channel_id"] != room || ev.Payload["from_device_id"] != senderDevice || ev.Payload["from_user_id"] != senderUser.UserID {
						t.Errorf("incorrect voice audience payload: %+v", ev.Payload)
					}
					if ev.Type == "voice.key_dist" {
						if ev.Payload["epoch"] != float64(1) || ev.Payload["sealed_key"] != sealedVoiceKey || ev.Payload["nonce"] != "" ||
							ev.Payload["revoke_old_keys"] != true || ev.Payload["to_user_id"] != recipientUser.UserID ||
							ev.Payload["to_device_id"] != recipientDevice || ev.Payload["signature"] != base64.RawURLEncoding.EncodeToString(voiceDistributionSignature) || len(ev.Payload) != 10 {
							t.Errorf("incorrect distribution payload: %+v", ev.Payload)
						}
						order = append(order, ev.Type)
					} else {
						if len(ev.Payload) != 4 {
							t.Errorf("incorrect request payload: %+v", ev.Payload)
						}
						order = append(order, "voice.key_request/"+ev.Payload["reason"].(string))
					}
				}
				if ev.Type == "fixture.after" {
					break
				}
			}
			want := []string{"fixture.before"}
			if change == "unchanged" || change == "duplicate_join" || change == "source_unchanged" || change == "source_duplicate_join" {
				want = append(want, "voice.key_dist", "voice.key_request/direct", "voice.key_request/broadcast")
			}
			if change == "leave_rejoin" {
				want = append(want, "voice.key_request/new-membership")
			}
			if change == "source_leave_rejoin" || change == "source_replace" {
				want = append(want, "voice.key_request/new-source")
			}
			if change == "evict" {
				want = append(want, "voice.evicted")
			}
			want = append(want, "fixture.after")
			if !slices.Equal(order, want) {
				t.Errorf("voice delivery order=%v want=%v", order, want)
			}
		})
	}
}

func createVoiceAuthorityTestSession(t *testing.T, srv *Server, username, role, deviceID string) (string, store.User, ed25519.PrivateKey) {
	t.Helper()
	authPub, authPrivateKey, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivateKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	userID := uuid.NewString()
	identityPub := identityPrivateKey.PublicKey().Bytes()
	keyRecordMessage, err := e2ee.AccountKeyRecordMessage(userID, 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	keyRecordSignature := ed25519.Sign(authPrivateKey, keyRecordMessage)
	now := time.Now().Unix()
	user := store.User{
		UserID: userID, Username: username, Role: role, KdfSalt: "voice-fixture-salt",
		AuthPubkey: authPub, IdentityPubkey: identityPub, KeyGeneration: 1,
		KeyRecordSignature: keyRecordSignature, KeyRecordSignerUserID: userID,
		EncKeyBundle: "voice-fixture-bundle", CreatedAt: now,
	}
	device := store.Device{DeviceID: deviceID, UserID: userID, DeviceName: "voice-fixture", CreatedAt: now, LastSeenAt: now}
	if err := srv.store.CreateUserAndDevice(user, device, nil); err != nil {
		t.Fatal(err)
	}
	token, hash, err := auth.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.store.CreateSession(hash, userID, deviceID, time.Now().Add(auth.SessionTTL).Unix()); err != nil {
		t.Fatal(err)
	}
	return token, user, authPrivateKey
}
