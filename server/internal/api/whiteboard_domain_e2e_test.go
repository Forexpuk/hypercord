package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"hypercord/server/internal/modules"
	"hypercord/server/internal/store"
)

func TestWhiteboardDomainHTTPWebSocketParity(t *testing.T) {
	srv, handler := newTestServer(t, 4)
	admin := createTestSession(t, srv, "board-admin", "admin")
	member := createTestSession(t, srv, "board-member", "member")
	ts := httptest.NewServer(handler)
	defer ts.Close()
	actor := dialTestWS(t, ts.URL, admin)
	defer actor.CloseNow()
	peer := dialTestWS(t, ts.URL, member)
	defer peer.CloseNow()
	request := func(method, path, token string, body any, status int) []byte {
		t.Helper()
		var b bytes.Buffer
		if body != nil {
			if err := json.NewEncoder(&b).Encode(body); err != nil {
				t.Fatal(err)
			}
		}
		req, err := http.NewRequest(method, ts.URL+path, &b)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := ts.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		data, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != status {
			t.Fatalf("%s %s: got %d want %d", method, path, resp.StatusCode, status)
		}
		return data
	}
	upsert := func(id string) {
		t.Helper()
		sendWSEvent(t, actor, "wb.upsert", map[string]any{"id": id, "board_id": "fixture", "kind": "rect", "data": map[string]any{"x": 17}})
	}
	checkRows := func(want ...string) {
		t.Helper()
		rows, err := srv.store.ListWhiteboardElements("fixture")
		if err != nil || len(rows) != len(want) {
			t.Fatalf("unexpected stored element count: %d / %v", len(rows), err)
		}
		for _, id := range want {
			found := false
			for _, row := range rows {
				if row.ID == id {
					found = true
				}
			}
			if !found {
				t.Fatal("missing expected element")
			}
		}
	}
	const path = "/api/modules/" + modules.BuiltinWhiteboardID
	request(http.MethodGet, "/api/whiteboard", "", nil, http.StatusUnauthorized)
	upsert("first")
	event := readWSEvent(t, peer, "wb.upsert", 3*time.Second)
	if event["id"] != "first" || event["board_id"] != "fixture" || event["kind"] != "rect" || event["updated_by"] == "" {
		t.Fatal("wire upsert metadata changed")
	}
	checkRows("first")
	var response struct {
		Elements []store.WhiteboardElement `json:"elements"`
		Boards   []string                  `json:"boards"`
		BoardID  string                    `json:"board_id"`
	}
	if err := json.Unmarshal(request(http.MethodGet, "/api/whiteboard?board_id=fixture", member, nil, http.StatusOK), &response); err != nil {
		t.Fatal(err)
	}
	if response.BoardID != "fixture" || len(response.Elements) != 1 || response.Elements[0].ID != "first" || response.Elements[0].DataJSON != `{"x":17}` || len(response.Boards) != 2 {
		t.Fatal("HTTP board response changed")
	}
	var action struct {
		Result struct {
			Elements []store.WhiteboardElement `json:"elements"`
			BoardID  string                    `json:"board_id"`
		} `json:"result"`
	}
	if err := json.Unmarshal(request(http.MethodPost, path+"/actions/board.get", member, map[string]any{"payload": map[string]any{"board_id": "fixture"}}, http.StatusOK), &action); err != nil {
		t.Fatal(err)
	}
	if action.Result.BoardID != "fixture" || len(action.Result.Elements) != 1 || action.Result.Elements[0] != response.Elements[0] {
		t.Fatal("module action and HTTP read diverged")
	}

	// Force a real repository write failure on the synthetic fixture.
	// A subsequent successful upsert is an ordering barrier on the peer:
	// neither failed operation may publish a successful mutation event.
	if _, err := srv.store.DB.Exec("CREATE TRIGGER fixture_write_failure BEFORE DELETE ON whiteboard_elements BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END"); err != nil {
		t.Fatal(err)
	}
	sendWSEvent(t, actor, "wb.delete", map[string]any{"id": "first", "board_id": "fixture"})
	sendWSEvent(t, actor, "wb.clear", map[string]any{"board_id": "fixture"})
	upsert("barrier")
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		_, raw, err := peer.Read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var env struct {
			Type    string         `json:"t"`
			Payload map[string]any `json:"payload"`
		}
		if err := json.Unmarshal(raw, &env); err != nil {
			t.Fatal(err)
		}
		if env.Type == "wb.delete" || env.Type == "wb.clear" {
			t.Fatal("failed repository write emitted success event")
		}
		if env.Type == "wb.upsert" && env.Payload["id"] == "barrier" {
			break
		}
	}
	checkRows("first", "barrier")
	if _, err := srv.store.DB.Exec("DROP TRIGGER fixture_write_failure"); err != nil {
		t.Fatal(err)
	}
	sendWSEvent(t, actor, "wb.delete", map[string]any{"id": "first", "board_id": "fixture"})
	if e := readWSEvent(t, peer, "wb.delete", 3*time.Second); e["id"] != "first" || e["from_user_id"] != event["updated_by"] {
		t.Fatal("wire delete metadata changed")
	}
	checkRows("barrier")
	sendWSEvent(t, actor, "wb.clear", map[string]any{"board_id": "fixture"})
	if e := readWSEvent(t, peer, "wb.clear", 3*time.Second); e["board_id"] != "fixture" || e["from_user_id"] != event["updated_by"] {
		t.Fatal("wire clear metadata changed")
	}
	checkRows()
	request(http.MethodPatch, path+"/state", admin, map[string]any{"enabled": false}, http.StatusOK)
	request(http.MethodGet, "/api/whiteboard?board_id=fixture", member, nil, http.StatusServiceUnavailable)
	request(http.MethodPost, path+"/actions/board.get", member, map[string]any{"payload": map[string]any{"board_id": "fixture"}}, http.StatusServiceUnavailable)
	upsert("disabled-fixture")
	// The actor's pong follows handling of the preceding frame.
	sendWSEvent(t, actor, "ping", nil)
	readWSEvent(t, actor, "pong", 3*time.Second)
	checkRows()
	request(http.MethodPatch, path+"/state", admin, map[string]any{"enabled": true}, http.StatusOK)
	upsert("reenabled-fixture")
	if e := readWSEvent(t, peer, "wb.upsert", 3*time.Second); e["id"] != "reenabled-fixture" {
		t.Fatal("unexpected event after re-enable")
	}
	checkRows("reenabled-fixture")
}
