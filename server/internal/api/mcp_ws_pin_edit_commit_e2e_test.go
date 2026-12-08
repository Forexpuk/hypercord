package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"hypercord/server/internal/mcp"
	"hypercord/server/internal/store"
)

func TestMCPWebSocketPinEditCommitAuthority(t *testing.T) {
	testMCPWebSocketMutationCommitAuthority(t, []string{"pin", "unpin", "edit"})
}

func TestMCPWebSocketDeleteCommitAuthority(t *testing.T) {
	testMCPWebSocketMutationCommitAuthority(t, []string{"delete-own", "delete-other"})
}

func testMCPWebSocketMutationCommitAuthority(t *testing.T, operations []string) {
	for _, mode := range []string{"personal", "bot"} {
		for _, operation := range operations {
			for _, change := range []string{"unchanged", "revoked", "expired", "hash", "owner", "scope", "channel", "role", "bot_disabled", "bot_device", "bot_scope", "bot_channel", "storage_error", "foreign", "permission", "no_grant"} {
				deleting := strings.HasPrefix(operation, "delete-")
				if change == "no_grant" && (!deleting || mode != "personal") {
					continue
				}
				if operation == "delete-other" && mode == "bot" && change != "unchanged" {
					continue
				}
				if mode == "personal" && strings.HasPrefix(change, "bot_") {
					continue
				}
				if (mode == "bot" && (change == "role" || change == "permission")) || (operation != "edit" && change == "foreign") {
					continue
				}
				t.Run(fmt.Sprintf("%s/%s/%s", mode, operation, change), func(t *testing.T) {
					srv, router := newTestServer(t, 5)
					_ = createTestSession(t, srv, "commit-owner", "member")
					peerToken := createTestSession(t, srv, "commit-peer", "admin")
					owner, err := srv.store.GetUserByUsername("commit-owner")
					if err != nil {
						t.Fatal(err)
					}
					if err := srv.store.CreateChannelWithACL(store.Channel{ChannelID: "other", Name: "other", CreatedBy: owner.UserID, CreatedAt: 1}); err != nil {
						t.Fatal(err)
					}
					scopes := []string{mcp.ScopeChatRead, mcp.ScopeChatWrite}
					var raw string
					var bot store.Bot
					if mode == "personal" {
						_, raw, err = srv.mcp.CreateMCPKeyForUser(owner.UserID, owner.UserID, "commit-fixture", scopes, "", nil, 0)
					} else {
						bot, raw, err = srv.mcp.CreateBot(owner.UserID, mcp.CreateBotParams{Username: "commitbot", Scopes: scopes})
					}
					if err != nil {
						t.Fatal(err)
					}
					actor, err := srv.mcp.AuthenticateKey(raw)
					if err != nil {
						t.Fatal(err)
					}
					if deleting && mode == "personal" {
						// Distinct own/other permission grants, including negative controls.
						own := operation == "delete-own"
						if change == "no_grant" {
							own = !own
						}
						if _, err := srv.store.UpdateUserPermissions(actor.UserID, map[string]bool{
							"can_delete_own_messages": own, "can_delete_any_messages": !own,
						}); err != nil {
							t.Fatal(err)
						}
					}
					var armed atomic.Bool
					arrived, released := make(chan struct{}), make(chan struct{})
					var once sync.Once
					release := func() { once.Do(func() { close(released) }) }
					ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
						if r.URL.Path != "/ws" || r.Header.Get("X-Test-Commit-Barrier") != "1" {
							router.ServeHTTP(w, r)
							return
						}
						u, d, role, opts, ok := srv.authenticateWebSocketRequest(r)
						if !ok || opts.ValidateMCPLive == nil {
							w.WriteHeader(http.StatusUnauthorized)
							return
						}
						original := opts.ValidateMCPLive
						opts.ValidateMCPLive = func() ([]string, []string, error) {
							scopes, channels, err := original()
							if err == nil && armed.CompareAndSwap(true, false) {
								close(arrived)
								select {
								case <-released:
								case <-r.Context().Done():
									return nil, nil, r.Context().Err()
								}
							}
							return scopes, channels, err
						}
						srv.hub.HandleWSWithOptions(w, r, u, d, role, opts)
					}))
					defer ts.Close()
					defer release()
					ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
					defer cancel()
					dial := func(path, key string, hold bool) *websocket.Conn {
						t.Helper()
						req, err := http.NewRequestWithContext(ctx, http.MethodPost, ts.URL+path, nil)
						if err != nil {
							t.Fatal(err)
						}
						req.Header.Set("Authorization", "Bearer "+key)
						resp, err := http.DefaultClient.Do(req)
						if err != nil {
							t.Fatal(err)
						}
						var out struct {
							Ticket string `json:"ticket"`
						}
						err = json.NewDecoder(resp.Body).Decode(&out)
						resp.Body.Close()
						if err != nil || resp.StatusCode != http.StatusCreated || out.Ticket == "" {
							t.Fatalf("ticket status=%d err=%v", resp.StatusCode, err)
						}
						headers := http.Header{}
						if hold {
							headers.Set("X-Test-Commit-Barrier", "1")
						}
						c, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts.URL, "http")+"/ws?ticket="+out.Ticket, &websocket.DialOptions{HTTPHeader: headers})
						if err != nil {
							t.Fatal(err)
						}
						return c
					}
					observer := dial("/api/ws-ticket", peerToken, false)
					defer observer.CloseNow()
					sender := dial("/api/mcp/ws-ticket", raw, true)
					defer sender.CloseNow()
					type event struct {
						Type    string         `json:"t"`
						ID      string         `json:"id"`
						Payload map[string]any `json:"payload"`
					}
					write := func(c *websocket.Conn, v any) {
						t.Helper()
						b, err := json.Marshal(v)
						if err != nil {
							t.Fatal(err)
						}
						if err := c.Write(ctx, websocket.MessageText, b); err != nil {
							t.Fatal(err)
						}
					}
					read := func(c *websocket.Conn) (event, error) {
						var ev event
						_, b, e := c.Read(ctx)
						if e == nil {
							e = json.Unmarshal(b, &ev)
						}
						return ev, e
					}
					barrier := func(c *websocket.Conn, id string) []event {
						t.Helper()
						write(c, map[string]string{"t": "ping", "id": id})
						var events []event
						for {
							ev, e := read(c)
							if e != nil {
								t.Fatal(e)
							}
							if ev.Type == "pong" && ev.ID == id {
								return events
							}
							events = append(events, ev)
						}
					}
					barrier(observer, "observer-ready")
					barrier(sender, "sender-ready")
					peer, err := srv.store.GetUserByUsername("commit-peer")
					if err != nil {
						t.Fatal(err)
					}
					msg := store.Message{MessageID: "commit-message", ChannelID: "general", SenderUserID: actor.UserID, SenderDeviceID: actor.DeviceID, KeyEpoch: 1, Ciphertext: "original", Nonce: "original", CreatedAt: 1}
					if change == "foreign" || operation == "delete-other" {
						msg.SenderUserID = peer.UserID
					}
					if _, _, err := srv.store.InsertMessageForUser(msg, actor.Role); err != nil {
						t.Fatal(err)
					}
					if operation == "unpin" {
						if err := srv.store.PinMessageForUser(msg.MessageID, actor.UserID, actor.Role, true); err != nil {
							t.Fatal(err)
						}
					}
					before, err := srv.store.GetMessageByID(msg.MessageID)
					if err != nil {
						t.Fatal(err)
					}
					eventType := "msg.pin"
					payload := map[string]any{"message_id": msg.MessageID, "pinned": operation == "pin"}
					if operation == "edit" {
						eventType = "msg.edit"
						payload = map[string]any{"message_id": msg.MessageID, "ciphertext": "edited", "nonce": "edited-nonce"}
					}
					if deleting {
						eventType = "msg.delete"
						payload = map[string]any{"message_id": msg.MessageID}
					}
					armed.Store(true)
					write(sender, map[string]any{"t": eventType, "id": "mutation", "payload": payload})
					select {
					case <-arrived:
					case <-ctx.Done():
						t.Fatal("admission barrier not reached")
					}
					update := func(sql string, args ...any) {
						t.Helper()
						args = append(args, actor.KeyID)
						if _, e := srv.store.DB.Exec(sql, args...); e != nil {
							t.Fatal(e)
						}
					}
					switch change {
					case "unchanged", "foreign", "no_grant":
					case "permission":
						perm := "can_pin_messages"
						switch operation {
						case "edit":
							perm = "can_edit_own_messages"
						case "delete-own":
							perm = "can_delete_own_messages"
						case "delete-other":
							perm = "can_delete_any_messages"
						}
						_, err = srv.store.UpdateUserPermissions(actor.UserID, map[string]bool{perm: false})
					case "revoked":
						err = srv.store.RevokeMCPAPIKey(actor.KeyID, time.Now().Unix())
					case "expired":
						update("UPDATE mcp_api_keys SET expires_at=1 WHERE key_id=?")
					case "owner":
						update("UPDATE mcp_api_keys SET owner_user_id=? WHERE key_id=?", peer.UserID)
					case "hash":
						update("UPDATE mcp_api_keys SET key_hash='replacement-fixture' WHERE key_id=?")
					case "scope":
						update("UPDATE mcp_api_keys SET scopes_json=? WHERE key_id=?", `["chat:read"]`)
					case "channel":
						update("UPDATE mcp_api_keys SET allowed_channels_json=? WHERE key_id=?", `["other"]`)
					case "role":
						err = srv.store.UpdateUserRole(actor.UserID, "admin")
					case "bot_disabled":
						v := false
						_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{Enabled: &v}, 1)
					case "bot_device":
						err = srv.store.RevokeDevice(bot.UserID, actor.DeviceID)
					case "bot_scope":
						v := []string{mcp.ScopeChatRead}
						_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{Scopes: &v}, 1)
					case "bot_channel":
						v := []string{"other"}
						_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{AllowedChannels: &v}, 1)
					case "storage_error":
						_, err = srv.store.DB.Exec("ALTER TABLE mcp_api_keys RENAME TO unavailable_keys")
					}
					if err != nil {
						t.Fatal(err)
					}
					// Queue the completion probe while dispatch remains held. On
					// invalid credentials the subsequent live check closes instead.
					write(sender, map[string]string{"t": "ping", "id": "after-mutation"})
					release()
					valid := change == "unchanged" || change == "foreign" || change == "permission" || change == "no_grant"
					for {
						ev, e := read(sender)
						if e != nil {
							if valid || websocket.CloseStatus(e) != websocket.StatusPolicyViolation {
								t.Fatalf("completion: %v", e)
							}
							break
						}
						if ev.Type == "pong" && ev.ID == "after-mutation" {
							if !valid {
								t.Error("invalid connection remained active")
							}
							break
						}
					}
					after, e := srv.store.GetMessageByID(msg.MessageID)
					if e != nil {
						t.Fatal(e)
					}
					want := 0
					if change == "unchanged" && !(operation == "delete-other" && mode == "bot") {
						want = 1
						if deleting {
							if !after.Deleted || after.Ciphertext != "" || after.Nonce != "" {
								t.Error("authorized delete missing")
							}
						} else if operation == "edit" {
							if after.Ciphertext != "edited" || after.Nonce != "edited-nonce" || after.EditedAt == nil {
								t.Error("authorized edit missing")
							}
						} else if after.Pinned != (operation == "pin") {
							t.Error("authorized pin missing")
						}
					} else {
						if after.Deleted != before.Deleted || after.Pinned != before.Pinned || after.Ciphertext != before.Ciphertext || after.Nonce != before.Nonce || after.EditedAt != nil {
							t.Error("denied mutation persisted")
						}
					}
					events := barrier(observer, "after")
					count := 0
					for _, ev := range events {
						if ev.Type == eventType && ev.Payload["message_id"] == msg.MessageID {
							count++
						}
					}
					if count != want {
						t.Errorf("observer events=%d want=%d", count, want)
					}
				})
			}
		}
	}
}
