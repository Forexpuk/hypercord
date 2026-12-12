package mcp

import (
	"net/http"
	"strings"
	"testing"

	"hypercord/server/internal/kanban"
)

func TestMCPGranularPermissionParityFXKanbanWhiteboard(t *testing.T) {
	env := newTestEnv(t, nil)
	createUser(t, env.store, "admin-1", "alice", "admin")
	createUser(t, env.store, "member-1", "bob", "member")

	_, adminKey, err := env.srv.CreateMCPKeyForUser("admin-1", "admin-1", "adm", nil, "admin", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, bobKey, err := env.srv.CreateMCPKeyForUser("admin-1", "member-1", "bob-ops", []string{
		ScopeChatRead, ScopeChatWrite, ScopeFXTrigger,
		ScopeKanbanRead, ScopeKanbanWrite,
		ScopeWhiteboardRead, ScopeWhiteboardWrite,
	}, "", nil, 0)
	if err != nil {
		t.Fatal(err)
	}

	callTool := func(id int, key, name string, args map[string]any) (map[string]any, bool, *RPCError) {
		t.Helper()
		rec := callHTTP(t, env.srv, http.MethodPost, "/mcp", key, toolCallBody(t, id, name, args), "")
		return decodeToolResult(t, rec)
	}

	// Positive control: default member permissions allow FX, Kanban, and Whiteboard writes.
	if out, isErr, rpcErr := callTool(1, bobKey, "chat_trigger_fx", map[string]any{"channel_id": "general", "effect": "pee"}); isErr || rpcErr != nil {
		t.Fatalf("positive chat_trigger_fx failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, out)
	}
	kOut, isErr, rpcErr := callTool(2, bobKey, "kanban_create_task", map[string]any{"title": "Member Task"})
	if isErr || rpcErr != nil {
		t.Fatalf("positive kanban_create_task failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, kOut)
	}
	taskID := kOut["task"].(map[string]any)["task_id"].(string)

	if out, isErr, rpcErr := callTool(3, bobKey, "kanban_update_task", map[string]any{"task_id": taskID, "title": "Member Task 2"}); isErr || rpcErr != nil {
		t.Fatalf("positive kanban_update_task failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, out)
	}
	if out, isErr, rpcErr := callTool(4, bobKey, "kanban_move_task", map[string]any{"task_id": taskID, "column_id": "in_progress"}); isErr || rpcErr != nil {
		t.Fatalf("positive kanban_move_task failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, out)
	}
	if out, isErr, rpcErr := callTool(5, bobKey, "kanban_assign_task", map[string]any{"task_id": taskID, "assignee_id": "member-1"}); isErr || rpcErr != nil {
		t.Fatalf("positive kanban_assign_task failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, out)
	}
	if out, isErr, rpcErr := callTool(6, bobKey, "whiteboard_upsert_element", map[string]any{
		"id": "wb-el-1", "board_id": "default", "kind": "rect", "data": map[string]any{"x": 10},
	}); isErr || rpcErr != nil {
		t.Fatalf("positive whiteboard_upsert_element failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, out)
	}

	// Revoke all three granular permissions on member-1 while leaving MCP API key scopes intact.
	if _, err := env.store.UpdateUserPermissions("member-1", map[string]bool{
		"can_trigger_fx":     false,
		"can_manage_kanban":  false,
		"can_use_whiteboard": false,
	}); err != nil {
		t.Fatal(err)
	}

	deniedCases := []struct {
		name string
		args map[string]any
	}{
		{"chat_trigger_fx", map[string]any{"channel_id": "general", "effect": "pee"}},
		{"kanban_create_task", map[string]any{"title": "Blocked Task"}},
		{"kanban_update_task", map[string]any{"task_id": taskID, "title": "Blocked Rename"}},
		{"kanban_move_task", map[string]any{"task_id": taskID, "column_id": "done"}},
		{"kanban_assign_task", map[string]any{"task_id": taskID, "assignee_id": "admin-1"}},
		{"kanban_delete_task", map[string]any{"task_id": taskID}},
		{"whiteboard_upsert_element", map[string]any{"id": "wb-el-2", "board_id": "default", "kind": "rect", "data": map[string]any{"x": 20}}},
		{"whiteboard_delete_element", map[string]any{"id": "wb-el-1", "board_id": "default"}},
		{"whiteboard_clear", map[string]any{"board_id": "default"}},
	}

	for idx, tc := range deniedCases {
		t.Run("denied/"+tc.name, func(t *testing.T) {
			rec := callHTTP(t, env.srv, http.MethodPost, "/mcp", bobKey, toolCallBody(t, 100+idx, tc.name, tc.args), "")
			out, isErr, rpcErr := decodeToolResult(t, rec)
			if rpcErr == nil && !isErr {
				t.Fatalf("%s unexpectedly succeeded for member without granular permission: out=%+v body=%s", tc.name, out, rec.Body.String())
			}
			if rpcErr != nil && !strings.Contains(strings.ToLower(rpcErr.Message), "denied") {
				t.Fatalf("%s unexpected RPC error %+v", tc.name, rpcErr)
			}
		})
	}

	// Verify Kanban task and Whiteboard element were not deleted or overwritten while permission was revoked.
	res, err := env.srv.kanban.ListTasks(kanban.ListFilter{Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Tasks) != 1 || res.Tasks[0].Title != "Member Task 2" || res.Tasks[0].ColumnID != "in_progress" {
		t.Fatalf("kanban state mutated despite revoked permissions: %+v", res.Tasks)
	}
	elements, err := env.store.WhiteboardService().Elements("default")
	if err != nil {
		t.Fatal(err)
	}
	if len(elements) != 1 || elements[0].ID != "wb-el-1" {
		t.Fatalf("whiteboard state mutated despite revoked permissions: %+v", elements)
	}

	// Admin continues to succeed across FX, Kanban delete, and Whiteboard clear.
	if out, isErr, rpcErr := callTool(200, adminKey, "chat_trigger_fx", map[string]any{"channel_id": "general", "effect": "pee"}); isErr || rpcErr != nil {
		t.Fatalf("admin chat_trigger_fx failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, out)
	}
	if out, isErr, rpcErr := callTool(201, adminKey, "kanban_delete_task", map[string]any{"task_id": taskID}); isErr || rpcErr != nil {
		t.Fatalf("admin kanban_delete_task failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, out)
	}
	if out, isErr, rpcErr := callTool(202, adminKey, "whiteboard_clear", map[string]any{"board_id": "default"}); isErr || rpcErr != nil {
		t.Fatalf("admin whiteboard_clear failed: isErr=%v rpcErr=%+v out=%v", isErr, rpcErr, out)
	}
}
