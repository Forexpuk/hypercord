package ws

import (
	"encoding/json"
	"log/slog"
	"testing"

	"hypercord/server/internal/store"
)

func TestAdmittedMCPPinEditRechecksCommitAuthority(t *testing.T) {
	testAdmittedMCPMutationRechecksCommitAuthority(t, []string{"pin", "unpin", "edit"})
}

func TestAdmittedMCPDeleteRechecksCommitAuthority(t *testing.T) {
	testAdmittedMCPMutationRechecksCommitAuthority(t, []string{"delete-own", "delete-other"})
}

func testAdmittedMCPMutationRechecksCommitAuthority(t *testing.T, operations []string) {
	for _, operation := range operations {
		for _, mode := range []string{"personal", "bot"} {
			if operation == "delete-other" && mode == "bot" {
				continue // Bots cannot delete another user's message; covered by the network test.
			}
			deleting := operation == "delete-own" || operation == "delete-other"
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
					if change == "unchanged" {
						if deleting {
							if !after.Deleted || after.Ciphertext != "" || after.Nonce != "" {
								t.Error("allowed delete missing")
							}
						} else if operation == "edit" {
							if after.Ciphertext != "edited" || after.Nonce != "edited-nonce" || after.EditedAt == nil {
								t.Error("allowed edit missing")
							}
						} else if after.Pinned != (operation == "pin") {
							t.Error("allowed pin missing")
						}
						for _, c := range []*Client{sender, peer} {
							if ev := readHubTestEnvelope(t, c.Send); ev.Type != typ {
								t.Errorf("event %s want %s", ev.Type, typ)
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
