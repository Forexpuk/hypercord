package api

import (
	"strconv"
	"sync"
	"testing"
)

// Model reference lifetimes independently of the lock map. Keep references
// across arbitrary interleavings, including repeated release calls.
func FuzzUploadLockReferences(f *testing.F) {
	f.Add([]byte{0, 0, 1, 8, 0, 8, 8, 16, 1})
	f.Add([]byte{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11})
	f.Add([]byte{})
	f.Fuzz(func(t *testing.T, ops []byte) {
		if len(ops) > 256 {
			ops = ops[:256]
		}
		var server Server
		type lease struct {
			id      string
			lock    *sync.RWMutex
			release func()
			live    bool
		}
		var leases []lease
		check := func() {
			expected := map[string]int{}
			locks := map[string]*sync.RWMutex{}
			for _, l := range leases {
				if !l.live {
					continue
				}
				expected[l.id]++
				if old := locks[l.id]; old != nil && old != l.lock {
					t.Fatal("multiple live locks for one upload")
				}
				locks[l.id] = l.lock
			}
			if len(server.uploadLocks) != len(expected) {
				t.Fatalf("lock map size=%d, expected=%d", len(server.uploadLocks), len(expected))
			}
			for id, count := range expected {
				entry := server.uploadLocks[id]
				if entry == nil || entry.refs != count || &entry.mu != locks[id] {
					t.Fatalf("incorrect live reference state for %q", id)
				}
			}
		}
		for _, op := range ops {
			if op&8 == 0 || len(leases) == 0 {
				id := strconv.Itoa(int(op & 7))
				lock, release := server.acquireUploadLock(id)
				leases = append(leases, lease{id, lock, release, true})
			} else {
				l := &leases[int(op>>4)%len(leases)]
				l.release()
				l.live = false
			}
			check()
		}
		for i := range leases {
			leases[i].release()
			leases[i].live = false
			check()
		}
	})
}

// Force multiple holders of the same reference to overlap, then concurrently
// release (including duplicate calls) and confirm the map can be reclaimed.
func TestUploadLockConcurrentReferenceLifetime(t *testing.T) {
	var server Server
	const workers = 32
	for round := 0; round < 8; round++ {
		type lease struct {
			lock    *sync.RWMutex
			release func()
		}
		acquired := make(chan lease, workers)
		releaseAll := make(chan struct{})
		var wg sync.WaitGroup
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				lock, release := server.acquireUploadLock("same")
				acquired <- lease{lock, release}
				<-releaseAll
				release()
				release()
			}()
		}
		var first *sync.RWMutex
		consistent := true
		for i := 0; i < workers; i++ {
			l := <-acquired
			if first == nil {
				first = l.lock
			}
			consistent = consistent && l.lock == first
		}
		server.uploadLocksMu.Lock()
		entry := server.uploadLocks["same"]
		valid := entry != nil && entry.refs == workers && &entry.mu == first
		server.uploadLocksMu.Unlock()
		close(releaseAll)
		wg.Wait()
		if !consistent || !valid || len(server.uploadLocks) != 0 {
			t.Fatal("concurrent reference invariant failed")
		}
	}
}
