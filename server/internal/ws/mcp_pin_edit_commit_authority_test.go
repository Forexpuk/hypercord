package ws

import (
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"hypercord/server/internal/store"
)

func TestAdmittedMCPPinEditRechecksCommitAuthority(t *testing.T) {
	testAdmittedMCPMutationRechecksCommitAuthority(t, []string{"pin", "unpin", "edit"})
}

func TestAdmittedMCPDeleteRechecksCommitAuthority(t *testing.T) {
	testAdmittedMCPMutationRechecksCommitAuthority(t, []string{"delete-own", "delete-other"})
}

func TestAdmittedMCPReactionTodoRechecksCommitAuthority(t *testing.T) {
	testAdmittedMCPMutationRechecksCommitAuthority(t, []string{"reaction-add", "reaction-remove", "todo-create", "todo-clear"})
}

func testAdmittedMCPMutationRechecksCommitAuthority(t *testing.T, operations []string) {
	for _, operation := range operations {
		for _, mode := range []string{"personal", "bot"} {
			if operation == "delete-other" && mode == "bot" {
				continue // Bots cannot delete another user's message; covered by the network test.
			}
			deleting := operation == "delete-own" || operation == "delete-other"
			reaction := strings.HasPrefix(operation, "reaction-")
			todo := strings.HasPrefix(operation, "todo-")
			for _, change := range []string{"unchanged", "missing_binding", "wrong_binding", "wrong_device", "wrong_hash", "wrong_bot"} {
				t.Run(operation+"/"+mode+"/"+change, func(t *testing.T) {
					st, err := store.Open(t.TempDir())
					if err != nil {
						t.Fatal(err)
					}
					defer st.Close()
					user := func(id, role string) store.User {
						return store.User{UserID: id, Username: id, Role: role, KdfSalt: "fixture", AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32), EncKeyBundle: "fixture", CreatedAt: 1, IsBot: role == "bot"}
					}
					device := func(id, userID string) store.Device {
						return store.Device{DeviceID: id, UserID: userID, CreatedAt: 1, LastSeenAt: 1}
					}
					for _, id := range []string{"actor", "peer"} {
						if err := st.CreateUserAndDevice(user(id, "admin"), device(id+"-device", id), nil); err != nil {
							t.Fatal(err)
						}
					}
					if err := st.CreateChannelWithACL(store.Channel{ChannelID: "other", Name: "other", CreatedBy: "actor", CreatedAt: 1}); err != nil {
						t.Fatal(err)
					}
					scopes := []string{"chat:read", "chat:write"}
					key := store.MCPAPIKey{KeyID: "fixture-key", KeyHash: "fixture-hash", Name: "fixture", OwnerUserID: "actor", CreatedBy: "actor", Scopes: scopes, CreatedAt: 1}
					senderID, deviceID, role := "actor", "mcp-"+key.KeyID, "admin"
					botID := ""
					if mode == "bot" {
						botID = "fixture-bot"
						senderID = "bot-user"
						deviceID = "bot-" + botID
						role = "bot"
						key.OwnerUserID = senderID
						key.BotID = botID
						bot := store.Bot{BotID: botID, UserID: senderID, OwnerUserID: "actor", Enabled: true, Scopes: scopes, CreatedAt: 1, UpdatedAt: 1}
						err = st.CreateBotAtomic(2, user(senderID, role), device(deviceID, senderID), bot, key)
					} else {
						err = st.CreateMCPAPIKey(key)
					}
					if err != nil {
						t.Fatal(err)
					}
					hub := NewHub(st, slog.Default())
					sender := &Client{UserID: senderID, DeviceID: deviceID, Role: role, MCPKeyID: key.KeyID, Scopes: normalizedGrantMap(scopes), Send: make(chan []byte, 16), mcpAuthority: store.MCPMessageAuthority{KeyID: key.KeyID, KeyHash: key.KeyHash, BotID: botID}}
					sender.validateMCPLive = func() ([]string, []string, error) { return scopes, nil, nil }
					peer := &Client{UserID: "peer", DeviceID: "peer-device", Role: "admin", Send: make(chan []byte, 16)}
					hub.clients[sender.DeviceID] = sender
					hub.clients[peer.DeviceID] = peer
					msg := store.Message{MessageID: "target", ChannelID: "general", SenderUserID: senderID, SenderDeviceID: deviceID, KeyEpoch: 1, Ciphertext: "original", Nonce: "original", CreatedAt: 1}
					if operation == "delete-other" {
						msg.SenderUserID, msg.SenderDeviceID = peer.UserID, peer.DeviceID
					}
					if _, _, err := st.InsertMessageForUser(msg, role); err != nil {
						t.Fatal(err)
					}
					if operation == "unpin" {
						if err := st.PinMessageForUser(msg.MessageID, senderID, role, true); err != nil {
							t.Fatal(err)
						}
					}
					// Seed unrelated state to check mutation isolation in both outcomes.
					if reaction {
						if active, err := st.ToggleReactionForUser(msg.MessageID, peer.UserID, "admin", "fixture"); err != nil || !active {
							t.Fatalf("seed peer reaction: active=%v err=%v", active, err)
						}
						if operation == "reaction-remove" {
							if active, err := st.ToggleReactionForUser(msg.MessageID, senderID, role, "fixture"); err != nil || !active {
								t.Fatalf("seed actor reaction: active=%v err=%v", active, err)
							}
						}
					}
					if todo {
						if err := st.SetTodoCheckForUser(msg.MessageID, 2, true, peer.UserID, "admin"); err != nil {
							t.Fatal(err)
						}
						if operation == "todo-clear" {
							if err := st.SetTodoCheckForUser(msg.MessageID, 1, true, senderID, role); err != nil {
								t.Fatal(err)
							}
						}
					}
					before, err := st.GetMessageByID(msg.MessageID)
					if err != nil {
						t.Fatal(err)
					}
					typ := "msg.pin"
					payload := map[string]any{"message_id": msg.MessageID, "pinned": operation == "pin"}
					if operation == "edit" {
						typ = "msg.edit"
						payload = map[string]any{"message_id": msg.MessageID, "ciphertext": "edited", "nonce": "edited-nonce"}
					}
					if deleting {
						typ = "msg.delete"
						payload = map[string]any{"message_id": msg.MessageID}
					}
					if reaction {
						typ = "msg.react"
						payload = map[string]any{"message_id": msg.MessageID, "emoji": "fixture"}
					}
					if todo {
						typ = "msg.todo.toggle"
						payload = map[string]any{"message_id": msg.MessageID, "item_idx": 1, "done": operation == "todo-create"}
					}
					b, err := json.Marshal(payload)
					if err != nil {
						t.Fatal(err)
					}
					env := Envelope{Type: typ, Payload: b}
					// Capture valid persisted authority before changing it, then invoke the
					// real dispatcher as if the socket admission had already succeeded.
					if _, _, err := st.MCPWebSocketGrants(key.KeyID, key.KeyHash, botID, senderID, deviceID, role); err != nil {
						t.Fatal(err)
					}
					switch change {
					case "unchanged":
					case "wrong_hash":
						sender.mcpAuthority.KeyHash = "different"
					case "wrong_bot":
						sender.mcpAuthority.BotID = "different"
					case "missing_binding":
						sender.mcpAuthority = store.MCPMessageAuthority{}
					case "wrong_binding":
						sender.mcpAuthority.KeyID = "other-key"
					case "wrong_device":
						// A non-assigned device cannot become the WebSocket sender. The
						// personal case even owns an active device with that ID.
						if mode == "personal" {
							deviceID = senderID + "-device"
						} else {
							deviceID = "other-device"
						}
						delete(hub.clients, sender.DeviceID)
						sender.DeviceID = deviceID
						hub.clients[sender.DeviceID] = sender
					}
					if err != nil {
						t.Fatal(err)
					}
					hub.handleMessage(sender, env)
					after, err := st.GetMessageByID(msg.MessageID)
					if err != nil {
						t.Fatal(err)
					}
					if reaction {
						wantActor := 0
						if (operation == "reaction-add" && change == "unchanged") || (operation == "reaction-remove" && change != "unchanged") {
							wantActor = 1
						}
						var actorRows, peerRows, total int
						if err := st.DB.QueryRow("SELECT COUNT(*) FROM reactions WHERE message_id=? AND user_id=? AND emoji=?", msg.MessageID, senderID, "fixture").Scan(&actorRows); err != nil {
							t.Fatal(err)
						}
						if err := st.DB.QueryRow("SELECT COUNT(*) FROM reactions WHERE message_id=? AND user_id=? AND emoji=?", msg.MessageID, peer.UserID, "fixture").Scan(&peerRows); err != nil {
							t.Fatal(err)
						}
						if err := st.DB.QueryRow("SELECT COUNT(*) FROM reactions WHERE message_id=?", msg.MessageID).Scan(&total); err != nil {
							t.Fatal(err)
						}
						if actorRows != wantActor || peerRows != 1 || total != wantActor+1 {
							t.Errorf("reaction state actor=%d peer=%d total=%d want actor=%d peer=1 total=%d", actorRows, peerRows, total, wantActor, wantActor+1)
						}
					}
					if todo {
						wantRows, wantDone := 0, 0
						if operation == "todo-clear" {
							wantRows, wantDone = 1, 1
							if change == "unchanged" {
								wantDone = 0
							}
						} else if change == "unchanged" {
							wantRows, wantDone = 1, 1
						}
						var rows, done, other, total int
						if err := st.DB.QueryRow("SELECT COUNT(*), COALESCE(SUM(done),0) FROM todo_checks WHERE message_id=? AND item_idx=1", msg.MessageID).Scan(&rows, &done); err != nil {
							t.Fatal(err)
						}
						if err := st.DB.QueryRow("SELECT COUNT(*) FROM todo_checks WHERE message_id=? AND item_idx=2 AND done=1", msg.MessageID).Scan(&other); err != nil {
							t.Fatal(err)
						}
						if err := st.DB.QueryRow("SELECT COUNT(*) FROM todo_checks WHERE message_id=?", msg.MessageID).Scan(&total); err != nil {
							t.Fatal(err)
						}
						if rows != wantRows || done != wantDone || other != 1 || total != wantRows+1 {
							t.Errorf("checklist state rows=%d done=%d other=%d total=%d want rows=%d done=%d other=1 total=%d", rows, done, other, total, wantRows, wantDone, wantRows+1)
						}
					}
					if change == "unchanged" {
						if deleting {
							if !after.Deleted || after.Ciphertext != "" || after.Nonce != "" {
								t.Error("allowed delete missing")
							}
						} else if operation == "edit" {
							if after.Ciphertext != "edited" || after.Nonce != "edited-nonce" || after.EditedAt == nil {
								t.Error("allowed edit missing")
							}
						} else if !reaction && !todo && after.Pinned != (operation == "pin") {
							t.Error("allowed pin missing")
						}
						for _, c := range []*Client{sender, peer} {
							ev := readHubTestEnvelope(t, c.Send)
							if ev.Type != typ {
								t.Errorf("event %s want %s", ev.Type, typ)
							}
							if reaction || todo {
								var payload map[string]any
								if err := json.Unmarshal(ev.Payload, &payload); err != nil {
									t.Fatal(err)
								}
								if payload["message_id"] != msg.MessageID || payload["user_id"] != senderID {
									t.Errorf("wrong mutation event identity: %+v", payload)
								}
								if reaction && (payload["emoji"] != "fixture" || payload["active"] != (operation == "reaction-add")) {
									t.Errorf("wrong reaction event: %+v", payload)
								}
								if todo && (payload["item_idx"] != float64(1) || payload["done"] != (operation == "todo-create")) {
									t.Errorf("wrong checklist event: %+v", payload)
								}
							}
						}
					} else {
						if after.Deleted != before.Deleted || after.Ciphertext != before.Ciphertext || after.Nonce != before.Nonce || after.Pinned != before.Pinned || after.EditedAt != nil {
							t.Error("denied mutation persisted")
						}
					}
					for _, c := range []*Client{sender, peer} {
						for len(c.Send) > 0 {
							t.Errorf("unexpected event: %s", <-c.Send)
						}
					}
				})
			}
		}
	}
}
