package modules

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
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

func TestDisableRetryClearsPreviousCleanupError(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	mod := Manifest{ID: "community.cleanup-retry", Name: "Cleanup retry", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	attempts := 0
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{onDisable: func(context.Context) error {
		attempts++
		switch attempts {
		case 1:
			return errors.New("first cleanup error")
		case 2:
			return errors.New("second cleanup error")
		default:
			return nil
		}
	}})
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	var published []ModuleState
	reg.SetBroadcaster(func(eventType string, payload map[string]any) {
		if eventType == "module.updated" {
			if state, ok := payload["module"].(ModuleState); ok {
				published = append(published, state)
			}
		}
	})
	for _, want := range []string{"first cleanup error", "second cleanup error", ""} {
		state, err := reg.SetEnabled(ctx, mod.ID, false, admin)
		status := "disabled"
		if want != "" {
			status = "failed"
			if err == nil || err.Error() != want {
				t.Fatalf("cleanup error = %v, want %q", err, want)
			}
		} else if err != nil {
			t.Fatal(err)
		}
		current, err := reg.Get(mod.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(published) != attempts {
			t.Fatalf("expected one update per attempt, got %d", len(published))
		}
		for _, observed := range []ModuleState{state, current, published[len(published)-1]} {
			if observed.Enabled || observed.Status != status || observed.LastError != want {
				t.Fatalf("cleanup result: status=%q last_error=%q enabled=%v; want %q %q false", observed.Status, observed.LastError, observed.Enabled, status, want)
			}
		}
	}
	if attempts != 3 {
		t.Fatalf("cleanup calls = %d, want 3", attempts)
	}
}

func TestLifecycleReservationThroughPublication(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	mod := Manifest{ID: "community.lifecycle-publication", Name: "Lifecycle publication", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	reserved := func() bool {
		reg.mu.RLock()
		defer reg.mu.RUnlock()
		e := reg.entries[mod.ID]
		return e != nil && e.transitioning
	}
	var cleanupReserved bool
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{onDisable: func(context.Context) error {
		cleanupReserved = reserved()
		return nil
	}})
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	var updates []bool
	reg.SetBroadcaster(func(eventType string, payload map[string]any) {
		if eventType != "module.updated" || payload["action"] != "state_changed" {
			return
		}
		state, ok := payload["module"].(ModuleState)
		if !ok || state.ModuleID != mod.ID {
			return
		}
		if !reserved() {
			t.Error("publication occurred outside the lifecycle reservation")
		}
		current, err := reg.Get(mod.ID)
		if err != nil || current.Enabled != state.Enabled {
			t.Errorf("publication disagrees with current state: %v", err)
		}
		updates = append(updates, state.Enabled)
	})
	for _, enabled := range []bool{false, true, false} {
		state, err := reg.SetEnabled(ctx, mod.ID, enabled, admin)
		if err != nil || state.Enabled != enabled {
			t.Fatalf("ordinary transition to %v: %v", enabled, err)
		}
		if reserved() {
			t.Fatal("reservation retained after transition completed")
		}
	}
	if !cleanupReserved {
		t.Fatal("cleanup did not retain lifecycle reservation")
	}
	if len(updates) != 3 || updates[0] || !updates[1] || updates[2] {
		t.Fatalf("unexpected transition notifications: %v", updates)
	}
}

func TestInstallReservationCoversActivationAndPublication(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	mod := Manifest{ID: "community.install-reservation", Name: "Install Reservation", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	entered := make(chan struct{})
	release := make(chan struct{})
	var publishedReserved atomic.Bool
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{onEnable: func(ctx context.Context, settings map[string]any) error {
		close(entered)
		select {
		case <-release:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}})
	reg.SetBroadcaster(func(eventType string, payload map[string]any) {
		if eventType != "module.updated" || payload["action"] != "installed" {
			return
		}
		reg.mu.RLock()
		entry := reg.entries[mod.ID]
		reserved := entry != nil && entry.transitioning
		reg.mu.RUnlock()
		publishedReserved.Store(reserved)
	})

	type installResult struct {
		state ModuleState
		err   error
	}
	done := make(chan installResult, 1)
	go func() {
		state, err := reg.Install(ctx, mod, admin)
		done <- installResult{state: state, err: err}
	}()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("OnEnable did not enter the activation barrier")
	}

	state, err := reg.Get(mod.ID)
	if err != nil || state.Enabled || state.Status != "disabled" {
		t.Fatalf("module became active before OnEnable completed: state=%+v err=%v", state, err)
	}
	if _, err := reg.SetEnabled(ctx, mod.ID, false, admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("SetEnabled during activation = %v, want ErrModuleDisabled", err)
	}
	if err := reg.Uninstall(ctx, mod.ID, admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("Uninstall during activation = %v, want ErrModuleDisabled", err)
	}
	if _, err := reg.Update(ctx, mod.ID, mod, admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("Update during activation = %v, want ErrModuleDisabled", err)
	}
	if _, err := reg.UpdateSettings(mod.ID, map[string]any{}, admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("UpdateSettings during activation = %v, want ErrModuleDisabled", err)
	}
	if _, err := reg.Install(ctx, mod, admin); !errors.Is(err, ErrModuleExists) {
		t.Fatalf("duplicate Install during activation = %v, want ErrModuleExists", err)
	}

	close(release)
	select {
	case result := <-done:
		if result.err != nil || !result.state.Enabled || result.state.Status != "active" {
			t.Fatalf("Install did not activate after OnEnable: state=%+v err=%v", result.state, result.err)
		}
	case <-ctx.Done():
		t.Fatal("Install did not finish after releasing OnEnable")
	}
	if !publishedReserved.Load() {
		t.Fatal("Install released its reservation before publishing the installed event")
	}
	reg.mu.RLock()
	entry := reg.entries[mod.ID]
	stillReserved := entry != nil && entry.transitioning
	reg.mu.RUnlock()
	if stillReserved {
		t.Fatal("Install retained its reservation after publication completed")
	}
}

func TestInstallFailureRevokesPartialSubscriptionsAndStaysDisabled(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	mod := Manifest{ID: "community.install-failure", Name: "Install Failure", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Permissions: []Permission{PermEventsSubscribe}, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	installErr := errors.New("simulated OnEnable failure")
	var disableCalls atomic.Int32
	var delivered atomic.Int32
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{
		onEnable: func(context.Context, map[string]any) error {
			reg.Bus().Subscribe(mod.ID, "core.install.failure.*", func(Event) {
				delivered.Add(1)
			})
			return installErr
		},
		onDisable: func(context.Context) error {
			disableCalls.Add(1)
			return nil
		},
	})

	state, err := reg.Install(ctx, mod, admin)
	if !errors.Is(err, installErr) {
		t.Fatalf("Install error = %v, want %v", err, installErr)
	}
	if state.Enabled || state.Status != "failed" || state.LastError != installErr.Error() {
		t.Fatalf("failed installation did not remain disabled/failed: %+v", state)
	}
	if reg.IsEnabled(mod.ID) {
		t.Fatal("failed installation became enabled")
	}
	reg.Bus().Publish(Event{Topic: "core.install.failure.probe", SourceModule: "core"})
	if delivered.Load() != 0 {
		t.Fatalf("partial OnEnable subscription survived failure cleanup: delivered=%d", delivered.Load())
	}
	if disableCalls.Load() != 1 {
		t.Fatalf("compensating OnDisable calls=%d, want 1", disableCalls.Load())
	}
	current, getErr := reg.Get(mod.ID)
	if getErr != nil || current.Enabled || current.Status != "failed" {
		t.Fatalf("failed installation state: %+v err=%v", current, getErr)
	}
	reg.mu.RLock()
	entry := reg.entries[mod.ID]
	transitioning := entry != nil && entry.transitioning
	reg.mu.RUnlock()
	if transitioning {
		t.Fatal("failed installation retained its transition reservation after cleanup")
	}
}

func TestUninstallReservationCoversCleanupAndPublication(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	mod := Manifest{ID: "community.uninstall-reservation", Name: "Uninstall Reservation", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	entered := make(chan struct{})
	release := make(chan struct{})
	var blockCleanup atomic.Bool
	var publishedReserved atomic.Bool
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{onDisable: func(ctx context.Context) error {
		if blockCleanup.Load() {
			close(entered)
			select {
			case <-release:
			case <-ctx.Done():
				return ctx.Err()
			}
		}
		return nil
	}})
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	reg.SetBroadcaster(func(eventType string, payload map[string]any) {
		if eventType != "module.updated" || payload["action"] != "uninstalled" {
			return
		}
		reg.mu.RLock()
		_, reserved := reg.uninstallReservations[mod.ID]
		reg.mu.RUnlock()
		publishedReserved.Store(reserved)
	})
	blockCleanup.Store(true)
	done := make(chan error, 1)
	go func() { done <- reg.Uninstall(ctx, mod.ID, admin) }()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("OnDisable did not enter the cleanup barrier")
	}

	state, err := reg.Get(mod.ID)
	if err != nil || state.Enabled || state.Status != "disabled" {
		t.Fatalf("module remained active while cleanup was in progress: state=%+v err=%v", state, err)
	}
	if _, err := reg.Install(ctx, mod, admin); !errors.Is(err, ErrModuleExists) {
		t.Fatalf("Install during cleanup = %v, want ErrModuleExists", err)
	}
	if err := reg.Uninstall(ctx, mod.ID, admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("second Uninstall during cleanup = %v, want ErrModuleDisabled", err)
	}
	if _, err := reg.SetEnabled(ctx, mod.ID, true, admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("SetEnabled during cleanup = %v, want ErrModuleDisabled", err)
	}
	if _, err := reg.UpdateSettings(mod.ID, map[string]any{}, admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("UpdateSettings during cleanup = %v, want ErrModuleDisabled", err)
	}

	close(release)
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Uninstall after cleanup completed: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("Uninstall did not finish after releasing OnDisable")
	}
	if !publishedReserved.Load() {
		t.Fatal("Uninstall released its ID reservation before publishing the uninstalled event")
	}
	if _, err := reg.Get(mod.ID); !errors.Is(err, ErrModuleNotFound) {
		t.Fatalf("module remained registered after successful uninstall: %v", err)
	}
	reg.mu.RLock()
	_, stillReserved := reg.uninstallReservations[mod.ID]
	reg.mu.RUnlock()
	if stillReserved {
		t.Fatal("Uninstall retained its ID reservation after publication completed")
	}
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatalf("Install after completed Uninstall: %v", err)
	}
}

func TestDisableCleanupRejectsConcurrentMutationAndReportsFailure(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	mod := Manifest{ID: "community.cleanup-description", Name: "Cleanup description", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	cleanupErr := errors.New("ordinary cleanup failure")
	updated := mod
	updated.Description = "Updated module description"
	var editErr error
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{onDisable: func(context.Context) error {
		_, editErr = reg.Update(ctx, mod.ID, updated, admin)
		return cleanupErr
	}})
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	var notified ModuleState
	reg.SetBroadcaster(func(eventType string, payload map[string]any) {
		if eventType == "module.updated" && payload["action"] == "state_changed" {
			notified, _ = payload["module"].(ModuleState)
		}
	})
	state, err := reg.SetEnabled(ctx, mod.ID, false, admin)
	if !errors.Is(editErr, ErrModuleDisabled) || !errors.Is(err, cleanupErr) {
		t.Fatalf("concurrent update or cleanup outcome: %v, %v", editErr, err)
	}
	current, err := reg.Get(mod.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, observed := range []ModuleState{state, current, notified} {
		if observed.Enabled || observed.Status != "failed" || observed.LastError != cleanupErr.Error() || observed.Manifest.Description != mod.Description {
			t.Fatalf("cleanup failure did not preserve the disabled original manifest: %+v", observed)
		}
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

	t.Run("concurrent_update_rejected_during_enable", func(t *testing.T) {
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
		reg.RegisterBuiltinHandler(modV1.ID, &fencingTestHandler{
			onEnable: func(ctx context.Context, settings map[string]any) error {
				if gate.Load() {
					close(entered)
					<-release
				}
				return nil
			},
		})
		if _, err := reg.Install(ctx, modV1, admin); err != nil {
			t.Fatal(err)
		}
		if _, err := reg.SetEnabled(ctx, modV1.ID, false, admin); err != nil {
			t.Fatal(err)
		}
		gate.Store(true)

		errCh := make(chan error, 1)
		go func() {
			_, err := reg.SetEnabled(ctx, modV1.ID, true, admin)
			errCh <- err
		}()

		<-entered
		if _, err := reg.Update(ctx, modV1.ID, modV2, admin); !errors.Is(err, ErrModuleDisabled) {
			t.Fatalf("concurrent Update during activation = %v, want ErrModuleDisabled", err)
		}
		close(release)

		if err := <-errCh; err != nil {
			t.Fatalf("SetEnabled(true) after rejected concurrent Update = %v", err)
		}
		if !reg.IsEnabled(modV1.ID) {
			t.Fatal("module did not become enabled after the reserved activation completed")
		}
		state, err := reg.Get(modV1.ID)
		if err != nil || state.Version != modV1.Version {
			t.Fatalf("concurrent Update changed the reserved manifest: state=%+v err=%v", state, err)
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
		if err := reg.Uninstall(ctx, mod.ID, admin); !errors.Is(err, ErrModuleDisabled) {
			t.Fatalf("concurrent Uninstall = %v, want lifecycle-transition ErrModuleDisabled", err)
		}
		close(release)

		if err := <-errCh; err != nil {
			t.Fatalf("SetEnabled(true) after rejected concurrent Uninstall = %v", err)
		}
		if err := reg.Uninstall(ctx, mod.ID, admin); err != nil {
			t.Fatalf("Uninstall after enable transition completed failed: %v", err)
		}
		if disableCalls.Load() != 1 {
			t.Fatalf("expected one OnDisable cleanup during post-transition Uninstall, got %d", disableCalls.Load())
		}
		if _, err := reg.Get(mod.ID); !errors.Is(err, ErrModuleNotFound) {
			t.Fatalf("module remained registered after Uninstall: %v", err)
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
	err := s.memStore.SetModuleKVWithQuota(entry, maxKeys, maxTotalBytes)
	s.mu.Lock()
	if err == nil && s.disableFinished {
		s.writeAfterStop = true
	}
	s.mu.Unlock()
	return err
}

// A normal admitted write can be paused before the backing store commits it.
// This fixture also records the ordering of the subsequent disable persistence.
type pendingKVCommitStore struct {
	*memStore
	entered             chan struct{}
	release             chan struct{}
	committed           atomic.Bool
	trackDisable        atomic.Bool
	disableObserved     atomic.Bool
	disableBeforeCommit atomic.Bool
}

func (s *pendingKVCommitStore) SetModuleKVWithQuota(entry KVEntry, maxKeys int, maxTotalBytes int64) error {
	close(s.entered)
	<-s.release
	err := s.memStore.SetModuleKVWithQuota(entry, maxKeys, maxTotalBytes)
	if err == nil {
		s.committed.Store(true)
	}
	return err
}

func (s *pendingKVCommitStore) UpsertModule(rec PersistedModule) error {
	if s.trackDisable.Load() && rec.ModuleID == "community.pending-kv-commit" && !rec.Enabled {
		s.disableObserved.Store(true)
		if !s.committed.Load() {
			s.disableBeforeCommit.Store(true)
		}
	}
	return s.memStore.UpsertModule(rec)
}

func TestDisableWaitsForPendingKVCommit(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	store := &pendingKVCommitStore{memStore: newMemStore(), entered: make(chan struct{}), release: make(chan struct{})}
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(store.release) }) }
	defer release()
	reg := NewRegistry(store, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	mod := Manifest{ID: "community.pending-kv-commit", Name: "Pending KV commit", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Permissions: []Permission{PermServerKV}, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	// Installation persists a disabled record before activation. Only observe
	// the subsequent explicit disable transition in this ordering fixture.
	store.trackDisable.Store(true)
	writeDone := make(chan error, 1)
	go func() {
		_, err := reg.SetKV(mod.ID, "global", "ordinary", json.RawMessage(`"value"`), admin)
		writeDone <- err
	}()
	select {
	case <-store.entered:
	case <-ctx.Done():
		t.Fatal("ordinary write did not reach persistence")
	}
	// Verify the current registry synchronization contract while the write is
	// definitely in flight, rather than relying on scheduler timing or sleeps.
	if reg.mu.TryLock() {
		reg.mu.Unlock()
		t.Fatal("registry write lock available before pending KV commit")
	}
	disableStarted := make(chan struct{})
	disableDone := make(chan error, 1)
	go func() {
		close(disableStarted)
		_, err := reg.SetEnabled(ctx, mod.ID, false, admin)
		disableDone <- err
	}()
	select {
	case <-disableStarted:
	case <-ctx.Done():
		t.Fatal("disable did not start")
	}
	release()
	for _, result := range []struct {
		name string
		done <-chan error
	}{{"write", writeDone}, {"disable", disableDone}} {
		select {
		case err := <-result.done:
			if err != nil {
				t.Fatalf("%s: %v", result.name, err)
			}
		case <-ctx.Done():
			t.Fatalf("%s did not finish", result.name)
		}
	}
	if !store.committed.Load() || !store.disableObserved.Load() || store.disableBeforeCommit.Load() {
		t.Fatal("expected the ordinary write commit before disable persistence")
	}
	value, err := store.GetModuleKV(mod.ID, "global", "ordinary")
	if err != nil || string(value.Value) != `"value"` {
		t.Fatalf("committed value: %v, %v", value.Value, err)
	}
	state, err := reg.Get(mod.ID)
	if err != nil || state.Enabled || state.Status != "disabled" {
		t.Fatalf("final module state: %+v, %v", state, err)
	}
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
			// Exercise repeated writes without exhausting the unrelated key quota.
			key := fmt.Sprintf("k-%d", worker)
			for i := 0; !stop.Load() && i < 200; i++ {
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

func TestSetEnabledFailedOnEnableRevokesPartialEventBusSubscriptions(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	mod := Manifest{
		ID:          "community.partial-enable",
		Name:        "Partial Enable",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermEventsSubscribe},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}
	var failEnable atomic.Bool
	var delivered atomic.Int32
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{
		onEnable: func(ctx context.Context, settings map[string]any) error {
			if !failEnable.Load() {
				return nil
			}
			reg.Bus().Subscribe(mod.ID, "core.test.*", func(Event) {
				delivered.Add(1)
			})
			return errors.New("simulated partial enable failure")
		},
		onDisable: func(ctx context.Context) error {
			// Cleanup hook failure must not leave the EventBus subscription live.
			return errors.New("simulated cleanup failure")
		},
	})
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.SetEnabled(ctx, mod.ID, false, admin); err == nil {
		t.Fatal("expected the test cleanup hook to report its failure")
	}

	failEnable.Store(true)
	if _, err := reg.SetEnabled(ctx, mod.ID, true, admin); err == nil {
		t.Fatal("expected partial OnEnable failure")
	}
	if reg.IsEnabled(mod.ID) {
		t.Fatal("module became enabled after OnEnable failed")
	}

	reg.Bus().Publish(Event{Topic: "core.test.after_failed_enable", SourceModule: "core"})
	if got := delivered.Load(); got != 0 {
		t.Fatalf("partial OnEnable subscription survived failed enable cleanup: delivered=%d", got)
	}
	persisted, err := reg.store.GetModule(mod.ID)
	if err != nil {
		t.Fatal(err)
	}
	if persisted.Enabled {
		t.Fatal("persisted module became enabled after failed OnEnable")
	}
}

func TestSetEnabledConcurrentEnableRunsOneHookAndIsIdempotent(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	mod := Manifest{
		ID:          "community.concurrent-enable",
		Name:        "Concurrent Enable",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}

	blockEnable := atomic.Bool{}
	var enableCalls atomic.Int32
	var disableCalls atomic.Int32
	var active atomic.Bool
	entered := make(chan int, 2)
	releaseFirst := make(chan struct{})
	releaseSecond := make(chan struct{})
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{
		onEnable: func(ctx context.Context, settings map[string]any) error {
			call := enableCalls.Add(1)
			if blockEnable.Load() {
				entered <- int(call)
				switch call {
				case 1:
					<-releaseFirst
				case 2:
					<-releaseSecond
				}
			}
			active.Store(true)
			return nil
		},
		onDisable: func(ctx context.Context) error {
			disableCalls.Add(1)
			active.Store(false)
			return nil
		},
	})
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.SetEnabled(ctx, mod.ID, false, admin); err != nil {
		t.Fatal(err)
	}
	enableCalls.Store(0)
	disableCalls.Store(0)
	blockEnable.Store(true)

	firstDone := make(chan error, 1)
	go func() {
		_, err := reg.SetEnabled(ctx, mod.ID, true, admin)
		firstDone <- err
	}()
	select {
	case call := <-entered:
		if call != 1 {
			t.Fatalf("first OnEnable call number = %d, want 1", call)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("first OnEnable did not start")
	}

	secondDone := make(chan error, 1)
	go func() {
		_, err := reg.SetEnabled(ctx, mod.ID, true, admin)
		secondDone <- err
	}()

	duplicateHookStarted := false
	select {
	case call := <-entered:
		duplicateHookStarted = call == 2
	case err := <-secondDone:
		if !errors.Is(err, ErrModuleDisabled) {
			t.Fatalf("concurrent SetEnabled(true) = %v, want transition-in-progress ErrModuleDisabled", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("concurrent enable neither rejected nor entered its hook")
	}

	close(releaseFirst)
	if err := <-firstDone; err != nil {
		t.Fatalf("first SetEnabled(true) failed: %v", err)
	}
	if duplicateHookStarted {
		close(releaseSecond)
		if err := <-secondDone; !errors.Is(err, ErrModuleDisabled) {
			t.Fatalf("second SetEnabled(true) after first commit = %v, want ErrModuleDisabled", err)
		}
	}

	state, err := reg.Get(mod.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !state.Enabled || !active.Load() {
		t.Fatalf("registry/runtime diverged after concurrent enable: state=%+v runtimeActive=%v", state, active.Load())
	}
	if duplicateHookStarted || enableCalls.Load() != 1 {
		t.Fatalf("concurrent enable invoked OnEnable %d times; duplicate hook started=%v", enableCalls.Load(), duplicateHookStarted)
	}

	// Enabling an already-enabled module must be a no-op, not another lifecycle hook.
	if _, err := reg.SetEnabled(ctx, mod.ID, true, admin); err != nil {
		t.Fatalf("idempotent SetEnabled(true) failed: %v", err)
	}
	if enableCalls.Load() != 1 || disableCalls.Load() != 0 || !active.Load() {
		t.Fatalf("idempotent enable changed lifecycle: enableCalls=%d disableCalls=%d active=%v", enableCalls.Load(), disableCalls.Load(), active.Load())
	}
}

func TestSetEnabledPersistenceFailureRevokesPartialOnEnableSubscriptions(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	store := newMemStore()
	reg := NewRegistry(store, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	mod := Manifest{
		ID:          "community.enable-persist-failure",
		Name:        "Enable Persist Failure",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermEventsSubscribe},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}
	var delivered atomic.Int32
	var disableCalls atomic.Int32
	reg.RegisterBuiltinHandler(mod.ID, &fencingTestHandler{
		onEnable: func(ctx context.Context, settings map[string]any) error {
			reg.Bus().Subscribe(mod.ID, "core.test.*", func(Event) {
				delivered.Add(1)
			})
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
	delivered.Store(0)
	disableCalls.Store(0)

	store.mu.Lock()
	store.failOps["UpsertModule"] = errors.New("simulated persistence failure")
	store.mu.Unlock()
	if _, err := reg.SetEnabled(ctx, mod.ID, true, admin); err == nil {
		t.Fatal("expected enable persistence failure")
	}
	store.mu.Lock()
	delete(store.failOps, "UpsertModule")
	store.mu.Unlock()

	if reg.IsEnabled(mod.ID) {
		t.Fatal("module became enabled after persistence failure")
	}
	if _, err := reg.RequirePermission(mod.ID, PermEventsSubscribe); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("RequirePermission after persistence failure = %v, want ErrModuleDisabled", err)
	}
	reg.Bus().Publish(Event{Topic: "core.test.after_failed_enable", SourceModule: "core"})
	if delivered.Load() != 0 {
		t.Fatalf("partial OnEnable EventBus subscription survived persistence failure: delivered=%d", delivered.Load())
	}
	if disableCalls.Load() != 1 {
		t.Fatalf("expected one OnDisable cleanup after persistence failure, got %d", disableCalls.Load())
	}
	persisted, err := store.GetModule(mod.ID)
	if err != nil {
		t.Fatal(err)
	}
	if persisted.Enabled {
		t.Fatal("persisted module became enabled after persistence failure")
	}
}
