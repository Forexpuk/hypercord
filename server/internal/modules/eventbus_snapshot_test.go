package modules

import (
	"context"
	"errors"
	"reflect"
	"testing"
)

func TestEventBusSnapshotOrdinaryTypedData(t *testing.T) {
	type label string
	type notes map[string][]label
	input := map[string]any{"sections": [2]notes{{"a": {"first", "second"}}, {"b": {"third"}}}, "nil": []label(nil)}
	bus := NewEventBus(nil)
	var deliveries []Event
	bus.Subscribe("one", "demo.*", func(ev Event) { deliveries = append(deliveries, ev) })
	bus.Subscribe("two", "demo.*", func(ev Event) { deliveries = append(deliveries, ev) })
	if n := bus.Publish(Event{Topic: "demo.notes", Payload: input}); n != 2 {
		t.Fatalf("deliveries: %d", n)
	}
	history := bus.Recent(1)
	if len(deliveries) != 2 || len(history) != 1 {
		t.Fatal("missing snapshots")
	}
	for _, ev := range append(deliveries, history...) {
		if !reflect.DeepEqual(ev.Payload, input) {
			t.Fatalf("typed payload changed: %#v", ev.Payload)
		}
	}
	// Each subscriber owns its copy; editing it leaves other snapshots intact.
	first := deliveries[0].Payload["sections"].([2]notes)
	first[0]["a"][0] = "edited"
	want := label("first")
	if input["sections"].([2]notes)[0]["a"][0] != want || deliveries[1].Payload["sections"].([2]notes)[0]["a"][0] != want || bus.Recent(1)[0].Payload["sections"].([2]notes)[0]["a"][0] != want {
		t.Fatal("copies are not independent")
	}
}

func TestEventBusSnapshotDataContract(t *testing.T) {
	nested := func(levels int) map[string]any {
		value := map[string]any{"title": "Notes"}
		for i := 1; i < levels; i++ {
			value = map[string]any{"section": value}
		}
		return value
	}
	accepted := nested(maxEventCloneDepth)
	ev, err := snapshotEvent(Event{Topic: "demo.notes", Payload: accepted})
	if err != nil || !reflect.DeepEqual(ev.Payload, accepted) {
		t.Fatalf("supported data rejected: %v", err)
	}
	if _, err := snapshotEvent(Event{Topic: "demo.notes", Payload: nested(maxEventCloneDepth + 1)}); !errors.Is(err, ErrInvalidEventPayload) {
		t.Fatalf("expected data contract error, got %v", err)
	}
	type draft struct{ Title string }
	bus := NewEventBus(nil)
	if n := bus.Publish(Event{Topic: "demo.notes", Payload: map[string]any{"draft": draft{"Notes"}}}); n != 0 || len(bus.Recent(1)) != 0 {
		t.Fatal("unsupported application object accepted")
	}
}

func TestRegistryEventSnapshotDataContract(t *testing.T) {
	reg := NewRegistry(newMemStore(), nil)
	ctx := context.Background()
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	actor := Actor{UserID: "test-owner", Role: "admin"}
	m := Manifest{ID: "community.notes", Name: "Notes", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Permissions: []Permission{PermEventsEmit}, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	if _, err := reg.Install(ctx, m, actor); err != nil {
		t.Fatal(err)
	}
	topic := "mod.community.notes.changed"
	var seen []Event
	var delivered []map[string]any
	reg.Bus().Subscribe("observer", topic, func(ev Event) { seen = append(seen, ev) })
	reg.SetEventDeliverer(func(_ EventAudience, _ string, _ string, payload map[string]any) {
		delivered = append(delivered, payload)
	})
	before := len(reg.Bus().Recent(0))
	type draft struct{ Title string }
	if _, err := reg.EmitModuleEventWithOptions(m.ID, topic, map[string]any{"draft": draft{"Notes"}}, EventAudience{Scope: "self"}, "notes-invalid", actor); !errors.Is(err, ErrInvalidEventPayload) {
		t.Fatalf("unexpected result: %v", err)
	}
	if len(seen) != 0 || len(delivered) != 0 || len(reg.Bus().Recent(0)) != before {
		t.Fatal("invalid data was published")
	}
	payload := map[string]any{"draft": map[string]any{"title": "Notes"}}
	ack, err := reg.EmitModuleEventWithOptions(m.ID, topic, payload, EventAudience{Scope: "self"}, "notes-1", actor)
	if err != nil || ack.EventID != "notes-1" || len(seen) != 1 || len(delivered) != 1 {
		t.Fatalf("ordinary event not delivered: %v", err)
	}
	if !reflect.DeepEqual(ack.Payload, payload) || !reflect.DeepEqual(seen[0].Payload, payload) || !reflect.DeepEqual(delivered[0]["payload"], payload) {
		t.Fatal("ordinary event data changed")
	}
	payload["draft"].(map[string]any)["title"] = "Edited"
	if ack.Payload["draft"].(map[string]any)["title"] != "Notes" || delivered[0]["payload"].(map[string]any)["draft"].(map[string]any)["title"] != "Notes" {
		t.Fatal("ack or transport snapshot depends on original data")
	}
}
