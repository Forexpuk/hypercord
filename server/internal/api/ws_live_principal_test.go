package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"hypercord/server/internal/store"
	"hypercord/server/internal/ws"
)

// Real authenticated HTTP ticket, WebSocket upgrade and SQLite. Simulate a
// principal removed from the authoritative store while a connection is live.
func TestWebSocketLivePrincipalRemoval(t *testing.T) {
	srv, h := newTestServer(t, 10)
	token := createTestSession(t, srv, "principal-fixture", "member")
	user, err := srv.store.GetUserByUsername("principal-fixture")
	if err != nil {
		t.Fatal(err)
	}
	ticketResponse := doJSON(t, h, http.MethodPost, "/api/ws-ticket", token, nil)
	if ticketResponse.Code != http.StatusCreated {
		t.Fatalf("ticket status %d", ticketResponse.Code)
	}
	var ticket struct {
		Ticket string `json:"ticket"`
	}
	if err := json.Unmarshal(ticketResponse.Body.Bytes(), &ticket); err != nil || ticket.Ticket == "" {
		t.Fatal("invalid fixture ticket")
	}
	ts := httptest.NewServer(h)
	defer ts.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ts.URL, "http")+"/ws?ticket="+url.QueryEscape(ticket.Ticket), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()
	send := func(id string, want string) {
		t.Helper()
		payload, err := json.Marshal(map[string]any{"message_id": id, "channel_id": "general", "key_epoch": 1, "ciphertext": "fixture", "nonce": "fixture"})
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(ws.Envelope{Type: "msg.send", ID: id, Payload: payload})
		if err != nil {
			t.Fatal(err)
		}
		if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
			t.Fatal(err)
		}
		for {
			_, raw, err := conn.Read(ctx)
			if err != nil {
				t.Fatal(err)
			}
			var ev ws.Envelope
			if err := json.Unmarshal(raw, &ev); err != nil {
				t.Fatal(err)
			}
			if ev.ID == id && (ev.Type == "msg.accepted" || ev.Type == "msg.rejected" || ev.Type == "msg.uncertain") {
				if ev.Type != want {
					t.Fatalf("live principal message outcome = %s, want %s", ev.Type, want)
				}
				return
			}
		}
	}
	send("principal-before-removal", "msg.accepted")
	// This is a disposable database fault/lifecycle fixture, not a public
	// account-deletion API or an assertion about a remotely reachable race.
	tx, err := srv.store.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	for _, q := range []string{"DELETE FROM sessions WHERE user_id=?", "DELETE FROM devices WHERE user_id=?", "DELETE FROM users WHERE user_id=?"} {
		if _, err := tx.Exec(q, user.UserID); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.GetUserByID(user.UserID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("fixture principal was not removed: %v", err)
	}
	send("principal-after-removal", "msg.rejected")
	if _, err := srv.store.GetMessageChannelID("principal-after-removal"); !errors.Is(err, store.ErrNotFound) {
		t.Fatal("denied operation changed storage")
	}
}
