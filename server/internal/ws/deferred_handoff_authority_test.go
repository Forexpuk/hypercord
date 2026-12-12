package ws

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"hypercord/server/internal/store"
)

type deferredRecordedPush struct {
	token string
	title string
	body  string
	kind  string
}

type mockDeferredPushSender struct {
	mu     sync.Mutex
	sent   []deferredRecordedPush
	err    error
	onSend func()
	wg     *sync.WaitGroup
	count  int
}

func (m *mockDeferredPushSender) Send(_ context.Context, token, title, body, kind string) error {
	m.mu.Lock()
	m.sent = append(m.sent, deferredRecordedPush{token: token, title: title, body: body, kind: kind})
	m.count++
	err := m.err
	onSend := m.onSend
	wg := m.wg
	m.mu.Unlock()
	if onSend != nil {
		onSend()
	}
	if wg != nil {
		wg.Done()
	}
	return err
}

func (m *mockDeferredPushSender) snapshot() []deferredRecordedPush {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]deferredRecordedPush, len(m.sent))
	copy(out, m.sent)
	return out
}

func setupDeferredAuthorityFixture(t *testing.T) (*store.Store, *Hub, *mockDeferredPushSender, store.User, store.User) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	sender := store.User{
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
	recipient := store.User{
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
	for _, tc := range []struct {
		u   store.User
		dev string
	}{
		{sender, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"},
		{recipient, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"},
	} {
		if err := st.CreateUserByAdmin(10, tc.u, store.Device{
			DeviceID: tc.dev,
			UserID:   tc.u.UserID,
		}, nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.UpsertPushToken("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", recipient.UserID, "fcm-tok-v1", "android"); err != nil {
		t.Fatal(err)
	}

	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	hub := NewHub(st, log)
	ps := &mockDeferredPushSender{}
	hub.SetPushSender(ps)
	// Initialize pushCtx synchronously so jobs wait in pushQueue before StartPushWorkers drains them.
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(func() {
		cancel()
		hub.StopPushWorkers()
	})
	hub.mu.Lock()
	hub.pushCtx = ctx
	hub.pushCancel = cancel
	hub.mu.Unlock()
	return st, hub, ps, sender, recipient
}

func drainQueuedPushJobs(t *testing.T, hub *Hub) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	for {
		select {
		case job := <-hub.pushQueue:
			if job != nil {
				job(ctx)
			}
		default:
			return
		}
	}
}

func TestDeferredPushHandoffRevalidatesAuthorityAndTokenGeneration(t *testing.T) {
	t.Run("positive message and call push delivery", func(t *testing.T) {
		st, hub, ps, sender, recipient := setupDeferredAuthorityFixture(t)
		if err := st.CreateChannelWithACL(store.Channel{
			ChannelID:    "chan-ok",
			Name:         "chan-ok",
			CreatedBy:    sender.UserID,
			CreatedAt:    1,
			AllowedUsers: []string{sender.UserID, recipient.UserID},
		}); err != nil {
			t.Fatal(err)
		}
		hub.notifyOfflineMessage(context.Background(), sender.UserID, "chan-ok", false)
		hub.notifyOfflineCallFromDevice(context.Background(), sender.UserID, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", recipient.UserID, "call-ok")
		drainQueuedPushJobs(t, hub)

		got := ps.snapshot()
		if len(got) != 2 {
			t.Fatalf("expected 2 pushes delivered, got %d (%+v)", len(got), got)
		}
	})

	t.Run("revoked recipient device after enqueue suppresses delivery", func(t *testing.T) {
		st, hub, ps, sender, recipient := setupDeferredAuthorityFixture(t)
		hub.notifyOfflineMessage(context.Background(), sender.UserID, "general", false)
		if err := st.RevokeDevice(recipient.UserID, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"); err != nil {
			t.Fatal(err)
		}
		drainQueuedPushJobs(t, hub)
		if got := ps.snapshot(); len(got) != 0 {
			t.Fatalf("expected 0 pushes after device revocation, got %+v", got)
		}
	})

	t.Run("rotated FCM token after enqueue suppresses stale delivery", func(t *testing.T) {
		st, hub, ps, sender, recipient := setupDeferredAuthorityFixture(t)
		hub.notifyOfflineMessage(context.Background(), sender.UserID, "general", false)
		if err := st.UpsertPushToken("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", recipient.UserID, "fcm-tok-v2", "android"); err != nil {
			t.Fatal(err)
		}
		drainQueuedPushJobs(t, hub)
		if got := ps.snapshot(); len(got) != 0 {
			t.Fatalf("expected 0 pushes after token rotation, got %+v", got)
		}
	})

	t.Run("revoked channel ACL after enqueue suppresses message push", func(t *testing.T) {
		st, hub, ps, sender, recipient := setupDeferredAuthorityFixture(t)
		if err := st.CreateChannelWithACL(store.Channel{
			ChannelID:    "chan-priv",
			Name:         "chan-priv",
			CreatedBy:    sender.UserID,
			CreatedAt:    1,
			AllowedUsers: []string{sender.UserID, recipient.UserID},
		}); err != nil {
			t.Fatal(err)
		}
		hub.notifyOfflineMessage(context.Background(), sender.UserID, "chan-priv", false)
		if err := st.UpdateChannel("chan-priv", "chan-priv", []string{sender.UserID}); err != nil {
			t.Fatal(err)
		}
		drainQueuedPushJobs(t, hub)
		if got := ps.snapshot(); len(got) != 0 {
			t.Fatalf("expected 0 pushes after channel ACL removal, got %+v", got)
		}
	})

	t.Run("canceled call after enqueue suppresses offline call push", func(t *testing.T) {
		_, hub, ps, sender, recipient := setupDeferredAuthorityFixture(t)
		hub.notifyOfflineCallFromDevice(context.Background(), sender.UserID, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", recipient.UserID, "call-cancel")
		hub.cancelPendingSignal(recipient.UserID, "call-cancel", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
		drainQueuedPushJobs(t, hub)
		if got := ps.snapshot(); len(got) != 0 {
			t.Fatalf("expected 0 call pushes after cancel, got %+v", got)
		}
	})

	t.Run("UNREGISTERED error deletes only exact token generation", func(t *testing.T) {
		st, hub, ps, sender, recipient := setupDeferredAuthorityFixture(t)
		ps.err = errors.New("UNREGISTERED")
		ps.onSend = func() {
			// Simulate concurrent token rotation while provider Send() for stale fcm-tok-v1 is in flight.
			if err := st.UpsertPushToken("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", recipient.UserID, "fcm-tok-v2", "android"); err != nil {
				t.Errorf("rotate token in flight: %v", err)
			}
		}
		hub.notifyOfflineMessage(context.Background(), sender.UserID, "general", false)
		drainQueuedPushJobs(t, hub)
		if got := ps.snapshot(); len(got) != 1 || got[0].token != "fcm-tok-v1" {
			t.Fatalf("expected 1 send attempt for fcm-tok-v1, got %+v", got)
		}
		after, err := st.ListPushTokens()
		if err != nil || len(after) != 1 || after[0].FCMToken != "fcm-tok-v2" {
			t.Fatalf("newer registration was wrongly deleted: %+v err=%v", after, err)
		}
	})
}

func registerLiveTestClient(hub *Hub, userID, deviceID string) *Client {
	c := &Client{UserID: userID, DeviceID: deviceID, Send: make(chan outboundFrame, 4)}
	hub.mu.Lock()
	hub.clients[deviceID] = c
	hub.mu.Unlock()
	return c
}

func TestDeliverPendingSignalsRevalidatesSenderAuthority(t *testing.T) {
	t.Run("active sender user and device still delivers after sender disconnect", func(t *testing.T) {
		_, hub, _, sender, recipient := setupDeferredAuthorityFixture(t)
		ok := hub.queuePendingSignal(recipient.UserID, "call-1", map[string]any{
			"from_user_id":   sender.UserID,
			"from_device_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
			"call_id":        "call-1",
			"seq":            int64(1),
			"blob":           "cipher",
			"nonce":          "nonce",
		})
		if !ok {
			t.Fatal("failed to queue pending signal")
		}
		c := registerLiveTestClient(hub, recipient.UserID, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
		hub.deliverPendingSignals(c)
		if len(c.Send) != 1 {
			t.Fatalf("expected 1 delivered signal, got %d", len(c.Send))
		}
		var env Envelope
		if err := json.Unmarshal((<-c.Send).payload, &env); err != nil || env.Type != "signal" {
			t.Fatalf("unexpected delivered envelope: err=%v env=%+v", err, env)
		}
	})

	t.Run("revoked sender device blocks queued signal delivery", func(t *testing.T) {
		st, hub, _, sender, recipient := setupDeferredAuthorityFixture(t)
		ok := hub.queuePendingSignal(recipient.UserID, "call-2", map[string]any{
			"from_user_id":   sender.UserID,
			"from_device_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
			"call_id":        "call-2",
			"seq":            int64(1),
			"blob":           "cipher",
			"nonce":          "nonce",
		})
		if !ok {
			t.Fatal("failed to queue pending signal")
		}
		if err := st.RevokeDevice(sender.UserID, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"); err != nil {
			t.Fatal(err)
		}
		c := registerLiveTestClient(hub, recipient.UserID, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
		hub.deliverPendingSignals(c)
		if len(c.Send) != 0 {
			t.Fatalf("expected 0 signals when sender device revoked, got %d", len(c.Send))
		}
	})

	t.Run("disabled sender user blocks queued signal delivery", func(t *testing.T) {
		st, hub, _, sender, recipient := setupDeferredAuthorityFixture(t)
		ok := hub.queuePendingSignal(recipient.UserID, "call-3", map[string]any{
			"from_user_id":   sender.UserID,
			"from_device_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
			"call_id":        "call-3",
			"seq":            int64(1),
			"blob":           "cipher",
			"nonce":          "nonce",
		})
		if !ok {
			t.Fatal("failed to queue pending signal")
		}
		if _, err := st.DB.Exec(`UPDATE users SET disabled = 1 WHERE user_id = ?`, sender.UserID); err != nil {
			t.Fatal(err)
		}
		c := registerLiveTestClient(hub, recipient.UserID, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
		hub.deliverPendingSignals(c)
		if len(c.Send) != 0 {
			t.Fatalf("expected 0 signals when sender user disabled, got %d", len(c.Send))
		}
	})
}
