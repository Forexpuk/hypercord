package modules

import (
	"bytes"
	"testing"
)

func TestEventBusIsolatesPayloadsAcrossSubscribersAndHistory(t *testing.T) {
	bus := NewEventBus(nil)

	origPayload := map[string]any{
		"title": "initial",
		"nested": map[string]any{
			"count": 1,
			"tags":  []string{"alpha", "beta"},
		},
		"items": []any{
			map[string]any{"name": "item-1"},
		},
		"raw": []byte{1, 2, 3},
	}

	var secondSeen Event
	calledSecond := false

	bus.Subscribe("mod-mutator", "demo.*", func(ev Event) {
		ev.Payload["title"] = "tampered"
		ev.Payload["injected"] = true
		nested := ev.Payload["nested"].(map[string]any)
		nested["count"] = 999
		nested["tags"].([]string)[0] = "poisoned"
		items := ev.Payload["items"].([]any)
		items[0].(map[string]any)["name"] = "corrupted"
		ev.Payload["raw"].([]byte)[0] = 255
	})

	bus.Subscribe("mod-observer", "demo.*", func(ev Event) {
		calledSecond = true
		secondSeen = ev
	})

	delivered := bus.Publish(Event{
		Topic:        "demo.updated",
		SourceModule: "core",
		Payload:      origPayload,
	})
	if delivered != 2 {
		t.Fatalf("expected 2 deliveries, got %d", delivered)
	}
	if !calledSecond {
		t.Fatal("expected second subscriber to be invoked")
	}

	assertUnmutated := func(label string, payload map[string]any) {
		t.Helper()
		if payload["title"] != "initial" {
			t.Fatalf("%s: title = %v, want initial", label, payload["title"])
		}
		if _, exists := payload["injected"]; exists {
			t.Fatalf("%s: unexpected injected key leaked", label)
		}
		nested := payload["nested"].(map[string]any)
		if nested["count"] != 1 {
			t.Fatalf("%s: nested.count = %v, want 1", label, nested["count"])
		}
		tags := nested["tags"].([]string)
		if len(tags) != 2 || tags[0] != "alpha" || tags[1] != "beta" {
			t.Fatalf("%s: nested.tags = %v, want [alpha beta]", label, tags)
		}
		items := payload["items"].([]any)
		if items[0].(map[string]any)["name"] != "item-1" {
			t.Fatalf("%s: items[0].name = %v, want item-1", label, items[0].(map[string]any)["name"])
		}
		if !bytes.Equal(payload["raw"].([]byte), []byte{1, 2, 3}) {
			t.Fatalf("%s: raw = %v, want [1 2 3]", label, payload["raw"])
		}
	}

	assertUnmutated("publisher original", origPayload)
	assertUnmutated("second subscriber", secondSeen.Payload)

	recent1 := bus.Recent(10)
	if len(recent1) != 1 {
		t.Fatalf("expected 1 recent event, got %d", len(recent1))
	}
	assertUnmutated("recent history #1", recent1[0].Payload)

	// Mutating the Recent() snapshot must not affect stored bus history.
	recent1[0].Payload["title"] = "mutated-from-recent"
	recent1[0].Payload["nested"].(map[string]any)["count"] = 777

	recent2 := bus.Recent(10)
	assertUnmutated("recent history #2", recent2[0].Payload)
}

func TestEventBusHonorsUnsubscribeDuringPublish(t *testing.T) {
	t.Run("Unsubscribe by subscription ID skips remaining delivery", func(t *testing.T) {
		bus := NewEventBus(nil)
		var subBID uint64
		subBCalled := false

		bus.Subscribe("mod-a", "demo.*", func(ev Event) {
			bus.Unsubscribe(subBID)
		})
		subBID = bus.Subscribe("mod-b", "demo.*", func(ev Event) {
			subBCalled = true
		})

		delivered := bus.Publish(Event{
			Topic:        "demo.ping",
			SourceModule: "core",
		})
		if subBCalled {
			t.Fatal("expected unsubscribed mod-b handler not to be invoked")
		}
		if delivered != 1 {
			t.Fatalf("expected delivered=1, got %d", delivered)
		}
	})

	t.Run("UnsubscribeModule skips remaining delivery", func(t *testing.T) {
		bus := NewEventBus(nil)
		subBCalled := false

		bus.Subscribe("mod-a", "demo.*", func(ev Event) {
			bus.UnsubscribeModule("mod-b")
		})
		bus.Subscribe("mod-b", "demo.*", func(ev Event) {
			subBCalled = true
		})

		delivered := bus.Publish(Event{
			Topic:        "demo.ping",
			SourceModule: "core",
		})
		if subBCalled {
			t.Fatal("expected UnsubscribeModule(mod-b) handler not to be invoked")
		}
		if delivered != 1 {
			t.Fatalf("expected delivered=1, got %d", delivered)
		}
	})
}

func TestEventBusPanicDoesNotCorruptNextSubscriberClone(t *testing.T) {
	bus := NewEventBus(nil)
	var secondSeen Event

	bus.Subscribe("mod-panics", "demo.*", func(ev Event) {
		ev.Payload["secret"] = "poison"
		panic("boom")
	})
	bus.Subscribe("mod-healthy", "demo.*", func(ev Event) {
		secondSeen = ev
	})

	delivered := bus.Publish(Event{
		Topic:        "demo.alert",
		SourceModule: "core",
		Payload:      map[string]any{"secret": "clean"},
	})
	if delivered != 2 {
		t.Fatalf("expected delivered=2, got %d", delivered)
	}
	if secondSeen.Payload["secret"] != "clean" {
		t.Fatalf("expected unmutated clone for second subscriber, got %v", secondSeen.Payload["secret"])
	}
}
