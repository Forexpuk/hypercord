package ws

import (
	"encoding/json"
	"io"
	"log/slog"
	"testing"

	"hypercord/server/internal/store"
)

func TestLiveClientAccessFailsClosedOnMissingStoreUserOrRevokedDevice(t *testing.T) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	t.Run("nil store fails closed", func(t *testing.T) {
		hub := NewHub(nil, log)
		c := &Client{UserID: "u-cached", DeviceID: "d-cached", Role: "admin", Active: true}
		role, perms, active := hub.liveClientAccess(c)
		if active || role != "" || perms != (store.UserPermissions{}) {
			t.Fatalf("expected fail-closed on nil store, got role=%q perms=%+v active=%t", role, perms, active)
		}
	})

	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	alice := store.User{
		UserID:         "11111111-1111-4111-8111-111111111111",
		Username:       "alice",
		Role:           "member",
		Permissions:    store.DefaultUserPermissions("member"),
		KdfSalt:        "salt-alice",
		AuthPubkey:     make([]byte, 32),
		IdentityPubkey: make([]byte, 32),
		BundleVersion:  2,
		EncKeyBundle:   "{}",
	}
	bob := store.User{
		UserID:         "22222222-2222-4222-8222-222222222222",
		Username:       "bob",
		Role:           "member",
		Permissions:    store.DefaultUserPermissions("member"),
		KdfSalt:        "salt-bob",
		AuthPubkey:     make([]byte, 32),
		IdentityPubkey: make([]byte, 32),
		BundleVersion:  2,
		EncKeyBundle:   "{}",
	}
	if err := st.CreateUserByAdmin(10, alice, store.Device{
		DeviceID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
		UserID:   alice.UserID,
	}, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateUserByAdmin(10, bob, store.Device{
		DeviceID: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
		UserID:   bob.UserID,
	}, nil); err != nil {
		t.Fatal(err)
	}

	hub := NewHub(st, log)

	t.Run("active user and owned active device succeed", func(t *testing.T) {
		c := &Client{UserID: alice.UserID, DeviceID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", Role: "member", Active: true}
		role, perms, active := hub.liveClientAccess(c)
		if !active || role != "member" || !perms.CanTriggerFX {
			t.Fatalf("expected active access for valid user/device, got role=%q perms=%+v active=%t", role, perms, active)
		}
	})

	t.Run("unknown or deleted user with cached admin role fails closed", func(t *testing.T) {
		c := &Client{UserID: "missing-user-id", DeviceID: "missing-device-id", Role: "admin", Active: true}
		if role, _, active := hub.liveClientAccess(c); active || role != "" {
			t.Fatalf("expected fail-closed for missing user, got role=%q active=%t", role, active)
		}
	})

	t.Run("device owned by another user fails closed", func(t *testing.T) {
		c := &Client{UserID: alice.UserID, DeviceID: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", Role: "member", Active: true}
		if role, _, active := hub.liveClientAccess(c); active || role != "" {
			t.Fatalf("expected fail-closed on cross-user device mismatch, got role=%q active=%t", role, active)
		}
	})

	// Verify that the exact same supported event reaches a persisted, authorized
	// observer before the sender's authority is withdrawn.
	fxEvent := Envelope{Type: "fx.trigger", Payload: json.RawMessage(`{"channel_id":"general","effect":"pee"}`)}
	assertDelivery := func(t *testing.T, sender, observer *Client) {
		t.Helper()
		hub.handleMessage(sender, fxEvent)
		env := readHubTestEnvelope(t, observer.Send)
		var payload struct {
			From    string `json:"from_user_id"`
			Channel string `json:"channel_id"`
			Effect  string `json:"effect"`
		}
		if err := json.Unmarshal(env.Payload, &payload); err != nil || env.Type != "fx.trigger" || payload.From != sender.UserID || payload.Channel != "general" || payload.Effect != "pee" {
			t.Fatalf("unexpected positive-control event: %+v, error: %v", env, err)
		}
		if len(observer.Send) != 0 {
			t.Fatal("duplicate positive-control event")
		}
	}
	t.Run("revoked device fails closed and blocks fx.trigger", func(t *testing.T) {
		observer := &Client{UserID: bob.UserID, DeviceID: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", Role: "member", Active: true, Send: make(chan outboundFrame, 4)}
		revoked := &Client{UserID: alice.UserID, DeviceID: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", Role: "member", Active: true, Send: make(chan outboundFrame, 4)}
		hub.mu.Lock()
		hub.clients[observer.DeviceID] = observer
		hub.clients[revoked.DeviceID] = revoked
		hub.mu.Unlock()

		assertDelivery(t, revoked, observer)
		if err := st.RevokeDevice(alice.UserID, revoked.DeviceID); err != nil {
			t.Fatal(err)
		}
		if role, _, active := hub.liveClientAccess(revoked); active || role != "" {
			t.Fatalf("expected fail-closed after device revocation, got role=%q active=%t", role, active)
		}
		hub.handleMessage(revoked, fxEvent)
		if len(observer.Send) != 0 {
			t.Fatalf("expected 0 broadcasts from revoked device, got %d", len(observer.Send))
		}
	})

	t.Run("disabled user fails closed and blocks fx.trigger", func(t *testing.T) {
		if err := st.UpsertDevice(store.Device{DeviceID: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", UserID: alice.UserID}); err != nil {
			t.Fatal(err)
		}
		observer := &Client{UserID: alice.UserID, DeviceID: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", Role: "member", Active: true, Send: make(chan outboundFrame, 4)}
		disabledClient := &Client{UserID: bob.UserID, DeviceID: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", Role: "admin", Active: true, Send: make(chan outboundFrame, 4)}
		hub.mu.Lock()
		hub.clients[observer.DeviceID] = observer
		hub.clients[disabledClient.DeviceID] = disabledClient
		hub.mu.Unlock()

		assertDelivery(t, disabledClient, observer)
		if _, err := st.DB.Exec(`UPDATE users SET disabled = 1 WHERE user_id = ?`, bob.UserID); err != nil {
			t.Fatal(err)
		}
		if role, _, active := hub.liveClientAccess(disabledClient); active || role != "" {
			t.Fatalf("expected fail-closed after disable, got role=%q active=%t", role, active)
		}
		hub.handleMessage(disabledClient, fxEvent)
		if len(observer.Send) != 0 {
			t.Fatalf("expected 0 broadcasts from disabled user, got %d", len(observer.Send))
		}
	})
}

// A valid persisted principal is the positive control. Invalid input and an
// unavailable store must never return residual authority.
func TestLiveClientAccessInputAndStoreFailure(t *testing.T) {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedWSTestPrincipal(t, st, "live-access-user", "live-access-user", "member", "live-access-device")
	hub := NewHub(st, log)
	valid := &Client{UserID: "live-access-user", DeviceID: "live-access-device", Role: "member", Active: true}
	if role, _, active := hub.liveClientAccess(valid); !active || role != "member" {
		t.Fatalf("positive control rejected: role=%q active=%t", role, active)
	}
	assertDenied := func(t *testing.T, c *Client) {
		t.Helper()
		role, perms, active := hub.liveClientAccess(c)
		if active || role != "" || perms != (store.UserPermissions{}) {
			t.Fatal("invalid or unavailable principal returned authority")
		}
	}
	t.Run("nil client", func(t *testing.T) { assertDenied(t, nil) })
	t.Run("empty principal", func(t *testing.T) { assertDenied(t, &Client{DeviceID: valid.DeviceID, Role: "member", Active: true}) })
	t.Run("missing persisted device", func(t *testing.T) {
		assertDenied(t, &Client{UserID: valid.UserID, DeviceID: "missing-device", Role: "member", Active: true})
	})
	t.Run("closed database", func(t *testing.T) {
		if err := st.Close(); err != nil {
			t.Fatal(err)
		}
		assertDenied(t, valid)
	})
}
