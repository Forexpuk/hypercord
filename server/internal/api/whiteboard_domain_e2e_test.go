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

	"hypercord/server/internal/mcp"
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
	// A non-object frame must not represent a board mutation.
	sendWSEvent(t, actor, "wb.clear", json.RawMessage("null"))
	sendWSEvent(t, actor, "ping", nil)
	readWSEvent(t, actor, "pong", 3*time.Second)
	checkRows("first")
	// Clear includes the sender, so a subsequent valid event must be
	// the next board event seen by the peer.
	upsert("object-control")
	ctxObject, cancelObject := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancelObject()
	for {
		_, raw, err := peer.Read(ctxObject)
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
		if env.Type == "wb.clear" {
			t.Fatal("non-object frame produced clear event")
		}
		if env.Type == "wb.upsert" && env.Payload["id"] == "object-control" {
			break
		}
	}
	sendWSEvent(t, actor, "wb.delete", map[string]any{"id": "object-control", "board_id": "fixture"})
	readWSEvent(t, peer, "wb.delete", 3*time.Second)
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

func TestWhiteboardMCPHTTPWebSocketParity(t *testing.T) {
	srv, handler := newTestServer(t, 4)
	admin := createTestSession(t, srv, "board-mcp-admin", "admin")
	member := createTestSession(t, srv, "board-mcp-member", "member")
	au, err := srv.store.GetUserByUsername("board-mcp-admin")
	if err != nil {
		t.Fatal(err)
	}
	mu, err := srv.store.GetUserByUsername("board-mcp-member")
	if err != nil {
		t.Fatal(err)
	}
	_, writeKey, err := srv.mcp.CreateMCPKeyForUser(au.UserID, mu.UserID, "write-fixture", []string{mcp.ScopeWhiteboardRead, mcp.ScopeWhiteboardWrite}, "", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, readKey, err := srv.mcp.CreateMCPKeyForUser(au.UserID, mu.UserID, "read-fixture", []string{mcp.ScopeWhiteboardRead}, "", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(handler)
	defer ts.Close()
	peer := dialTestWS(t, ts.URL, admin)
	defer peer.CloseNow()
	invoke := func(key, tool string, args map[string]any, wantSuccess bool) map[string]any {
		t.Helper()
		raw, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": tool, "arguments": args}})
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, ts.URL+"/mcp", bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("Content-Type", "application/json")
		resp, err := ts.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var rpc struct {
			Error  json.RawMessage `json:"error"`
			Result struct {
				IsError bool `json:"isError"`
				Content []struct {
					Text string `json:"text"`
				} `json:"content"`
			} `json:"result"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&rpc); err != nil {
			t.Fatal(err)
		}
		success := resp.StatusCode == http.StatusOK && len(rpc.Error) == 0 && !rpc.Result.IsError && len(rpc.Result.Content) > 0
		if success != wantSuccess {
			t.Fatalf("unexpected result for %s (status %d)", tool, resp.StatusCode)
		}
		if !success {
			return nil
		}
		var result map[string]any
		if err := json.Unmarshal([]byte(rpc.Result.Content[0].Text), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	fixture := func(id string) map[string]any {
		return map[string]any{"id": id, "board_id": "mcp-fixture", "kind": "rect", "data": map[string]any{"x": 17}}
	}
	invoke(readKey, "whiteboard_upsert_element", fixture("denied"), false)
	result := invoke(writeKey, "whiteboard_upsert_element", fixture("first"), true)
	e := readWSEvent(t, peer, "wb.upsert", 3*time.Second)
	if e["id"] != "first" || e["updated_by"] != mu.UserID || e["board_id"] != "mcp-fixture" {
		t.Fatal("MCP event changed")
	}
	items := invoke(readKey, "whiteboard_get_elements", map[string]any{"board_id": "mcp-fixture"}, true)["elements"].([]any)
	if len(items) != 1 {
		t.Fatal("unexpected element count")
	}
	// The tool response, HTTP read and persisted row represent the same record.
	encoded, err := json.Marshal(result["element"])
	if err != nil {
		t.Fatal(err)
	}
	var el store.WhiteboardElement
	if err := json.Unmarshal(encoded, &el); err != nil {
		t.Fatal(err)
	}
	rows, err := srv.store.ListWhiteboardElements("mcp-fixture")
	if err != nil || len(rows) != 1 || rows[0] != el {
		t.Fatal("MCP persisted row mismatch")
	}
	req, err := http.NewRequest(http.MethodGet, ts.URL+"/api/whiteboard?board_id=mcp-fixture", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+member)
	resp, err := ts.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var httpBoard struct {
		Elements []store.WhiteboardElement `json:"elements"`
	}
	err = json.NewDecoder(resp.Body).Decode(&httpBoard)
	resp.Body.Close()
	if err != nil || resp.StatusCode != http.StatusOK || len(httpBoard.Elements) != 1 || httpBoard.Elements[0] != el {
		t.Fatal("HTTP and MCP diverged")
	}
	boards := invoke(readKey, "whiteboard_list_boards", nil, true)["boards"].([]any)
	if len(boards) != 2 || boards[0] != "default" || boards[1] != "mcp-fixture" {
		t.Fatal("board list changed")
	}
	// Forced storage rejection must leave the row and no success event.
	if _, err := srv.store.DB.Exec("CREATE TRIGGER fixture_mcp_delete_failure BEFORE DELETE ON whiteboard_elements BEGIN SELECT RAISE(ABORT, 'fixture write failure'); END"); err != nil {
		t.Fatal(err)
	}
	invoke(writeKey, "whiteboard_delete_element", map[string]any{"id": "first", "board_id": "mcp-fixture"}, false)
	invoke(writeKey, "whiteboard_clear", map[string]any{"board_id": "mcp-fixture"}, false)
	invoke(writeKey, "whiteboard_upsert_element", fixture("barrier"), true)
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
			t.Fatal("rejected MCP operation emitted event")
		}
		if env.Type == "wb.upsert" && env.Payload["id"] == "barrier" {
			break
		}
	}
	if _, err := srv.store.DB.Exec("DROP TRIGGER fixture_mcp_delete_failure"); err != nil {
		t.Fatal(err)
	}
	invoke(writeKey, "whiteboard_delete_element", map[string]any{"id": "first", "board_id": "mcp-fixture"}, true)
	if e := readWSEvent(t, peer, "wb.delete", 3*time.Second); e["id"] != "first" || e["from_user_id"] != mu.UserID {
		t.Fatal("MCP delete event changed")
	}
	invoke(writeKey, "whiteboard_clear", map[string]any{"board_id": "mcp-fixture"}, true)
	if e := readWSEvent(t, peer, "wb.clear", 3*time.Second); e["board_id"] != "mcp-fixture" || e["from_user_id"] != mu.UserID {
		t.Fatal("MCP clear event changed")
	}
	if rows, err := srv.store.ListWhiteboardElements("mcp-fixture"); err != nil || len(rows) != 0 {
		t.Fatal("MCP clear not persisted")
	}
	if rr := doJSON(t, handler, http.MethodPatch, "/api/modules/"+modules.BuiltinWhiteboardID+"/state", admin, map[string]any{"enabled": false}); rr.Code != http.StatusOK {
		t.Fatal("disable failed")
	}
	invoke(writeKey, "whiteboard_upsert_element", fixture("disabled"), false)
	if rows, err := srv.store.ListWhiteboardElements("mcp-fixture"); err != nil || len(rows) != 0 {
		t.Fatal("disabled mutation persisted")
	}
	if rr := doJSON(t, handler, http.MethodPatch, "/api/modules/"+modules.BuiltinWhiteboardID+"/state", admin, map[string]any{"enabled": true}); rr.Code != http.StatusOK {
		t.Fatal("enable failed")
	}
	invoke(writeKey, "whiteboard_upsert_element", fixture("reenabled"), true)
	if e := readWSEvent(t, peer, "wb.upsert", 3*time.Second); e["id"] != "reenabled" {
		t.Fatal("MCP reenable failed")
	}
}
