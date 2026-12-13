package modules

import (
	"sync"
	"testing"
)

func TestEventBusRecentConcurrentSnapshot(t *testing.T) {
	bus := NewEventBus(nil)
	idx := func(e Event) int {
		m := e.Payload
		v, ok := m["index"].(int)
		if !ok {
			t.Fatalf("bad index %T", m["index"])
		}
		return v
	}
	check := func(evs []Event, wantLen int) []int {
		if evs == nil {
			t.Fatal("nil snapshot")
		}
		if wantLen >= 0 && len(evs) != wantLen {
			t.Fatalf("len=%d want %d", len(evs), wantLen)
		}
		ids := make([]int, len(evs))
		for i, e := range evs {
			ids[i] = idx(e)
			if i > 0 {
				if d := ids[i] - ids[i-1]; d != 1 {
					t.Fatalf("non-consecutive indices %v", ids)
				}
			}
		}
		return ids
	}

	var wg sync.WaitGroup
	wg.Add(1)
	defer wg.Wait()
	go func() {
		defer wg.Done()
		for i := 0; i < 256; i++ {
			bus.Publish(Event{Topic: "demo.updated", Payload: map[string]any{"index": i}})
		}
	}()
	for i := 0; i < 256; i++ {
		evs := bus.Recent(8)
		if len(evs) > 8 {
			t.Fatalf("snapshot len=%d > 8", len(evs))
		}
		check(evs, -1)
	}
	wg.Wait()

	if ids := check(bus.Recent(8), 8); ids[0] != 248 || ids[7] != 255 {
		t.Fatalf("latest 8 = %v, want 248..255", ids)
	}
	for _, limit := range []int{0, -1, 10000} {
		if ids := check(bus.Recent(limit), 128); ids[0] != 128 || ids[127] != 255 {
			t.Fatalf("Recent(%d) = %v, want 128..255", limit, ids)
		}
	}
	if got := NewEventBus(nil).Recent(8); got == nil || len(got) != 0 {
		t.Fatalf("empty bus Recent(8) = %v, want non-nil empty", got)
	}
}
