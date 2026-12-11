package modules

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
)

type fencingTestHandler struct {
	onEnable  func(ctx context.Context, settings map[string]any) error
	onDisable func(ctx context.Context) error
	onAction  func(ctx context.Context, action string, payload map[string]any, actor Actor) (map[string]any, error)
}

func (h *fencingTestHandler) OnEnable(ctx context.Context, settings map[string]any) error {
	if h.onEnable != nil {
		return h.onEnable(ctx, settings)
	}
	return nil
}

func (h *fencingTestHandler) OnDisable(ctx context.Context) error {
	if h.onDisable != nil {
		return h.onDisable(ctx)
	}
	return nil
}

func (h *fencingTestHandler) HandleAction(ctx context.Context, action string, payload map[string]any, actor Actor) (map[string]any, error) {
	if h.onAction != nil {
		return h.onAction(ctx, action, payload, actor)
	}
	return map[string]any{"ok": true}, nil
}

func TestSetEnabledDisableHookFailureDoesNotResurrectAuthority(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	ms := newMemStore()
	reg := NewRegistry(ms, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	mod := Manifest{
		ID:          "community.fail-disable",
		Name:        "Fail Disable",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermEventsSubscribe, PermServerKV},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}
	var failDisable atomic.Bool
	failDisable.Store(true)
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{
		onDisable: func(ctx context.Context) error {
			if failDisable.Load() {
				return errors.New("simulated disable hook failure")
			}
			return nil
		},
	})
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}

	var gotEvents atomic.Int32
	reg.Bus().Subscribe(mod.ID, "core.test.*", func(ev Event) {
		gotEvents.Add(1)
	})

	state, err := reg.SetEnabled(ctx, mod.ID, false, admin)
	if err == nil {
		t.Fatal("expected SetEnabled(false) to return disable hook error")
	}
	if state.Enabled || state.Status != "failed" || state.LastError == "" {
		t.Fatalf("returned state must stay disabled/failed without resurrecting authority: %+v", state)
	}
	if reg.IsEnabled(mod.ID) {
		t.Fatal("module remained enabled after disable hook failure")
	}
	cur, err := reg.Get(mod.ID)
	if err != nil {
		t.Fatal(err)
	}
	if cur.Enabled || cur.Status != "failed" || cur.LastError == "" {
		t.Fatalf("stored runtime state must be disabled/failed: %+v", cur)
	}
	persisted, err := ms.GetModule(mod.ID)
	if err != nil {
		t.Fatal(err)
	}
	if persisted.Enabled {
		t.Fatal("persisted module record was resurrected to Enabled=true after disable hook failure")
	}

	reg.Bus().Publish(Event{Topic: "core.test.ping", SourceModule: "core"})
	if gotEvents.Load() != 0 {
		t.Fatalf("EventBus subscription survived disable hook failure (gotEvents=%d)", gotEvents.Load())
	}

	if _, err := reg.RequirePermission(mod.ID, PermServerKV); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("RequirePermission after failed disable = %v, want ErrModuleDisabled", err)
	}
	if _, err := reg.SetKV(mod.ID, "global", "k", json.RawMessage(`"v"`), admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("SetKV after failed disable = %v, want ErrModuleDisabled", err)
	}
}

func TestSetEnabledUnsubscribesBeforeOnDisableHook(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	mod := Manifest{
		ID:          "community.unsubscribe-order",
		Name:        "Unsubscribe Order",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermEventsSubscribe},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}

	var gotEvents atomic.Int32
	var enabledInsideHook atomic.Bool
	var eventsDuringHook atomic.Int32
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{
		onDisable: func(ctx context.Context) error {
			enabledInsideHook.Store(reg.IsEnabled(mod.ID))
			before := gotEvents.Load()
			reg.Bus().Publish(Event{Topic: "core.test.during_disable", SourceModule: "core"})
			eventsDuringHook.Store(gotEvents.Load() - before)
			return nil
		},
	})
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	reg.Bus().Subscribe(mod.ID, "core.test.*", func(ev Event) {
		gotEvents.Add(1)
	})

	if _, err := reg.SetEnabled(ctx, mod.ID, false, admin); err != nil {
		t.Fatal(err)
	}
	if enabledInsideHook.Load() {
		t.Fatal("module was still marked enabled inside OnDisable hook")
	}
	if eventsDuringHook.Load() != 0 {
		t.Fatalf("module subscription still received events during OnDisable hook (%d)", eventsDuringHook.Load())
	}
}

func TestSetEnabledEnableAbortsOnConcurrentGenerationOrDependencyChange(t *testing.T) {
	t.Run("concurrent_dependency_disable", func(t *testing.T) {
		ctx := context.Background()
		admin := Actor{UserID: "u-admin", Role: "admin"}
		ms := newMemStore()
		reg := NewRegistry(ms, nil)
		if err := reg.Bootstrap(ctx); err != nil {
			t.Fatal(err)
		}

		dep := Manifest{
			ID:          "community.dep-fence",
			Name:        "Dep Fence",
			Version:     "1.0.0",
			Kind:        KindServer,
			APIVersion:  CoreAPIVersion,
			Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
		}
		app := Manifest{
			ID:           "community.app-fence",
			Name:         "App Fence",
			Version:      "1.0.0",
			Kind:         KindServer,
			APIVersion:   CoreAPIVersion,
			Dependencies: []Dependency{{ID: dep.ID, VersionRange: "^1.0.0"}},
			Entrypoints:  Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
		}
		if _, err := reg.Install(ctx, dep, admin); err != nil {
			t.Fatal(err)
		}

		entered := make(chan struct{})
		release := make(chan struct{})
		var gate atomic.Bool
		var disableCalls atomic.Int32
		reg.RegisterBuiltinHandler(app.ID, &fencingTestHandler{
			onEnable: func(ctx context.Context, settings map[string]any) error {
				if gate.Load() {
					close(entered)
					<-release
				}
				return nil
			},
			onDisable: func(ctx context.Context) error {
				disableCalls.Add(1)
				return nil
			},
		})
		if _, err := reg.Install(ctx, app, admin); err != nil {
			t.Fatal(err)
		}
		if _, err := reg.SetEnabled(ctx, app.ID, false, admin); err != nil {
			t.Fatal(err)
		}
		disableCalls.Store(0)
		gate.Store(true)

		errCh := make(chan error, 1)
		go func() {
			_, err := reg.SetEnabled(ctx, app.ID, true, admin)
			errCh <- err
		}()

		<-entered
		if _, err := reg.SetEnabled(ctx, dep.ID, false, admin); err != nil {
			t.Fatalf("concurrent dependency disable failed: %v", err)
		}
		close(release)

		if err := <-errCh; !errors.Is(err, ErrMissingDep) {
			t.Fatalf("SetEnabled(true) after concurrent dependency disable = %v, want ErrMissingDep", err)
		}
		if reg.IsEnabled(app.ID) {
			t.Fatal("app became enabled despite disabled required dependency")
		}
		if disableCalls.Load() != 1 {
			t.Fatalf("expected compensating OnDisable call once, got %d", disableCalls.Load())
		}
		persisted, _ := ms.GetModule(app.ID)
		if persisted.Enabled {
			t.Fatal("persisted app state must remain disabled")
		}
	})

	t.Run("concurrent_update_generation_bump", func(t *testing.T) {
		ctx := context.Background()
		admin := Actor{UserID: "u-admin", Role: "admin"}
		ms := newMemStore()
		reg := NewRegistry(ms, nil)
		if err := reg.Bootstrap(ctx); err != nil {
			t.Fatal(err)
		}

		modV1 := Manifest{
			ID:          "community.gen-fence",
			Name:        "Gen Fence",
			Version:     "1.0.0",
			Kind:        KindServer,
			APIVersion:  CoreAPIVersion,
			Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
		}
		modV2 := modV1
		modV2.Version = "1.1.0"

		entered := make(chan struct{})
		release := make(chan struct{})
		var gate atomic.Bool
		var disableCalls atomic.Int32
		reg.RegisterBuiltinHandler(modV1.ID, &fencingTestHandler{
			onEnable: func(ctx context.Context, settings map[string]any) error {
				if gate.Load() {
					close(entered)
					<-release
				}
				return nil
			},
			onDisable: func(ctx context.Context) error {
				disableCalls.Add(1)
				return nil
			},
		})
		if _, err := reg.Install(ctx, modV1, admin); err != nil {
			t.Fatal(err)
		}
		if _, err := reg.SetEnabled(ctx, modV1.ID, false, admin); err != nil {
			t.Fatal(err)
		}
		disableCalls.Store(0)
		gate.Store(true)

		errCh := make(chan error, 1)
		go func() {
			_, err := reg.SetEnabled(ctx, modV1.ID, true, admin)
			errCh <- err
		}()

		<-entered
		if _, err := reg.Update(ctx, modV1.ID, modV2, admin); err != nil {
			t.Fatalf("concurrent Update failed: %v", err)
		}
		close(release)

		if err := <-errCh; !errors.Is(err, ErrModuleDisabled) {
			t.Fatalf("SetEnabled(true) after concurrent Update = %v, want ErrModuleDisabled", err)
		}
		if reg.IsEnabled(modV1.ID) {
			t.Fatal("module became enabled despite concurrent manifest update")
		}
		if disableCalls.Load() != 1 {
			t.Fatalf("expected compensating OnDisable call once, got %d", disableCalls.Load())
		}
	})

	t.Run("concurrent_uninstall", func(t *testing.T) {
		ctx := context.Background()
		admin := Actor{UserID: "u-admin", Role: "admin"}
		reg := NewRegistry(newMemStore(), nil)
		if err := reg.Bootstrap(ctx); err != nil {
			t.Fatal(err)
		}

		mod := Manifest{
			ID:          "community.uninstall-fence",
			Name:        "Uninstall Fence",
			Version:     "1.0.0",
			Kind:        KindServer,
			APIVersion:  CoreAPIVersion,
			Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
		}

		entered := make(chan struct{})
		release := make(chan struct{})
		var gate atomic.Bool
		var disableCalls atomic.Int32
		reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{
			onEnable: func(ctx context.Context, settings map[string]any) error {
				if gate.Load() {
					close(entered)
					<-release
				}
				return nil
			},
			onDisable: func(ctx context.Context) error {
				disableCalls.Add(1)
				return nil
			},
		})
		if _, err := reg.Install(ctx, mod, admin); err != nil {
			t.Fatal(err)
		}
		if _, err := reg.SetEnabled(ctx, mod.ID, false, admin); err != nil {
			t.Fatal(err)
		}
		disableCalls.Store(0)
		gate.Store(true)

		errCh := make(chan error, 1)
		go func() {
			_, err := reg.SetEnabled(ctx, mod.ID, true, admin)
			errCh <- err
		}()

		<-entered
		if err := reg.Uninstall(ctx, mod.ID, admin); err != nil {
			t.Fatalf("concurrent Uninstall failed: %v", err)
		}
		close(release)

		if err := <-errCh; !errors.Is(err, ErrModuleNotFound) {
			t.Fatalf("SetEnabled(true) after concurrent Uninstall = %v, want ErrModuleNotFound", err)
		}
		if disableCalls.Load() != 2 {
			// Uninstall invoked OnDisable once and compensating SetEnabled rollback invoked it once.
			t.Fatalf("expected 2 OnDisable cleanups across Uninstall + rollback, got %d", disableCalls.Load())
		}
	})
}

type fencingKVStore struct {
	*memStore
	mu              sync.Mutex
	disableFinished bool
	writeAfterStop  bool
}

func (s *fencingKVStore) SetModuleKVWithQuota(entry KVEntry, maxKeys int, maxTotalBytes int64) error {
	s.mu.Lock()
	if s.disableFinished {
		s.writeAfterStop = true
	}
	s.mu.Unlock()
	return s.memStore.SetModuleKVWithQuota(entry, maxKeys, maxTotalBytes)
}

func TestSetKVAndDisableConcurrentFencing(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	store := &fencingKVStore{memStore: newMemStore()}
	reg := NewRegistry(store, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	mod := Manifest{
		ID:          "community.kv-fence",
		Name:        "KV Fence",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermServerKV},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}

	var stop atomic.Bool
	var wg sync.WaitGroup
	for g := 0; g < 6; g++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for i := 0; !stop.Load() && i < 200; i++ {
				key := fmt.Sprintf("k-%d-%d", worker, i)
				_, err := reg.SetKV(mod.ID, "global", key, json.RawMessage(`"ok"`), admin)
				if err != nil && !errors.Is(err, ErrModuleDisabled) {
					t.Errorf("unexpected SetKV error: %v", err)
					return
				}
			}
		}(g)
	}

	if _, err := reg.SetEnabled(ctx, mod.ID, false, admin); err != nil {
		t.Fatal(err)
	}
	store.mu.Lock()
	store.disableFinished = true
	store.mu.Unlock()

	for i := 0; i < 20; i++ {
		if _, err := reg.SetKV(mod.ID, "global", fmt.Sprintf("after-%d", i), json.RawMessage(`"nope"`), admin); !errors.Is(err, ErrModuleDisabled) {
			t.Fatalf("SetKV after disable returned %v, want ErrModuleDisabled", err)
		}
	}
	stop.Store(true)
	wg.Wait()

	store.mu.Lock()
	wroteAfterDisable := store.writeAfterStop
	store.mu.Unlock()
	if wroteAfterDisable {
		t.Fatal("observed KV store write committed after SetEnabled(false) returned")
	}

	// Verify permission revocation via Update immediately stops KV access too.
	if _, err := reg.SetEnabled(ctx, mod.ID, true, admin); err != nil {
		t.Fatal(err)
	}
	revoked := mod
	revoked.Version = "1.0.1"
	revoked.Permissions = nil
	if _, err := reg.Update(ctx, mod.ID, revoked, admin); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.SetKV(mod.ID, "global", "after-revoke", json.RawMessage(`"nope"`), admin); !errors.Is(err, ErrPermissionDenied) {
		t.Fatalf("SetKV after Update revoked PermServerKV = %v, want ErrPermissionDenied", err)
	}
}
