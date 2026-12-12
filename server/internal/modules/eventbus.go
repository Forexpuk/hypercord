package modules

import (
	"log/slog"
	"reflect"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Event is a typed envelope exchanged across Core and Modules via the centralized EventBus.
type Event struct {
	EventID      string         `json:"event_id,omitempty"`
	Topic        string         `json:"topic"`
	SourceModule string         `json:"source_module"` // "core" or module_id
	ActorUserID  string         `json:"actor_user_id,omitempty"`
	ChannelID    string         `json:"channel_id,omitempty"`
	Audience     string         `json:"audience,omitempty"`
	Timestamp    int64          `json:"timestamp"`
	Payload      map[string]any `json:"payload,omitempty"`
}

// EventHandler processes a subscribed Event. Panics are caught so a single module never destabilizes Core.
type EventHandler func(Event)

type subscription struct {
	id       uint64
	moduleID string
	pattern  string
	handler  EventHandler
}

// EventBus coordinates decoupled Core->Module and Module<->Module event delivery.
type EventBus struct {
	mu      sync.RWMutex
	nextID  uint64
	subs    []subscription
	history []Event
	maxHist int
	log     *slog.Logger
}

func NewEventBus(log *slog.Logger) *EventBus {
	if log == nil {
		log = slog.Default()
	}
	return &EventBus{
		maxHist: 128,
		log:     log,
	}
}

func (b *EventBus) Subscribe(moduleID, pattern string, handler EventHandler) uint64 {
	if handler == nil || pattern == "" {
		return 0
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	b.nextID++
	id := b.nextID
	b.subs = append(b.subs, subscription{
		id:       id,
		moduleID: moduleID,
		pattern:  pattern,
		handler:  handler,
	})
	return id
}

func (b *EventBus) Unsubscribe(subID uint64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for i := range b.subs {
		if b.subs[i].id == subID {
			b.subs = append(b.subs[:i], b.subs[i+1:]...)
			return
		}
	}
}

func (b *EventBus) UnsubscribeModule(moduleID string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := b.subs[:0]
	for _, s := range b.subs {
		if s.moduleID != moduleID {
			out = append(out, s)
		}
	}
	b.subs = out
}

func (b *EventBus) Publish(ev Event) int {
	if ev.Topic == "" {
		return 0
	}
	if strings.TrimSpace(ev.EventID) == "" {
		ev.EventID = uuid.NewString()
	}
	if ev.Timestamp == 0 {
		ev.Timestamp = time.Now().Unix()
	}
	stored := cloneEvent(ev)
	b.mu.Lock()
	b.history = append(b.history, stored)
	if len(b.history) > b.maxHist {
		b.history = b.history[len(b.history)-b.maxHist:]
	}
	matched := make([]subscription, 0, len(b.subs))
	for _, s := range b.subs {
		if matchTopic(s.pattern, stored.Topic) {
			matched = append(matched, s)
		}
	}
	b.mu.Unlock()

	delivered := 0
	for _, s := range matched {
		if !b.isSubscribed(s.id) {
			continue
		}
		b.invokeSafe(s, cloneEvent(stored))
		delivered++
	}
	return delivered
}

func (b *EventBus) isSubscribed(subID uint64) bool {
	b.mu.RLock()
	defer b.mu.RUnlock()
	for _, s := range b.subs {
		if s.id == subID {
			return true
		}
	}
	return false
}

func (b *EventBus) Recent(limit int) []Event {
	b.mu.RLock()
	if limit <= 0 || limit > len(b.history) {
		limit = len(b.history)
	}
	out := make([]Event, limit)
	src := b.history[len(b.history)-limit:]
	for i := range src {
		out[i] = src[i]
	}
	b.mu.RUnlock()
	for i := range out {
		out[i] = cloneEvent(out[i])
	}
	return out
}

const maxEventCloneDepth = 32

func cloneEvent(ev Event) Event {
	ev.Payload = clonePayload(ev.Payload, 0)
	return ev
}

func clonePayload(src map[string]any, depth int) map[string]any {
	if src == nil {
		return nil
	}
	out := make(map[string]any, len(src))
	if depth >= maxEventCloneDepth {
		for k, v := range src {
			out[k] = v
		}
		return out
	}
	for k, v := range src {
		out[k] = cloneValue(v, depth+1)
	}
	return out
}

func cloneValue(v any, depth int) any {
	if v == nil || depth >= maxEventCloneDepth {
		return v
	}
	switch x := v.(type) {
	case map[string]any:
		return clonePayload(x, depth)
	case []any:
		if x == nil {
			return x
		}
		out := make([]any, len(x))
		for i := range x {
			out[i] = cloneValue(x[i], depth+1)
		}
		return out
	case []string:
		if x == nil {
			return x
		}
		out := make([]string, len(x))
		copy(out, x)
		return out
	case []byte:
		if x == nil {
			return x
		}
		out := make([]byte, len(x))
		copy(out, x)
		return out
	}

	rv := reflect.ValueOf(v)
	switch rv.Kind() {
	case reflect.Map:
		if rv.IsNil() {
			return v
		}
		out := reflect.MakeMapWithSize(rv.Type(), rv.Len())
		iter := rv.MapRange()
		for iter.Next() {
			clonedVal := cloneValue(iter.Value().Interface(), depth+1)
			if clonedVal == nil {
				out.SetMapIndex(iter.Key(), reflect.Zero(rv.Type().Elem()))
			} else {
				out.SetMapIndex(iter.Key(), reflect.ValueOf(clonedVal))
			}
		}
		return out.Interface()
	case reflect.Slice:
		if rv.IsNil() {
			return v
		}
		out := reflect.MakeSlice(rv.Type(), rv.Len(), rv.Len())
		for i := 0; i < rv.Len(); i++ {
			clonedElem := cloneValue(rv.Index(i).Interface(), depth+1)
			if clonedElem == nil {
				out.Index(i).Set(reflect.Zero(rv.Type().Elem()))
			} else {
				out.Index(i).Set(reflect.ValueOf(clonedElem))
			}
		}
		return out.Interface()
	default:
		return v
	}
}

func (b *EventBus) invokeSafe(s subscription, ev Event) {
	defer func() {
		if r := recover(); r != nil {
			b.log.Error("module event handler panicked", "module_id", s.moduleID, "topic", ev.Topic, "panic", r)
		}
	}()
	s.handler(ev)
}

func matchTopic(pattern, topic string) bool {
	if pattern == "*" || pattern == topic {
		return true
	}
	if strings.HasSuffix(pattern, ".*") {
		prefix := strings.TrimSuffix(pattern, "*")
		return strings.HasPrefix(topic, prefix)
	}
	return false
}
