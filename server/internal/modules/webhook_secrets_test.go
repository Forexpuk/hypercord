package modules

import (
	"context"
	"errors"
	"testing"
)

type failingWebhookSecretStore struct {
	*memStore
	err error
}

func (s *failingWebhookSecretStore) GetModuleSecrets(id string) (map[string]string, error) {
	if s.err != nil {
		return map[string]string{"webhook_secret": "partial fixture"}, s.err
	}
	return s.memStore.GetModuleSecrets(id)
}

func TestWebhookSecretReadFailure(t *testing.T) {
	ctx := context.Background()
	st := &failingWebhookSecretStore{memStore: newMemStore()}
	reg := NewRegistry(st, nil)
	if err := reg.Bootstrap(ctx); err != nil {
		t.Fatal(err)
	}
	admin := Actor{UserID: "fixture-admin", Role: "admin"}
	manifest := Manifest{ID: "community.hook-fixture", Name: "Hook fixture", Version: "1.0.0", Kind: KindServer, APIVersion: CoreAPIVersion,
		Permissions: []Permission{PermServerWebhook},
		Entrypoints: Entrypoints{Server: &ServerEntrypoint{Actions: []string{"notify"}, WebhookURL: "https://example.com/fixture"}}}
	if _, err := reg.Install(ctx, manifest, admin); err != nil {
		t.Fatal(err)
	}
	calls := 0
	var received map[string]string
	reg.SetWebhookCaller(func(_ context.Context, _ string, _ map[string]any, secrets map[string]string) (map[string]any, error) {
		calls++
		received = secrets
		return map[string]any{"delivered": true}, nil
	})
	if _, err := reg.InvokeAction(ctx, manifest.ID, "notify", nil, admin); err != nil || calls != 1 || len(received) != 0 {
		t.Fatalf("legitimate unsigned dispatch failed: calls=%d err=%v", calls, err)
	}
	st.err = errors.New("synthetic read failure")
	if _, err := reg.InvokeAction(ctx, manifest.ID, "notify", nil, admin); err == nil || calls != 1 {
		t.Fatalf("secret read failure did not prevent dispatch: calls=%d err=%v", calls, err)
	}
	st.err = nil
	if _, err := reg.SetSecret(manifest.ID, "webhook_secret", "fixture-value", admin); err != nil {
		t.Fatal(err)
	}
	if _, err := reg.InvokeAction(ctx, manifest.ID, "notify", nil, admin); err != nil || calls != 2 || received["webhook_secret"] != "fixture-value" {
		t.Fatalf("dispatch after recovery failed: calls=%d err=%v", calls, err)
	}
}
