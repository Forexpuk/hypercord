package whiteboard

import (
	"bytes"
	"encoding/json"
	"math"
)

// Socket operations are trusted, in-process host adapters. They do not
// authorize a session, register routes or send frames.
type SocketOperations interface {
	Upsert(Element) (map[string]any, error)
	Delete(string, string, string) (map[string]any, error)
	Clear(string, string) (map[string]any, error)
}

type SocketEvent struct {
	Name               string
	RequiresPermission bool
	Persistent         bool
}

// SocketEvents returns a fresh list; package input cannot register a route.
func SocketEvents() []SocketEvent {
	return []SocketEvent{
		{"board.draw", true, false}, {"board.clear", true, false},
		{"wb.upsert", true, true}, {"wb.delete", true, true}, {"wb.clear", true, true},
		{"wb.cursor", false, false},
	}
}

// SocketContext contains host-derived values only. CanAccessChannel is a
// per-dispatch callback, not a retained capability.
type SocketContext struct {
	ActorID          string
	Now              int64
	CanAccessChannel func(string) bool
}

type SocketDelivery struct {
	ChannelID     string // empty only for the existing global wb.* events
	Payload       map[string]any
	IncludeSender bool
}

// HandleSocketEvent decodes a known event and returns its delivery
// projection. The host checks session, permission and module state before
// calling this method, and retains authority over the actual audience.
func HandleSocketEvent(name string, payload json.RawMessage, ctx SocketContext, ops SocketOperations) (SocketDelivery, bool) {
	var none SocketDelivery
	// A JSON null or non-object cannot describe a valid event.
	raw := bytes.TrimSpace(payload)
	if len(raw) == 0 || raw[0] != '{' || ctx.ActorID == "" {
		return none, false
	}
	switch name {
	case "board.draw", "board.clear":
		var p map[string]any
		if err := json.Unmarshal(raw, &p); err != nil || p == nil {
			return none, false
		}
		channelID, _ := p["channel_id"].(string)
		if channelID == "" || ctx.CanAccessChannel == nil || !ctx.CanAccessChannel(channelID) {
			return none, false
		}
		p["from_user_id"] = ctx.ActorID
		return SocketDelivery{ChannelID: channelID, Payload: p, IncludeSender: name == "board.clear"}, true
	case "wb.upsert":
		if ops == nil {
			return none, false
		}
		var p struct {
			ID       string          `json:"id"`
			BoardID  string          `json:"board_id"`
			Kind     string          `json:"kind"`
			DataJSON json.RawMessage `json:"data"`
			Element  json.RawMessage `json:"element"`
		}
		if err := json.Unmarshal(raw, &p); err != nil {
			return none, false
		}
		if len(p.DataJSON) == 0 && len(p.Element) > 0 {
			p.DataJSON = p.Element
			var inner struct {
				ID   string `json:"id"`
				Kind string `json:"kind"`
			}
			_ = json.Unmarshal(p.Element, &inner)
			if p.ID == "" {
				p.ID = inner.ID
			}
			if p.Kind == "" {
				p.Kind = inner.Kind
			}
		}
		if p.BoardID == "" {
			p.BoardID = "default"
		}
		if len(p.BoardID) > 64 || !validElementID(p.ID) || p.Kind == "" || len(p.DataJSON) == 0 || len(p.DataJSON) > 128*1024 {
			return none, false
		}
		event, err := ops.Upsert(Element{ID: p.ID, BoardID: p.BoardID, Kind: p.Kind, DataJSON: string(p.DataJSON), UpdatedBy: ctx.ActorID, UpdatedAt: ctx.Now})
		if err != nil {
			return none, false
		}
		return SocketDelivery{Payload: event}, true
	case "wb.delete":
		if ops == nil {
			return none, false
		}
		var p struct {
			ID      string `json:"id"`
			BoardID string `json:"board_id"`
		}
		if err := json.Unmarshal(raw, &p); err != nil || !validElementID(p.ID) {
			return none, false
		}
		if p.BoardID == "" {
			p.BoardID = "default"
		}
		event, err := ops.Delete(p.ID, p.BoardID, ctx.ActorID)
		if err != nil {
			return none, false
		}
		return SocketDelivery{Payload: event}, true
	case "wb.clear":
		if ops == nil {
			return none, false
		}
		var p struct {
			BoardID string `json:"board_id"`
		}
		if err := json.Unmarshal(raw, &p); err != nil {
			return none, false
		}
		if p.BoardID == "" {
			p.BoardID = "default"
		}
		event, err := ops.Clear(p.BoardID, ctx.ActorID)
		if err != nil {
			return none, false
		}
		return SocketDelivery{Payload: event, IncludeSender: true}, true
	case "wb.cursor":
		var p struct {
			BoardID string  `json:"board_id"`
			X       float64 `json:"x"`
			Y       float64 `json:"y"`
		}
		if err := json.Unmarshal(raw, &p); err != nil || math.IsNaN(p.X) || math.IsNaN(p.Y) {
			return none, false
		}
		if p.BoardID == "" {
			p.BoardID = "default"
		}
		return SocketDelivery{Payload: map[string]any{"board_id": p.BoardID, "user_id": ctx.ActorID, "x": p.X, "y": p.Y}}, true
	}
	return none, false
}

func validElementID(value string) bool {
	if len(value) == 0 || len(value) > 64 {
		return false
	}
	for _, r := range value {
		if !((r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_') {
			return false
		}
	}
	return true
}
