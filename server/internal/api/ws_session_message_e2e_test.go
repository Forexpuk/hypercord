package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestSessionMessageWriteAndRetryOverWebSocket(t *testing.T) {
	srv, router := newTestServer(t, 3)
	token := createTestSession(t, srv, "session-message", "member")
	peerToken := createTestSession(t, srv, "session-peer", "member")
	peer, err := srv.store.GetUserByUsername("session-peer")
	if err != nil {
		t.Fatal(err)
	}
	dmResponse := doJSON(t, router, http.MethodPost, "/api/channels/dm", token, map[string]any{"user_id": peer.UserID})
	if dmResponse.Code != http.StatusOK && dmResponse.Code != http.StatusCreated {
		t.Fatalf("DM: %d %s", dmResponse.Code, dmResponse.Body.String())
	}
	var dm struct {
		ChannelID string `json:"channel_id"`
	}
	if err := json.Unmarshal(dmResponse.Body.Bytes(), &dm); err != nil || dm.ChannelID == "" {
		t.Fatalf("DM response: %v", err)
	}
	ts := httptest.NewServer(router)
	defer ts.Close()
	conn := dialTestWS(t, ts.URL, token)
	defer conn.CloseNow()
	receiver := dialTestWS(t, ts.URL, peerToken)
	defer receiver.CloseNow()
	readWSEvent(t, conn, "voice.snapshot", 3*time.Second)
	readWSEvent(t, receiver, "voice.snapshot", 3*time.Second)
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	type event struct {
		Type    string `json:"t"`
		ID      string `json:"id"`
		Payload struct {
			MessageID string `json:"message_id"`
			Seq       int64  `json:"seq"`
			IsSystem  bool   `json:"is_system"`
			Reason    string `json:"reason"`
		} `json:"payload"`
	}
	send := func(c *websocket.Conn, value any) {
		t.Helper()
		raw, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		if err := c.Write(ctx, websocket.MessageText, raw); err != nil {
			t.Fatal(err)
		}
	}
	read := func(c *websocket.Conn) event {
		t.Helper()
		_, raw, err := c.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var e event
		if err := json.Unmarshal(raw, &e); err != nil {
			t.Fatal(err)
		}
		return e
	}
	for _, tc := range []struct {
		id, ch          string
		system, hasFile bool
	}{{"ordinary", "general", false, false}, {"attachment", "general", false, true}, {"system", dm.ChannelID, true, false}} {
		payload := map[string]any{"message_id": tc.id, "channel_id": tc.ch, "key_epoch": 1, "ciphertext": "fixture", "nonce": "fixture"}
		if tc.hasFile {
			payload["has_file"] = true
		}
		if tc.system {
			payload["is_system"] = true
			payload["system_type"] = "call_ended"
		}
		request := map[string]any{"t": "msg.send", "id": tc.id, "payload": payload}
		send(conn, request)
		var first event
		for {
			e := read(conn)
			if e.Type == "msg.rejected" || e.Type == "msg.uncertain" {
				t.Fatalf("send failed: %+v", e)
			}
			if e.Type == "msg.accepted" && e.ID == tc.id {
				first = e
				break
			}
		}
		if first.Payload.Seq <= 0 || first.Payload.MessageID != tc.id {
			t.Fatalf("ack: %+v", first)
		}
		for {
			e := read(receiver)
			if e.Type == "msg.new" && e.Payload.MessageID == tc.id {
				if e.Payload.Seq != first.Payload.Seq || e.Payload.IsSystem != tc.system {
					t.Fatalf("broadcast: %+v", e)
				}
				break
			}
		}
		send(conn, request)
		for {
			e := read(conn)
			if e.Type == "msg.new" && e.Payload.MessageID == tc.id {
				t.Fatal("duplicate sender broadcast")
			}
			if e.Type == "msg.rejected" || e.Type == "msg.uncertain" {
				t.Fatalf("retry failed: %+v", e)
			}
			if e.Type == "msg.accepted" && e.ID == tc.id {
				if e.Payload.Seq != first.Payload.Seq {
					t.Fatal("retry sequence changed")
				}
				break
			}
		}
		send(receiver, map[string]any{"t": "ping", "id": "peer-barrier"})
		for {
			e := read(receiver)
			if e.Type == "msg.new" && e.Payload.MessageID == tc.id {
				t.Fatal("duplicate recipient broadcast")
			}
			if e.Type == "pong" && e.ID == "peer-barrier" {
				break
			}
		}
		if !tc.system {
			payload["has_file"] = !tc.hasFile
			send(conn, request)
			for {
				e := read(conn)
				if e.Type == "msg.new" && e.Payload.MessageID == tc.id {
					t.Fatal("conflict emitted sender broadcast")
				}
				if e.ID == tc.id && (e.Type == "msg.accepted" || e.Type == "msg.rejected" || e.Type == "msg.uncertain") {
					if e.Type != "msg.rejected" || e.Payload.Reason != "message_id_conflict" {
						t.Errorf("attachment identity conflict: %+v", e)
					}
					break
				}
			}
			send(receiver, map[string]any{"t": "ping", "id": "conflict-barrier"})
			for {
				e := read(receiver)
				if e.Type == "msg.new" && e.Payload.MessageID == tc.id {
					t.Fatal("conflict emitted recipient broadcast")
				}
				if e.Type == "pong" && e.ID == "conflict-barrier" {
					break
				}
			}
			var file bool
			if err := srv.store.DB.QueryRow("SELECT has_file FROM messages WHERE message_id = ?", tc.id).Scan(&file); err != nil || file != tc.hasFile {
				t.Fatalf("attachment flag changed: %t %v", file, err)
			}
		}
		var copies int
		if err := srv.store.DB.QueryRow("SELECT COUNT(*) FROM messages WHERE message_id = ?", tc.id).Scan(&copies); err != nil || copies != 1 {
			t.Fatalf("stored copies: %d %v", copies, err)
		}
		stored, err := srv.store.GetMessageByID(tc.id)
		if err != nil || stored.IsSystem != tc.system || stored.Seq != first.Payload.Seq {
			t.Fatalf("persisted record: %+v %v", stored, err)
		}
		if tc.system && stored.SenderUserID != "" {
			t.Fatal("system sender leaked")
		}
	}
	// Preserve the production logout path and its existing revocation behavior.
	done := make(chan int, 1)
	go func() { done <- doRaw(t, router, http.MethodPost, "/api/auth/logout", token, nil).Code }()
	for {
		_, _, err := conn.Read(ctx)
		if err != nil {
			if websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
				t.Fatalf("logout close: %v", err)
			}
			break
		}
	}
	select {
	case status := <-done:
		if status != http.StatusOK {
			t.Fatalf("logout: %d", status)
		}
	case <-ctx.Done():
		t.Fatal("logout did not complete")
	}
	if _, err := srv.store.GetMessageByID("ordinary"); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.GetMessageByID("system"); err != nil {
		t.Fatal(err)
	}
}
