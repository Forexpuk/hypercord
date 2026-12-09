package whiteboard

import (
	"encoding/json"
	"errors"
	"reflect"
	"testing"
)

type repository struct {
	boards    []string
	elements  []Element
	board, id string
	element   Element
	err       error
}

func (r *repository) ListWhiteboardBoards() ([]string, error) { return r.boards, r.err }
func (r *repository) ListWhiteboardElements(board string) ([]Element, error) {
	r.board = board
	return r.elements, r.err
}
func (r *repository) UpsertWhiteboardElement(el Element) error { r.element = el; return r.err }
func (r *repository) DeleteWhiteboardElement(id string) error  { r.id = id; return r.err }
func (r *repository) ClearWhiteboard(board string) error       { r.board = board; return r.err }

func TestReadContract(t *testing.T) {
	el := Element{ID: "first", BoardID: "board", Kind: "rect", DataJSON: `{"x":1}`, UpdatedBy: "actor", UpdatedAt: 12}
	r := &repository{boards: []string{"default", "board"}, elements: []Element{el}}
	s := NewService(r)
	boards, err := s.Boards()
	if err != nil || !reflect.DeepEqual(boards, r.boards) {
		t.Fatal("board list changed")
	}
	items, err := s.Elements("board")
	if err != nil || r.board != "board" || !reflect.DeepEqual(items, []Element{el}) {
		t.Fatal("element read changed")
	}
	r.err = errors.New("synthetic read failure")
	if _, err := s.Boards(); !errors.Is(err, r.err) {
		t.Fatal("board error lost")
	}
	if _, err := s.Elements("board"); !errors.Is(err, r.err) {
		t.Fatal("element error lost")
	}
}
func TestCommittedEvents(t *testing.T) {
	r := &repository{}
	s := NewService(r)
	el := Element{ID: "first", BoardID: "board", Kind: "rect", DataJSON: `{"x":1}`, UpdatedBy: "actor", UpdatedAt: 12}
	event, err := s.Upsert(el)
	want := map[string]any{"id": "first", "board_id": "board", "kind": "rect", "data": json.RawMessage(el.DataJSON), "element": json.RawMessage(el.DataJSON), "updated_by": "actor", "updated_at": int64(12)}
	if err != nil || r.element != el || !reflect.DeepEqual(event, want) {
		t.Fatal("upsert contract changed")
	}
	event, err = s.Delete("first", "board", "actor")
	if err != nil || r.id != "first" || !reflect.DeepEqual(event, map[string]any{"id": "first", "board_id": "board", "from_user_id": "actor"}) {
		t.Fatal("delete contract changed")
	}
	event, err = s.Clear("board", "actor")
	if err != nil || r.board != "board" || !reflect.DeepEqual(event, map[string]any{"board_id": "board", "from_user_id": "actor"}) {
		t.Fatal("clear contract changed")
	}
}
func TestFailedWritesProduceNoEvent(t *testing.T) {
	r := &repository{err: errors.New("synthetic write failure")}
	s := NewService(r)
	for _, run := range []func() (map[string]any, error){
		func() (map[string]any, error) { return s.Upsert(Element{ID: "first"}) },
		func() (map[string]any, error) { return s.Delete("first", "board", "actor") },
		func() (map[string]any, error) { return s.Clear("board", "actor") },
	} {
		event, err := run()
		if event != nil || !errors.Is(err, r.err) {
			t.Fatal("failed write produced an event or hid error")
		}
	}
}
