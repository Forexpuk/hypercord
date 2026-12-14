package modules

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type blockingWebhookSecretsStore struct {
	*memStore
	entered     chan struct{}
	release     chan struct{}
	enteredOnce sync.Once
}

func (s *blockingWebhookSecretsStore) GetModuleSecrets(moduleID string) (map[string]string, error) {
	s.enteredOnce.Do(func() { close(s.entered) })
	<-s.release
	return s.memStore.GetModuleSecrets(moduleID)
}

func TestInvokeActionRejectsReinstalledModuleBeforeWebhookDispatch(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}
	store := &blockingWebhookSecretsStore{
		memStore: newMemStore(),
		entered:  make(chan struct{}),
		release:  make(chan struct{}),
	}
	reg := NewRegistry(store, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}

	module := Manifest{
		ID:          "community.webhook-reinstall",
		Name:        "Webhook Reinstall",
		Version:     "1.0.0",
		Kind:        KindServer,
		APIVersion:  CoreAPIVersion,
		Permissions: []Permission{PermServerWebhook},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{
			Actions:    []string{"notify"},
			WebhookURL: "https://old.example.invalid/webhook",
		}},
	}
	if _, err := reg.Install(ctx, module, admin); err != nil {
		t.Fatalf("install original module: %v", err)
	}
	if err := store.memStore.SetModuleSecret(module.ID, "signing_key", "old-install-secret", admin.UserID, time.Now().Unix()); err != nil {
		t.Fatalf("set original module secret: %v", err)
	}

	var webhookCalls atomic.Int32
	reg.SetWebhookCaller(func(context.Context, string, map[string]any, map[string]string) (map[string]any, error) {
		webhookCalls.Add(1)
		return map[string]any{"ok": true}, nil
	})

	invokeResult := make(chan error, 1)
	go func() {
		_, err := reg.InvokeAction(ctx, module.ID, "notify", map[string]any{"message": "stale invocation"}, admin)
		invokeResult <- err
	}()

	select {
	case <-store.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("InvokeAction did not reach the controlled secret-store barrier")
	}

	var releaseOnce sync.Once
	releaseSecrets := func() { releaseOnce.Do(func() { close(store.release) }) }
	defer releaseSecrets()

	uninstallResult := make(chan error, 1)
	go func() { uninstallResult <- reg.Uninstall(ctx, module.ID, admin) }()
	select {
	case err := <-uninstallResult:
		if err != nil {
			t.Fatalf("uninstall original module while secret read is blocked: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("uninstall blocked behind webhook secret-store I/O")
	}

	replacement := module
	replacement.Version = "2.0.0"
	replacement.Entrypoints.Server.WebhookURL = "https://replacement.example.invalid/webhook"
	if _, err := reg.Install(ctx, replacement, admin); err != nil {
		t.Fatalf("reinstall same module ID: %v", err)
	}
	if err := store.memStore.SetModuleSecret(module.ID, "signing_key", "replacement-install-secret", admin.UserID, time.Now().Unix()); err != nil {
		t.Fatalf("set replacement module secret: %v", err)
	}

	releaseSecrets()
	select {
	case err := <-invokeResult:
		if !errors.Is(err, ErrModuleDisabled) {
			t.Fatalf("stale invocation error = %v, want ErrModuleDisabled after installation replacement", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("InvokeAction did not finish after releasing the secret-store barrier")
	}
	if got := webhookCalls.Load(); got != 0 {
		t.Fatalf("stale invocation dispatched %d webhook request(s) after same-ID reinstall", got)
	}
}
