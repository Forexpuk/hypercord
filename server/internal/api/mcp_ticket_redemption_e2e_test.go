package api

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"hypercord/server/internal/mcp"
	"hypercord/server/internal/store"
)

func TestMCPWebSocketTicketRedemptionAuthority(t *testing.T) {
	for _, route := range []string{"rest", "rpc"} {
		for _, mode := range []string{"personal", "bot"} {
			for _, change := range []string{"unchanged", "revoked", "expired", "hash", "owner", "disabled", "role", "scope_empty", "scope_narrow", "scope_expand", "bot_binding", "channel_narrow", "channel_expand", "channel_disjoint", "admitted_none", "bot_disabled", "bot_device", "bot_scope", "bot_channel", "storage_error"} {
				if mode == "personal" && ((strings.HasPrefix(change, "bot_") && change != "bot_binding") || change == "admitted_none") {
					continue
				}
				if mode == "bot" && change == "role" {
					continue
				}
				t.Run(route+"/"+mode+"/"+change, func(t *testing.T) {
					srv, router := newTestServer(t, 5)
					_ = createTestSession(t, srv, "ticket-owner", "admin")
					_ = createTestSession(t, srv, "ticket-peer", "admin")
					owner, err := srv.store.GetUserByUsername("ticket-owner")
					if err != nil {
						t.Fatal(err)
					}
					peer, err := srv.store.GetUserByUsername("ticket-peer")
					if err != nil {
						t.Fatal(err)
					}
					if err := srv.store.CreateChannelWithACL(store.Channel{ChannelID: "other", Name: "other", CreatedBy: owner.UserID, CreatedAt: 1}); err != nil {
						t.Fatal(err)
					}
					scopes := []string{mcp.ScopeChatRead, mcp.ScopeChatWrite, mcp.ScopeUsersRead}
					if change == "scope_expand" {
						scopes = []string{mcp.ScopeUsersRead}
					}
					var channels []string
					if change == "channel_expand" || change == "channel_disjoint" || change == "admitted_none" {
						channels = []string{"general"}
					}
					var raw string
					var bot store.Bot
					if mode == "personal" {
						_, raw, err = srv.mcp.CreateMCPKeyForUser(owner.UserID, owner.UserID, "ticket-fixture", scopes, "", channels, 0)
					} else {
						bot, raw, err = srv.mcp.CreateBot(owner.UserID, mcp.CreateBotParams{Username: "ticketbot", Scopes: scopes, AllowedChannels: channels})
					}
					if err != nil {
						t.Fatal(err)
					}
					actor, err := srv.mcp.AuthenticateKey(raw)
					if err != nil {
						t.Fatal(err)
					}
					if change == "admitted_none" {
						v := []string{"other"}
						if _, err := srv.store.UpdateBot(bot.BotID, store.BotPatch{AllowedChannels: &v}, 1); err != nil {
							t.Fatal(err)
						}
					}
					ts := httptest.NewServer(router)
					defer ts.Close()
					client := &http.Client{Timeout: 5 * time.Second}
					var req *http.Request
					if route == "rpc" {
						req, err = http.NewRequest(http.MethodPost, ts.URL+"/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ws_create_ticket","arguments":{}}}`))
						if err == nil {
							req.Header.Set("Content-Type", "application/json")
						}
					} else {
						req, err = http.NewRequest(http.MethodPost, ts.URL+"/api/mcp/ws-ticket", nil)
					}
					if err != nil {
						t.Fatal(err)
					}
					req.Header.Set("Authorization", "Bearer "+raw)
					resp, err := client.Do(req)
					if err != nil {
						t.Fatal(err)
					}
					defer resp.Body.Close()
					var ticket string
					if route == "rpc" {
						var out struct {
							Result struct {
								Content []struct {
									Text string `json:"text"`
								} `json:"content"`
							} `json:"result"`
						}
						if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
							t.Fatal(err)
						}
						if resp.StatusCode != 200 || len(out.Result.Content) != 1 {
							t.Fatal("RPC ticket issuance failed")
						}
						var v struct {
							Ticket string `json:"ticket"`
						}
						if err := json.Unmarshal([]byte(out.Result.Content[0].Text), &v); err != nil {
							t.Fatal(err)
						}
						ticket = v.Ticket
					} else {
						var v struct {
							Ticket string `json:"ticket"`
						}
						if err := json.NewDecoder(resp.Body).Decode(&v); err != nil {
							t.Fatal(err)
						}
						if resp.StatusCode != 201 {
							t.Fatalf("ticket status=%d", resp.StatusCode)
						}
						ticket = v.Ticket
					}
					if ticket == "" {
						t.Fatal("missing ticket")
					}
					deny := false
					wantGeneral, wantOther, wantWrite, wantRead := true, true, true, true
					updateKey := func(sql string, args ...any) {
						t.Helper()
						args = append(args, actor.KeyID)
						if _, err := srv.store.DB.Exec(sql, args...); err != nil {
							t.Fatal(err)
						}
					}
					switch change {
					case "unchanged":
					case "revoked":
						deny = true
						err = srv.store.RevokeMCPAPIKey(actor.KeyID, time.Now().Unix())
					case "expired":
						deny = true
						updateKey("UPDATE mcp_api_keys SET expires_at=1 WHERE key_id=?")
					case "hash":
						deny = true
						updateKey("UPDATE mcp_api_keys SET key_hash='replacement-fixture' WHERE key_id=?")
					case "owner":
						deny = true
						updateKey("UPDATE mcp_api_keys SET owner_user_id=? WHERE key_id=?", peer.UserID)
					case "disabled":
						deny = true
						err = srv.store.DisableUser(actor.UserID)
					case "role":
						deny = true
						err = srv.store.UpdateUserRole(actor.UserID, "member")
					case "scope_empty":
						deny = true
						updateKey("UPDATE mcp_api_keys SET scopes_json='[]' WHERE key_id=?")
					case "scope_narrow":
						wantRead = false
						wantWrite = false
						updateKey("UPDATE mcp_api_keys SET scopes_json='[\"users:read\"]' WHERE key_id=?")
					case "scope_expand":
						wantRead, wantWrite = false, false
						updateKey("UPDATE mcp_api_keys SET scopes_json=? WHERE key_id=?", "[\"users:read\", \"chat:read\", \"chat:write\"]")
						if mode == "bot" {
							v := []string{mcp.ScopeChatRead, mcp.ScopeChatWrite, mcp.ScopeUsersRead}
							_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{Scopes: &v}, 1)
						}
					case "bot_binding":
						deny = true
						if mode == "bot" {
							updateKey("UPDATE mcp_api_keys SET bot_id='' WHERE key_id=?")
						} else {
							// A stored personal key must not acquire a bot binding.
							updateKey("UPDATE mcp_api_keys SET bot_id='nonexistent-fixture' WHERE key_id=?")
						}
					case "channel_narrow":
						wantOther = false
						updateKey("UPDATE mcp_api_keys SET allowed_channels_json='[\"general\"]' WHERE key_id=?")
					case "channel_expand":
						wantOther = false
						updateKey("UPDATE mcp_api_keys SET allowed_channels_json='[]' WHERE key_id=?")
						if mode == "bot" {
							v := []string{}
							_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{AllowedChannels: &v}, 1)
						}
					case "channel_disjoint":
						wantGeneral = false
						wantOther = false
						updateKey("UPDATE mcp_api_keys SET allowed_channels_json='[\"other\"]' WHERE key_id=?")
					case "admitted_none":
						wantGeneral = false
						wantOther = false
						updateKey("UPDATE mcp_api_keys SET allowed_channels_json='[]' WHERE key_id=?")
						v := []string{}
						_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{AllowedChannels: &v}, 1)
					case "bot_disabled":
						deny = true
						v := false
						_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{Enabled: &v}, 1)
					case "bot_device":
						deny = true
						err = srv.store.RevokeDevice(bot.UserID, actor.DeviceID)
					case "bot_scope":
						deny = true
						v := []string{}
						_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{Scopes: &v}, 1)
					case "bot_channel":
						wantOther = false
						v := []string{"general"}
						_, err = srv.store.UpdateBot(bot.BotID, store.BotPatch{AllowedChannels: &v}, 1)
					case "storage_error":
						deny = true
						_, err = srv.store.DB.Exec("ALTER TABLE mcp_api_keys RENAME TO unavailable_keys")
					}
					if err != nil {
						t.Fatal(err)
					}
					ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
					defer cancel()
					url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws?ticket=" + ticket
					conn, response, err := websocket.Dial(ctx, url, nil)
					if conn != nil {
						defer conn.CloseNow()
					}
					if deny {
						if err == nil || response == nil || response.StatusCode != http.StatusUnauthorized {
							t.Errorf("denied ticket accepted or wrong status: %v", err)
						}
					} else {
						if err != nil {
							t.Fatal(err)
						}
						type event struct {
							Type    string         `json:"t"`
							ID      string         `json:"id"`
							Payload map[string]any `json:"payload"`
						}
						write := func(v any) {
							t.Helper()
							b, err := json.Marshal(v)
							if err != nil {
								t.Fatal(err)
							}
							if err := conn.Write(ctx, websocket.MessageText, b); err != nil {
								t.Fatal(err)
							}
						}
						barrier := func(id string) []event {
							t.Helper()
							write(map[string]any{"t": "ping", "id": id})
							var events []event
							for {
								_, b, err := conn.Read(ctx)
								if err != nil {
									t.Fatal(err)
								}
								var ev event
								if err := json.Unmarshal(b, &ev); err != nil {
									t.Fatal(err)
								}
								if ev.Type == "pong" && ev.ID == id {
									return events
								}
								events = append(events, ev)
							}
						}
						barrier("ready")
						for _, ch := range []string{"general", "other"} {
							if !srv.hub.BroadcastChannelEvent(ch, "msg.new", map[string]any{"channel_id": ch, "message_id": "fixture-event"}, "") {
								t.Fatal("broadcast failed")
							}
						}
						seen := map[string]bool{}
						for _, ev := range barrier("outbound") {
							if ev.Type == "msg.new" && ev.Payload["message_id"] == "fixture-event" {
								seen[ev.Payload["channel_id"].(string)] = true
							}
						}
						for ch, want := range map[string]bool{"general": wantRead && wantGeneral, "other": wantRead && wantOther} {
							if seen[ch] != want {
								t.Errorf("event %s=%t want=%t", ch, seen[ch], want)
							}
						}
						for ch, allowed := range map[string]bool{"general": wantGeneral, "other": wantOther} {
							id := "ticket-send-" + ch
							write(map[string]any{"t": "msg.send", "id": id, "payload": map[string]any{"message_id": id, "channel_id": ch, "key_epoch": 1, "ciphertext": "fixture", "nonce": "nonce"}})
							accepted, rejected := false, false
							for _, ev := range barrier("send-" + ch) {
								if ev.ID == id {
									accepted = accepted || ev.Type == "msg.accepted"
									rejected = rejected || (ev.Type == "msg.rejected" && ev.Payload["reason"] == "forbidden")
								}
							}
							msg, err := srv.store.GetMessageByID(id)
							if allowed && wantWrite {
								if !accepted || rejected || err != nil || msg.SenderUserID != actor.UserID {
									t.Errorf("permitted write %s ack=%t denied=%t err=%v", ch, accepted, rejected, err)
								}
							} else {
								if accepted || !rejected || err != store.ErrNotFound {
									t.Errorf("denied write %s ack=%t denied=%t err=%v", ch, accepted, rejected, err)
								}
							}
						}
					}
					// The first attempt consumes the ticket even when reauthorization fails.
					if _, ok := srv.auth.ConsumeWebSocketTicket(ticket); ok {
						t.Error("ticket remained stored after redemption attempt")
					}
					again, reply, err := websocket.Dial(ctx, url, nil)
					if again != nil {
						again.CloseNow()
					}
					if err == nil || reply == nil || reply.StatusCode != http.StatusUnauthorized {
						t.Errorf("ticket reuse accepted or wrong status: %v", err)
					}
				})
			}
		}
	}
}
