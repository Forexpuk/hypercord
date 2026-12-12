package mcp

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"hypercord/server/internal/store"
)

type fixtureBoardPort struct {
	calls   []string
	element store.WhiteboardElement
	err     error
}

func (p *fixtureBoardPort) Boards() ([]string, error) {
	p.calls = append(p.calls, "boards")
	return []string{"fixture"}, p.err
}
func (p *fixtureBoardPort) Elements(board string) ([]store.WhiteboardElement, error) {
	p.calls = append(p.calls, "elements:"+board)
	return []store.WhiteboardElement{p.element}, p.err
}
func (p *fixtureBoardPort) Upsert(el store.WhiteboardElement) (map[string]any, error) {
	p.calls = append(p.calls, "upsert")
	p.element = el
	return map[string]any{"id": el.ID}, p.err
}
func (p *fixtureBoardPort) Delete(id, board, actor string) (map[string]any, error) {
	p.calls = append(p.calls, "delete:"+id+":"+board+":"+actor)
	return nil, p.err
}
func (p *fixtureBoardPort) Clear(board, actor string) (map[string]any, error) {
	p.calls = append(p.calls, "clear:"+board+":"+actor)
	return nil, p.err
}

func TestWhiteboardToolHandlersUseOnlyInjectedPort(t *testing.T) {
	// No Core store or Hub in this handler-level test. Use the bootstrap actor
	// to isolate port delegation; permission checks have dedicated tests below.
	s := &Server{tools: make(map[string]ToolDef)}
	port := &fixtureBoardPort{}
	s.registerWhiteboardTools(port)
	if len(s.tools) != 5 || len(s.toolOrder) != 5 {
		t.Fatal("whiteboard registrations changed")
	}
	actor := &Actor{UserID: "fixture-actor", IsBootstrap: true}
	for _, tc := range []struct {
		name, scope string
		args        map[string]any
	}{
		{"whiteboard_list_boards", ScopeWhiteboardRead, nil},
		{"whiteboard_upsert_element", ScopeWhiteboardWrite, map[string]any{"id": "fixture-element", "board_id": "fixture", "kind": "rect", "data": map[string]any{"x": 1}}},
		{"whiteboard_get_elements", ScopeWhiteboardRead, map[string]any{"board_id": "fixture"}},
		{"whiteboard_delete_element", ScopeWhiteboardWrite, map[string]any{"id": "fixture-element", "board_id": "fixture"}},
		{"whiteboard_clear", ScopeWhiteboardWrite, map[string]any{"board_id": "fixture"}},
	} {
		tool, ok := s.tools[tc.name]
		if !ok || tool.ModuleID != "builtin.whiteboard" || tool.RequiredScope != tc.scope {
			t.Fatal("tool authorization metadata changed")
		}
		if _, err := tool.Handler(context.Background(), actor, tc.args); err != nil {
			t.Fatal(err)
		}
	}
	if !reflect.DeepEqual(port.calls, []string{"boards", "upsert", "elements:fixture", "delete:fixture-element:fixture:fixture-actor", "clear:fixture:fixture-actor"}) {
		t.Fatal("handler did not delegate to supplied port")
	}
	if port.element.UpdatedBy != actor.UserID || port.element.DataJSON != `{"x":1}` {
		t.Fatal("actor or data projection changed")
	}
	port.err = errors.New("fixture failure")
	tool := s.tools["whiteboard_clear"]
	if result, err := tool.Handler(context.Background(), actor, map[string]any{"board_id": "fixture"}); result != nil || !errors.Is(err, port.err) {
		t.Fatal("port error lost")
	}
}

func TestWhiteboardMutationsFailClosedWithoutPermissionStore(t *testing.T) {
	s := &Server{tools: make(map[string]ToolDef)}
	port := &fixtureBoardPort{}
	s.registerWhiteboardTools(port)
	actor := &Actor{UserID: "fixture-actor"}

	tool := s.tools["whiteboard_upsert_element"]
	_, err := tool.Handler(context.Background(), actor, map[string]any{
		"id": "must-not-write", "board_id": "fixture", "kind": "rect", "data": map[string]any{"x": 1},
	})
	if !errors.Is(err, errForbidden) {
		t.Fatalf("mutation without a permission store must fail closed, got %v", err)
	}
	if len(port.calls) != 0 {
		t.Fatalf("whiteboard port was called without authorization: %v", port.calls)
	}
}
