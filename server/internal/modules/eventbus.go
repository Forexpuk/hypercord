package modules

import (
	"errors"
	"fmt"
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
	stored, err := snapshotEvent(ev)
	if err != nil {
		b.log.Warn("module event rejected", "err", err)
		return 0
	}
	return b.publishSnapshot(stored)
}

// publishSnapshot takes ownership of a validated, independent event snapshot.
func (b *EventBus) publishSnapshot(stored Event) int {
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
		snapshot, err := snapshotEvent(stored)
		if err != nil {
			b.log.Error("stored module event could not be copied", "err", err)
			continue
		}
		b.invokeSafe(s, snapshot)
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
	copied := out[:0]
	for _, ev := range out {
		snapshot, err := snapshotEvent(ev)
		if err != nil {
			b.log.Error("stored module event could not be copied", "err", err)
			continue
		}
		copied = append(copied, snapshot)
	}
	return copied
}

const maxEventCloneDepth = 32

// ErrInvalidEventPayload indicates data outside the supported event value contract.
var ErrInvalidEventPayload = errors.New("invalid module event payload")

func snapshotEvent(ev Event) (Event, error) {
	value, err := copyEventValue(reflect.ValueOf(ev.Payload), 0)
	if err != nil {
		return Event{}, err
	}
	ev.Payload = value.Interface().(map[string]any)
	return ev, nil
}

func isEventScalar(kind reflect.Kind) bool {
	switch kind {
	case reflect.Bool, reflect.String,
		reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
		reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uintptr,
		reflect.Float32, reflect.Float64:
		return true
	default:
		return false
	}
}

// copyEventValue preserves ordinary data types, including named scalars and
// typed nil containers. Containers are copied recursively; other object types
// are outside the event data contract. No partial copy is returned on failure.
func copyEventValue(v reflect.Value, depth int) (reflect.Value, error) {
	if isEventScalar(v.Kind()) {
		return v, nil
	}
	switch v.Kind() {
	case reflect.Interface:
		if v.IsNil() {
			return v, nil
		}
		inner, err := copyEventValue(v.Elem(), depth)
		if err != nil {
			return reflect.Value{}, err
		}
		out := reflect.New(v.Type()).Elem()
		out.Set(inner)
		return out, nil
	case reflect.Map, reflect.Slice, reflect.Array:
		if v.Kind() != reflect.Array && v.IsNil() {
			return v, nil
		}
		if depth >= maxEventCloneDepth {
			return reflect.Value{}, fmt.Errorf("%w: nesting depth exceeds supported limit", ErrInvalidEventPayload)
		}
	default:
		return reflect.Value{}, fmt.Errorf("%w: unsupported value type", ErrInvalidEventPayload)
	}

	if v.Kind() == reflect.Map {
		switch v.Type().Key().Kind() {
		case reflect.String,
			reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64,
			reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64, reflect.Uintptr:
		default:
			return reflect.Value{}, fmt.Errorf("%w: unsupported map key type", ErrInvalidEventPayload)
		}
		out := reflect.MakeMapWithSize(v.Type(), v.Len())
		iter := v.MapRange()
		for iter.Next() {
			entry, err := copyEventValue(iter.Value(), depth+1)
			if err != nil {
				return reflect.Value{}, err
			}
			out.SetMapIndex(iter.Key(), entry)
		}
		return out, nil
	}

	var out reflect.Value
	if v.Kind() == reflect.Array {
		out = reflect.New(v.Type()).Elem()
	} else {
		out = reflect.MakeSlice(v.Type(), v.Len(), v.Len())
	}
	if isEventScalar(v.Type().Elem().Kind()) {
		if v.Kind() == reflect.Array {
			out.Set(v)
		} else {
			reflect.Copy(out, v)
		}
		return out, nil
	}
	for i := 0; i < v.Len(); i++ {
		entry, err := copyEventValue(v.Index(i), depth+1)
		if err != nil {
			return reflect.Value{}, err
		}
		out.Index(i).Set(entry)
	}
	return out, nil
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
