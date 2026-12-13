package modules

import (
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestEventBusConcurrentUnsubscribeBeforeAdmission(t *testing.T) {
	bus := NewEventBus(nil)
	entered := make(chan struct{})
	release := make(chan struct{})

	var releaseOnce sync.Once
	releaseFirst := func() {
		releaseOnce.Do(func() { close(release) })
	}
	defer releaseFirst()

	var enteredOnce sync.Once
	_ = bus.Subscribe("observer", "demo.*", func(Event) {
		enteredOnce.Do(func() { close(entered) })
		<-release
	})

	var secondCount int64
	secondID := bus.Subscribe("observer", "demo.*", func(Event) {
		atomic.AddInt64(&secondCount, 1)
	})

	result := make(chan int, 1)
	go func() {
		result <- bus.Publish(Event{Topic: "demo.ping"})
	}()

	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for first handler to enter")
	}

	unsubscribed := make(chan struct{})
	go func() {
		bus.Unsubscribe(secondID)
		close(unsubscribed)
	}()

	select {
	case <-unsubscribed:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Unsubscribe to return")
	}

	releaseFirst()

	select {
	case got := <-result:
		if got != 1 {
			t.Fatalf("Publish delivered to %d handlers, want 1", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Publish to return")
	}

	if got := atomic.LoadInt64(&secondCount); got != 0 {
		t.Fatalf("second handler invoked %d times, want 0", got)
	}
}

func TestEventBusConcurrentUnsubscribeActiveCallback(t *testing.T) {
	bus := NewEventBus(nil)
	entered := make(chan struct{})
	release := make(chan struct{})
	released := false
	releaseCallback := func() {
		if !released {
			close(release)
			released = true
		}
	}
	defer releaseCallback()

	deliveryCount := 0
	id := bus.Subscribe("observer", "demo.*", func(Event) {
		deliveryCount++
		if deliveryCount == 1 {
			close(entered)
		}
		<-release
	})

	publishResult := make(chan int, 1)
	go func() {
		publishResult <- bus.Publish(Event{Topic: "demo.ping"})
	}()

	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("callback did not enter within timeout")
	}

	unsubscribeResult := make(chan struct{}, 1)
	go func() {
		bus.Unsubscribe(id)
		unsubscribeResult <- struct{}{}
	}()

	select {
	case <-unsubscribeResult:
	case <-time.After(5 * time.Second):
		t.Fatal("Unsubscribe did not return while callback was active")
	}

	releaseCallback()

	var published int
	select {
	case published = <-publishResult:
	case <-time.After(5 * time.Second):
		t.Fatal("Publish did not return after releasing callback")
	}

	if published != 1 {
		t.Fatalf("first Publish = %d, want 1", published)
	}
	if deliveryCount != 1 {
		t.Fatalf("delivery count after first Publish = %d, want 1", deliveryCount)
	}

	if got := bus.Publish(Event{Topic: "demo.ping"}); got != 0 {
		t.Fatalf("second Publish = %d, want 0", got)
	}
	if deliveryCount != 1 {
		t.Fatalf("delivery count after second Publish = %d, want 1", deliveryCount)
	}
}
