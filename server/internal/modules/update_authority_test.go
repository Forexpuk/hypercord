package modules

import (
	"context"
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
)

type updateHookRecorder struct {
	disableCalls atomic.Int32
	enableCalls  atomic.Int32
	disableErr   error
}

func (h *updateHookRecorder) OnEnable(ctx context.Context, settings map[string]any) error {
	h.enableCalls.Add(1)
	return nil
}

func (h *updateHookRecorder) OnDisable(ctx context.Context) error {
	h.disableCalls.Add(1)
	return h.disableErr
}

func (h *updateHookRecorder) HandleAction(ctx context.Context, action string, payload map[string]any, actor Actor) (map[string]any, error) {
	return map[string]any{"ok": true, "action": action}, nil
}

func TestManifestExpandsAuthorityComparison(t *testing.T) {
	base := Manifest{
		ID:          "community.authority-diff",
		Name:        "Authority Diff",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermServerKV, PermEventsEmit, PermServerRoutes},
		Dependencies: []Dependency{
			{ID: "community.dep", VersionRange: "^1.0.0", Optional: true},
		},
		Entrypoints: Entrypoints{
			Server: &ServerEntrypoint{
				Routes:          []string{"GET /x"},
				WSEvents:        []string{"ev.a"},
				Actions:         []string{"ping", "status"},
				KVNamespaces:    []string{"cfg"},
				WebhookURL:      "https://example.invalid/hook-v1",
				AllowMemberEmit: false,
			},
		},
	}

	expansions := []struct {
		name  string
		build func(Manifest) Manifest
	}{
		{
			name: "kind_adds_client_surface",
			build: func(m Manifest) Manifest {
				m.Kind = KindHybrid
				m.Entrypoints.Client = &ClientEntrypoint{Slot: "panel", ViewType: "declarative"}
				return m
			},
		},
		{
			name: "adds_permission",
			build: func(m Manifest) Manifest {
				m.Permissions = append(append([]Permission(nil), m.Permissions...), PermServerWebhook)
				return m
			},
		},
		{
			name: "adds_server_route",
			build: func(m Manifest) Manifest {
				srv := *m.Entrypoints.Server
				srv.Routes = []string{"GET /x", "POST /y"}
				m.Entrypoints.Server = &srv
				return m
			},
		},
		{
			name: "adds_ws_event",
			build: func(m Manifest) Manifest {
				srv := *m.Entrypoints.Server
				srv.WSEvents = []string{"ev.a", "ev.b"}
				m.Entrypoints.Server = &srv
				return m
			},
		},
		{
			name: "adds_server_action",
			build: func(m Manifest) Manifest {
				srv := *m.Entrypoints.Server
				srv.Actions = []string{"ping", "status", "run"}
				m.Entrypoints.Server = &srv
				return m
			},
		},
		{
			name: "adds_kv_namespace",
			build: func(m Manifest) Manifest {
				srv := *m.Entrypoints.Server
				srv.KVNamespaces = []string{"cfg", "secrets_meta"}
				m.Entrypoints.Server = &srv
				return m
			},
		},
		{
			name: "changes_webhook_url",
			build: func(m Manifest) Manifest {
				srv := *m.Entrypoints.Server
				srv.WebhookURL = "https://other.invalid/hook-v2"
				m.Entrypoints.Server = &srv
				return m
			},
		},
		{
			name: "enables_allow_member_emit",
			build: func(m Manifest) Manifest {
				srv := *m.Entrypoints.Server
				srv.AllowMemberEmit = true
				m.Entrypoints.Server = &srv
				return m
			},
		},
		{
			name: "adds_dependency",
			build: func(m Manifest) Manifest {
				m.Dependencies = append(append([]Dependency(nil), m.Dependencies...), Dependency{ID: "community.extra"})
				return m
			},
		},
		{
			name: "changes_dependency_range",
			build: func(m Manifest) Manifest {
				m.Dependencies = []Dependency{{ID: "community.dep", VersionRange: "^2.0.0", Optional: true}}
				return m
			},
		},
		{
			name: "tightens_optional_dependency_to_required",
			build: func(m Manifest) Manifest {
				m.Dependencies = []Dependency{{ID: "community.dep", VersionRange: "^1.0.0", Optional: false}}
				return m
			},
		},
	}

	for _, tc := range expansions {
		t.Run("expand/"+tc.name, func(t *testing.T) {
			cand := tc.build(base)
			if !ManifestExpandsAuthority(base, cand) {
				t.Fatalf("expected ManifestExpandsAuthority=true for %s", tc.name)
			}
		})
	}

	// Client action additions on an existing client entrypoint.
	clientOld := Manifest{
		ID:         "community.client-diff",
		Name:       "Client Diff",
		Version:    "1.0.0",
		Kind:       KindClient,
		APIVersion: CoreAPIVersion,
		Entrypoints: Entrypoints{
			Client: &ClientEntrypoint{
				Slot:     "panel",
				ViewType: "declarative",
				Actions:  []ClientAction{{ID: "a1", Label: "Ping", ServerAction: "ping"}},
			},
		},
	}
	clientExpandAction := clientOld
	clientExpandAction.Entrypoints.Client = &ClientEntrypoint{
		Slot:     "panel",
		ViewType: "declarative",
		Actions: []ClientAction{
			{ID: "a1", Label: "Ping", ServerAction: "ping"},
			{ID: "a2", Label: "Emit", EventTopic: "custom"},
		},
	}
	if !ManifestExpandsAuthority(clientOld, clientExpandAction) {
		t.Fatal("expected client event_topic addition to expand authority")
	}

	// Same-authority version bump and reduced permissions must NOT report expansion.
	same := base
	same.Version = "1.1.0"
	same.Description = "updated copy"
	if ManifestExpandsAuthority(base, same) {
		t.Fatalf("expected same authority to return false, reasons=%v", ManifestAuthorityExpansionReasons(base, same))
	}

	reduced := base
	reduced.Version = "1.1.0"
	reduced.Permissions = []Permission{PermServerKV}
	reducedSrv := *base.Entrypoints.Server
	reducedSrv.Routes = nil
	reducedSrv.WSEvents = nil
	reducedSrv.Actions = []string{"ping"}
	// Retain the existing namespace restriction for this reduction-only case.
	reducedSrv.KVNamespaces = append([]string(nil), base.Entrypoints.Server.KVNamespaces...)
	reducedSrv.WebhookURL = ""
	reduced.Entrypoints.Server = &reducedSrv
	if ManifestExpandsAuthority(base, reduced) {
		t.Fatalf("expected reduced authority to return false, reasons=%v", ManifestAuthorityExpansionReasons(base, reduced))
	}
}

func TestManifestKVNamespacePolicyComparison(t *testing.T) {
	for _, tc := range []struct {
		name          string
		old, next     []string
		wantExpansion bool
	}{
		{"default_unchanged", nil, []string{}, false},
		{"explicit_equivalent_defaults", nil, []string{"global", "me"}, false},
		{"restrict_default_policy", nil, []string{"global"}, false},
		{"personal_alias", []string{"user"}, []string{"me"}, false},
		{"personal_alias_equivalent", []string{"user:*"}, []string{"me"}, false},
		{"remove_custom_scope", []string{"cfg", "archive"}, []string{"cfg"}, false},
		{"add_custom_scope", []string{"cfg"}, []string{"cfg", "archive"}, true},
		{"default_to_explicit_custom", nil, []string{"cfg"}, true},
		{"default_policy_replacement", []string{"cfg"}, nil, true},
		{"explicit_defaults_to_implicit", []string{"global", "me"}, nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			old := Manifest{Kind: KindServer, Permissions: []Permission{PermServerKV}, Entrypoints: Entrypoints{Server: &ServerEntrypoint{KVNamespaces: tc.old}}}
			next := old
			next.Entrypoints.Server = &ServerEntrypoint{KVNamespaces: tc.next}
			if got := ManifestExpandsAuthority(old, next); got != tc.wantExpansion {
				t.Fatalf("policy expansion = %v, want %v", got, tc.wantExpansion)
			}
		})
	}
}

func TestUpdateActiveModuleExpandsAuthorityRequiresReenable(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	ms := newMemStore()
	reg := NewRegistry(ms, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	modV1 := Manifest{
		ID:          "community.expand-auth",
		Name:        "Expand Auth",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermEventsSubscribe},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}
	rec := &updateHookRecorder{}
	reg.RegisterBuiltinHandler(modV1.ID, rec)
	if _, err := reg.Install(ctx, modV1, admin); err != nil {
		t.Fatal(err)
	}

	var oldSubEvents atomic.Int32
	reg.Bus().Subscribe(modV1.ID, "core.test.*", func(ev Event) {
		oldSubEvents.Add(1)
	})

	// Expand permissions + webhook + action.
	modV2 := Manifest{
		ID:          modV1.ID,
		Name:        "Expand Auth",
		Version:     "2.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermEventsSubscribe, PermServerKV, PermServerWebhook},
		Entrypoints: Entrypoints{
			Server: &ServerEntrypoint{
				Actions:    []string{"ping", "sync"},
				WebhookURL: "https://example.invalid/webhook",
			},
		},
	}

	updated, err := reg.Update(ctx, modV1.ID, modV2, admin)
	if err != nil {
		t.Fatalf("Update failed: %v", err)
	}
	if updated.Enabled || updated.Status != "disabled" {
		t.Fatalf("authority-expanding update must disable active module until re-enabled, got %+v", updated)
	}
	if reg.IsEnabled(modV1.ID) {
		t.Fatal("module remained enabled in registry after authority-expanding update")
	}
	persisted, err := ms.GetModule(modV1.ID)
	if err != nil {
		t.Fatal(err)
	}
	if persisted.Enabled {
		t.Fatal("persisted module remained Enabled=true after authority-expanding update")
	}
	if rec.disableCalls.Load() != 1 {
		t.Fatalf("expected OnDisable call once during disabling update, got %d", rec.disableCalls.Load())
	}

	reg.Bus().Publish(Event{Topic: "core.test.ping", SourceModule: "core"})
	if oldSubEvents.Load() != 0 {
		t.Fatalf("old EventBus subscription was not unsubscribed on update (%d)", oldSubEvents.Load())
	}
	if _, err := reg.RequirePermission(modV1.ID, PermServerKV); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("RequirePermission before explicit re-enable = %v, want ErrModuleDisabled", err)
	}
	if _, err := reg.InvokeAction(ctx, modV1.ID, "sync", nil, admin); !errors.Is(err, ErrModuleDisabled) {
		t.Fatalf("InvokeAction before explicit re-enable = %v, want ErrModuleDisabled", err)
	}

	// Restarting from persisted state keeps the updated manifest disabled until explicit admin enable.
	reg2 := NewRegistry(ms, nil)
	reg2.RegisterBuiltinHandler(modV1.ID, rec)
	if err := reg2.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	if reg2.IsEnabled(modV1.ID) {
		t.Fatal("restarted registry activated unapproved authority-expanded module")
	}

	enabledState, err := reg2.SetEnabled(ctx, modV1.ID, true, admin)
	if err != nil {
		t.Fatalf("explicit SetEnabled(true) failed: %v", err)
	}
	if !enabledState.Enabled || enabledState.Status != "active" {
		t.Fatalf("expected active state after explicit re-enable, got %+v", enabledState)
	}
	if _, err := reg2.RequirePermission(modV1.ID, PermServerKV); err != nil {
		t.Fatalf("expected new permission after explicit re-enable: %v", err)
	}
}

func TestUpdateReportsCleanupFailureAfterCommit(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	store := newMemStore()
	reg := NewRegistry(store, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	mod := Manifest{ID: "community.update-cleanup", Name: "Update cleanup", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
	cleanupErr := errors.New("simulated cleanup failure")
	rec := &updateHookRecorder{disableErr: cleanupErr}
	reg.RegisterBuiltinHandler(mod.ID, rec)
	if _, err := reg.Install(ctx, mod, admin); err != nil {
		t.Fatal(err)
	}
	var published []ModuleState
	reg.SetBroadcaster(func(eventType string, payload map[string]any) {
		if eventType == "module.updated" && payload["action"] == "updated" {
			if state, ok := payload["module"].(ModuleState); ok && state.ModuleID == mod.ID {
				published = append(published, state)
			}
		}
	})
	updated := mod
	updated.Version = "1.1.0"
	updated.Entrypoints.Server = &ServerEntrypoint{Actions: []string{"ping", "status"}}
	result, err := reg.Update(ctx, mod.ID, updated, admin)
	if !errors.Is(err, cleanupErr) {
		t.Fatalf("update must report committed cleanup failure, got %v", err)
	}
	current, err := reg.Get(mod.ID)
	if err != nil {
		t.Fatal(err)
	}
	persisted, err := store.GetModule(mod.ID)
	if err != nil {
		t.Fatal(err)
	}
	if rec.disableCalls.Load() != 1 || len(published) != 1 {
		t.Fatalf("cleanup calls=%d, notifications=%d", rec.disableCalls.Load(), len(published))
	}
	for _, state := range []ModuleState{result, current, published[0]} {
		if state.Enabled || state.Status != "disabled" || state.Version != updated.Version {
			t.Fatalf("expected committed disabled update: %+v", state)
		}
	}
	if persisted.Enabled || persisted.Version != updated.Version {
		t.Fatalf("persisted update inconsistent: %+v", persisted)
	}
}

func TestUpdateActiveModuleSameOrReducedAuthorityInvalidatesSubscriptions(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	ms := newMemStore()
	reg := NewRegistry(ms, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	modV1 := Manifest{
		ID:          "community.reduce-auth",
		Name:        "Reduce Auth",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermEventsSubscribe, PermServerKV, PermEventsEmit},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}
	if _, err := reg.Install(ctx, modV1, admin); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.SetKV(modV1.ID, "global", "kept", json.RawMessage(`"yes"`), admin); err != nil {
		t.Fatal(err)
	}

	var oldSubEvents atomic.Int32
	reg.Bus().Subscribe(modV1.ID, "core.test.*", func(ev Event) {
		oldSubEvents.Add(1)
	})

	// Drop PermEventsEmit while keeping PermServerKV.
	modV2 := modV1
	modV2.Version = "1.1.0"
	modV2.Permissions = []Permission{PermEventsSubscribe, PermServerKV}
	updated, err := reg.Update(ctx, modV1.ID, modV2, admin)
	if err != nil {
		t.Fatalf("reduced-authority Update failed: %v", err)
	}
	if !updated.Enabled || updated.Status != "active" {
		t.Fatalf("reduced-authority update should stay active, got %+v", updated)
	}

	// Old subscription must be cleared even when module stayed enabled.
	reg.Bus().Publish(Event{Topic: "core.test.after_update", SourceModule: "core"})
	if oldSubEvents.Load() != 0 {
		t.Fatalf("old EventBus subscription remained active across compatible update (%d)", oldSubEvents.Load())
	}

	// Dropped permission must be revoked immediately while retained permission & KV still work.
	if err := reg.EmitModuleEvent(modV1.ID, "x", nil, admin); !errors.Is(err, ErrPermissionDenied) {
		t.Fatalf("dropped PermEventsEmit still permitted: %v", err)
	}
	if kv, err := reg.GetKV(modV1.ID, "global", "kept", admin); err != nil || string(kv.Value) != `"yes"` {
		t.Fatalf("expected retained KV after reduced-authority update, got %+v err=%v", kv, err)
	}
}

func TestUpdateOptionalDependencyAvailability(t *testing.T) {
	for _, tc := range []struct {
		name           string
		optional       bool
		active         bool
		version        string
		consumerActive bool
		wantErr        bool
	}{
		{"inactive_optional", true, false, "2.0.0", true, false},
		{"inactive_optional_consumer_already_disabled", true, false, "2.0.0", false, false},
		{"active_optional_compatible", true, true, "1.5.0", true, false},
		{"active_optional_incompatible", true, true, "2.0.0", true, true},
		{"inactive_required_incompatible", false, false, "2.0.0", true, true},
		{"active_required_incompatible", false, true, "2.0.0", true, true},
		{"inactive_required_compatible", false, false, "1.5.0", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			admin := Actor{UserID: "u-admin", Role: "admin"}
			store := newMemStore()
			reg := NewRegistry(store, nil)
			if err := reg.Bootstrap(ctx); err != nil {
				t.Fatal(err)
			}
			dep := Manifest{ID: "community.optional-library", Name: "Optional library", Version: tc.version, Kind: KindServer, APIVersion: CoreAPIVersion, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
			consumer := Manifest{ID: "community.library-consumer", Name: "Library consumer", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion, Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}}}
			if _, err := reg.Install(ctx, dep, admin); err != nil {
				t.Fatal(err)
			}
			if !tc.active {
				if _, err := reg.SetEnabled(ctx, dep.ID, false, admin); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := reg.Install(ctx, consumer, admin); err != nil {
				t.Fatal(err)
			}
			if !tc.consumerActive {
				if _, err := reg.SetEnabled(ctx, consumer.ID, false, admin); err != nil {
					t.Fatal(err)
				}
			}
			updated := consumer
			updated.Version = "1.1.0"
			updated.Dependencies = []Dependency{{ID: dep.ID, VersionRange: "^1.0.0", Optional: tc.optional}}
			state, err := reg.Update(ctx, consumer.ID, updated, admin)
			if tc.wantErr {
				if !errors.Is(err, ErrMissingDep) {
					t.Fatalf("expected dependency version rejection, got %v", err)
				}
				current, err := reg.Get(consumer.ID)
				if err != nil || current.Version != consumer.Version || current.Enabled != tc.consumerActive {
					t.Fatalf("rejected update mutated state: %+v %v", current, err)
				}
			} else {
				if err != nil || state.Enabled || state.Version != updated.Version {
					t.Fatalf("expected accepted disabled update, got %+v %v", state, err)
				}
				persisted, err := store.GetModule(consumer.ID)
				if err != nil || persisted.Enabled || persisted.Version != updated.Version {
					t.Fatalf("persisted update: %+v %v", persisted, err)
				}
			}
		})
	}
}

func TestUpdateAuthorityExpansionBlockedByActiveRequiredDependent(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	reg := NewRegistry(newMemStore(), nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	base := Manifest{
		ID:          "community.base-dep",
		Name:        "Base Dep",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}
	consumer := Manifest{
		ID:           "community.required-consumer",
		Name:         "Required Consumer",
		Version:      "1.0.0",
		Kind:         KindServer,
		APIVersion:   CoreAPIVersion,
		Dependencies: []Dependency{{ID: base.ID, VersionRange: "^1.0.0"}},
		Entrypoints:  Entrypoints{Server: &ServerEntrypoint{Actions: []string{"ping"}}},
	}
	if _, err := reg.Install(ctx, base, admin); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.Install(ctx, consumer, admin); err != nil {
		t.Fatal(err)
	}

	expanded := base
	expanded.Version = "1.1.0"
	expanded.Permissions = []Permission{PermServerKV}
	if _, err := reg.Update(ctx, base.ID, expanded, admin); !errors.Is(err, ErrDependentActive) {
		t.Fatalf("expected ErrDependentActive when authority-expanding update would disable required base, got %v", err)
	}
	cur, err := reg.Get(base.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !cur.Enabled || cur.Version != "1.0.0" {
		t.Fatalf("base module state mutated on rejected update: %+v", cur)
	}
}
