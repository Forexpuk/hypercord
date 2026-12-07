package ws

import (
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"hypercord/server/internal/store"
)

func TestWhiteboardClearValidation(t *testing.T) {
	cases := []struct {
		name, payload, wantBoard string
		failWrite                bool
	}{
		{"default", "{}", "default", false},
		{"explicit", `{"board_id":"other"}`, "other", false},
		{"empty ID", `{"board_id":""}`, "default", false},
		{"array", "[]", "", false},
		{"invalid JSON", "{", "", false},
		{"null", "null", "", false},
		{"wrong field type", `{"board_id":false}`, "", false},
		{"null field", `{"board_id":null}`, "", false},
		{"oversize ID", `{"board_id":"` + strings.Repeat("x", 65) + `"}`, "", false},
		{"failed write", `{"board_id":"default"}`, "", true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			st, err := store.Open(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			defer st.Close()
			const user = "clear-user"
			if err := st.CreateUserAndDevice(store.User{
				UserID: user, Username: user, Role: "member", KdfSalt: "fixture", AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32), EncKeyBundle: "fixture", CreatedAt: 1,
			}, store.Device{DeviceID: "clear-device", UserID: user, DeviceName: "fixture", CreatedAt: 1, LastSeenAt: 1}, nil); err != nil {
				t.Fatal(err)
			}
			for _, board := range []string{"default", "other"} {
				if err := st.UpsertWhiteboardElement(store.WhiteboardElement{ID: "element-" + board, BoardID: board, Kind: "rect", DataJSON: "{}", UpdatedBy: user, UpdatedAt: 1}); err != nil {
					t.Fatal(err)
				}
			}
			if tc.failWrite {
				if _, err := st.DB.Exec(`CREATE TRIGGER reject_test_clear BEFORE DELETE ON whiteboard_elements BEGIN SELECT RAISE(ABORT,'synthetic write failure'); END`); err != nil {
					t.Fatal(err)
				}
			}
			hub := NewHub(st, slog.Default())
			RegisterWhiteboardWSModule(hub)
			client := &Client{UserID: user, DeviceID: "clear-device", Role: "member", Send: make(chan []byte, 8)}
			hub.clients[client.DeviceID] = client
			hub.handleMessage(client, Envelope{Type: "wb.clear", Payload: json.RawMessage(tc.payload)})
			for _, board := range []string{"default", "other"} {
				elements, err := st.ListWhiteboardElements(board)
				if err != nil {
					t.Fatal(err)
				}
				want := 1
				if tc.wantBoard == board {
					want = 0
				}
				if len(elements) != want {
					t.Errorf("board %s contains %d elements, want %d", board, len(elements), want)
				}
			}
			if tc.wantBoard == "" {
				select {
				case <-client.Send:
					t.Fatal("rejected clear emitted an event")
				default:
				}
			} else {
				env := readHubTestEnvelope(t, client.Send)
				var event struct {
					BoardID string `json:"board_id"`
				}
				if env.Type != "wb.clear" || json.Unmarshal(env.Payload, &event) != nil || event.BoardID != tc.wantBoard {
					t.Fatal("missing or incorrect clear event")
				}
			}
		})
	}
}
