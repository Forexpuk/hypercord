package modules

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
)

type failingSecretsStore struct {
	*memStore
	secretsErr error
}

func (s *failingSecretsStore) GetModuleSecrets(moduleID string) (map[string]string, error) {
	if s.secretsErr != nil {
		return nil, s.secretsErr
	}
	return s.memStore.GetModuleSecrets(moduleID)
}

func TestInvokeActionWebhookFailsClosedOnSecretStoreError(t *testing.T) {
	ctx := context.Background()
	admin := Actor{UserID: "u-admin", Role: "admin"}

	t.Run("secret_store_error_blocks_dispatch", func(t *testing.T) {
		st := &failingSecretsStore{
			memStore:   newMemStore(),
			secretsErr: errors.New("secret store unavailable"),
		}
		reg := NewRegistry(st, nil)
		if err := reg.Bootstrap(ctx); err != nil {
			t.Fatal(err)
		}

		var called atomic.Int32
		reg.SetWebhookCaller(func(ctx context.Context, rawURL string, body map[string]any, secrets map[string]string) (map[string]any, error) {
			called.Add(1)
			return map[string]any{"ok": true}, nil
		})

		mod := Manifest{
			ID:          "community.webhook-fail-closed",
			Name:        "Webhook Fail Closed",
			Version:     "1.0.0",
			Kind:        KindServer,
			APIVersion:  CoreAPIVersion,
			Permissions: []Permission{PermServerWebhook},
			Entrypoints: Entrypoints{
				Server: &ServerEntrypoint{
					Actions:    []string{"notify"},
					WebhookURL: "https://example.invalid/webhook",
				},
			},
		}
		if _, err := reg.Install(ctx, mod, admin); err != nil {
			t.Fatal(err)
		}

		if _, err := reg.InvokeAction(ctx, mod.ID, "notify", map[string]any{"k": "v"}, admin); err == nil {
			t.Fatal("expected InvokeAction to fail when GetModuleSecrets returns an error")
		}
		if called.Load() != 0 {
			t.Fatalf("webhookCaller was invoked %d times despite GetModuleSecrets failure", called.Load())
		}

		// Once persistence recovers, ordinary registry operations must resume.
		st.secretsErr = nil
		if _, err := reg.SetEnabled(ctx, mod.ID, false, admin); err != nil {
			t.Fatalf("disable after storage recovery: %v", err)
		}
		if _, err := reg.SetEnabled(ctx, mod.ID, true, admin); err != nil {
			t.Fatalf("enable after storage recovery: %v", err)
		}
		res, err := reg.InvokeAction(ctx, mod.ID, "notify", map[string]any{"k": "v"}, admin)
		if err != nil || res["ok"] != true || called.Load() != 1 {
			t.Fatalf("ordinary action after storage recovery: calls=%d, error=%v", called.Load(), err)
		}
	})

	t.Run("empty_secrets_without_error_preserves_unsigned_dispatch", func(t *testing.T) {
		st := &failingSecretsStore{memStore: newMemStore()}
		reg := NewRegistry(st, nil)
		if err := reg.Bootstrap(ctx); err != nil {
			t.Fatal(err)
		}

		var called atomic.Int32
		reg.SetWebhookCaller(func(ctx context.Context, rawURL string, body map[string]any, secrets map[string]string) (map[string]any, error) {
			called.Add(1)
			return map[string]any{"ok": true, "dispatched": true}, nil
		})

		mod := Manifest{
			ID:          "community.webhook-unsigned",
			Name:        "Webhook Unsigned",
			Version:     "1.0.0",
			Kind:        KindServer,
			APIVersion:  CoreAPIVersion,
			Permissions: []Permission{PermServerWebhook},
			Entrypoints: Entrypoints{
				Server: &ServerEntrypoint{
					Actions:    []string{"notify"},
					WebhookURL: "https://example.invalid/webhook",
				},
			},
		}
		if _, err := reg.Install(ctx, mod, admin); err != nil {
			t.Fatal(err)
		}

		res, err := reg.InvokeAction(ctx, mod.ID, "notify", map[string]any{"k": "v"}, admin)
		if err != nil {
			t.Fatalf("unexpected InvokeAction error: %v", err)
		}
		if called.Load() != 1 || res["dispatched"] != true {
			t.Fatalf("expected unsigned webhook dispatch once, called=%d res=%+v", called.Load(), res)
		}
	})
}
