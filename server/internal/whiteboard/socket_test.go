package whiteboard

import (
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestSocketDeliveryContract(t *testing.T) {
	repo := &repository{}
	service := NewService(repo)
	ctx := SocketContext{ActorID: "fixture-actor", Now: 42, CanAccessChannel: func(id string) bool { return id == "fixture-channel" }}
	for _, tc := range []struct {
		name, raw, channel string
		sender             bool
		want               map[string]any
	}{
		{"board.draw", `{"channel_id":"fixture-channel","strokes":[],"from_user_id":"ignored"}`, "fixture-channel", false, map[string]any{"channel_id": "fixture-channel", "strokes": []any{}, "from_user_id": "fixture-actor"}},
		{"board.clear", `{"channel_id":"fixture-channel"}`, "fixture-channel", true, map[string]any{"channel_id": "fixture-channel", "from_user_id": "fixture-actor"}},
		{"wb.upsert", `{"id":"fixture","kind":"rect","data":{"n":9007199254740993},"updated_by":"ignored"}`, "", false, map[string]any{"id": "fixture", "board_id": "default", "kind": "rect", "data": json.RawMessage(`{"n":9007199254740993}`), "element": json.RawMessage(`{"n":9007199254740993}`), "updated_by": "fixture-actor", "updated_at": int64(42)}},
		{"wb.delete", `{"id":"fixture"}`, "", false, map[string]any{"id": "fixture", "board_id": "default", "from_user_id": "fixture-actor"}},
		{"wb.clear", `{}`, "", true, map[string]any{"board_id": "default", "from_user_id": "fixture-actor"}},
		{"wb.cursor", `{"x":1.5,"y":-2,"user_id":"ignored"}`, "", false, map[string]any{"board_id": "default", "user_id": "fixture-actor", "x": 1.5, "y": float64(-2)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			out, ok := HandleSocketEvent(tc.name, json.RawMessage(tc.raw), ctx, service)
			if !ok || out.ChannelID != tc.channel || out.IncludeSender != tc.sender || !reflect.DeepEqual(out.Payload, tc.want) {
				t.Fatalf("delivery changed: %#v", out)
			}
		})
	}
	if repo.element.UpdatedBy != ctx.ActorID || repo.element.UpdatedAt != 42 || repo.id != "fixture" || repo.board != "default" {
		t.Fatal("repository operations changed")
	}
	legacy := json.RawMessage(`{"board_id":"fixture-board","element":{"id":"legacy","kind":"text","text":"fixture"}}`)
	out, ok := HandleSocketEvent("wb.upsert", legacy, ctx, service)
	if !ok || out.Payload["id"] != "legacy" || repo.element.Kind != "text" || repo.element.BoardID != "fixture-board" {
		t.Fatal("legacy element envelope changed")
	}
}

func TestSocketRejectsInvalidInputsAndFailedOperations(t *testing.T) {
	repo := &repository{}
	service := NewService(repo)
	ctx := SocketContext{ActorID: "fixture-actor", CanAccessChannel: func(string) bool { return false }}
	for _, tc := range []struct{ name, raw string }{
		{"board.draw", `{"channel_id":"other"}`}, {"board.clear", `{"channel_id":"other"}`},
		{"wb.upsert", `{"id":"","kind":"rect","data":{}}`}, {"wb.upsert", `{"id":"fixture","data":{}}`},
		{"wb.delete", `{"id":""}`}, {"wb.clear", `{"board_id":3}`}, {"wb.cursor", `{"x":"bad"}`},
		{"unknown", `{}`},
	} {
		if out, ok := HandleSocketEvent(tc.name, json.RawMessage(tc.raw), ctx, service); ok || out.Payload != nil {
			t.Fatalf("invalid input accepted: %s", tc.name)
		}
	}
	for _, event := range SocketEvents() {
		for _, raw := range []string{"null", "[]", "1", "{", ""} {
			if out, ok := HandleSocketEvent(event.Name, json.RawMessage(raw), ctx, service); ok || out.Payload != nil {
				t.Fatalf("non-object accepted: %s", event.Name)
			}
		}
	}
	if repo.element.ID != "" || repo.id != "" || repo.board != "" {
		t.Fatal("invalid input wrote to repository")
	}
	repo.err = errors.New("fixture failure")
	for _, tc := range []struct{ name, raw string }{
		{"wb.upsert", `{"id":"fixture","kind":"rect","data":{}}`},
		{"wb.delete", `{"id":"fixture"}`}, {"wb.clear", `{}`},
	} {
		if out, ok := HandleSocketEvent(tc.name, json.RawMessage(tc.raw), ctx, service); ok || out.Payload != nil {
			t.Fatal("failed write produced delivery")
		}
		if out, ok := HandleSocketEvent(tc.name, json.RawMessage(tc.raw), ctx, nil); ok || out.Payload != nil {
			t.Fatal("missing port accepted")
		}
	}
}

func TestSocketSizeLimitsAndRegistration(t *testing.T) {
	repo := &repository{}
	service := NewService(repo)
	ctx := SocketContext{ActorID: "fixture"}
	for _, n := range []int{64, 65} {
		raw, _ := json.Marshal(map[string]any{"id": strings.Repeat("a", n), "kind": "rect", "data": map[string]any{}})
		if _, ok := HandleSocketEvent("wb.upsert", raw, ctx, service); ok != (n == 64) {
			t.Fatal("ID limit changed")
		}
	}
	for _, n := range []int{128 * 1024, 128*1024 + 1} {
		raw, _ := json.Marshal(map[string]any{"id": "fixture", "kind": "rect", "data": strings.Repeat("a", n-2)})
		if _, ok := HandleSocketEvent("wb.upsert", raw, ctx, service); ok != (n == 128*1024) {
			t.Fatal("data size limit changed")
		}
	}
	events := SocketEvents()
	want := []SocketEvent{{"board.draw", true, false}, {"board.clear", true, false}, {"wb.upsert", true, true}, {"wb.delete", true, true}, {"wb.clear", true, true}, {"wb.cursor", false, false}}
	if !reflect.DeepEqual(events, want) {
		t.Fatal("registration metadata changed")
	}
	events[0].Name = "changed"
	if !reflect.DeepEqual(SocketEvents(), want) {
		t.Fatal("registration metadata is mutable")
	}
}
