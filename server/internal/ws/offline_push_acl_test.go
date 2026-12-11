package ws

import (
	"context"
	"crypto/sha256"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"hypercord/server/internal/store"
)

type recordedPush struct {
	token string
	title string
	body  string
	kind  string
}

type recordingPushSender struct {
	mu     sync.Mutex
	sent   []recordedPush
	notify chan struct{}
}

func newRecordingPushSender() *recordingPushSender {
	return &recordingPushSender{notify: make(chan struct{}, 32)}
}

func (r *recordingPushSender) Send(_ context.Context, fcmToken, title, body, kind string) error {
	r.mu.Lock()
	r.sent = append(r.sent, recordedPush{token: fcmToken, title: title, body: body, kind: kind})
	r.mu.Unlock()
	select {
	case r.notify <- struct{}{}:
	default:
	}
	return nil
}

func (r *recordingPushSender) snapshot() []recordedPush {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]recordedPush, len(r.sent))
	copy(out, r.sent)
	return out
}

func (r *recordingPushSender) waitCount(t *testing.T, want int) {
	t.Helper()
	deadline := time.After(3 * time.Second)
	for {
		if len(r.snapshot()) >= want {
			return
		}
		select {
		case <-r.notify:
		case <-deadline:
			t.Fatalf("timed out waiting for %d push deliveries; got %d", want, len(r.snapshot()))
		}
	}
}

func seedPushUser(t *testing.T, st *store.Store, userID, username, role, fcmToken string) {
	t.Helper()
	authPub := sha256.Sum256([]byte(userID + ":auth"))
	identPub := sha256.Sum256([]byte(userID + ":identity"))
	deviceID := "dev-" + userID
	err := st.CreateUserByAdmin(20, store.User{
		UserID:         userID,
		Username:       username,
		DisplayName:    username,
		Role:           role,
		KdfSalt:        "salt-" + userID,
		AuthPubkey:     authPub[:],
		IdentityPubkey: identPub[:],
		EncKeyBundle:   "{}",
		BundleVersion:  2,
		TotpSecret:     "JBSWY3DPEHPK3PXP",
		TotpVerified:   true,
		CreatedAt:      1,
	}, store.Device{
		DeviceID:   deviceID,
		UserID:     userID,
		DeviceName: "Android",
		CreatedAt:  1,
		LastSeenAt: 1,
	}, nil)
	if err != nil {
		t.Fatalf("CreateUserByAdmin(%s): %v", userID, err)
	}
	if fcmToken != "" {
		if err := st.UpsertPushToken(deviceID, userID, fcmToken, "android"); err != nil {
			t.Fatalf("UpsertPushToken(%s): %v", userID, err)
		}
	}
}

func TestNotifyOfflineMessageEnforcesDMExclusionAndMinimization(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()

	seedPushUser(t, st, "u-alice", "alice_secret_name", "member", "")
	seedPushUser(t, st, "u-bob", "bob", "member", "fcm-bob")
	seedPushUser(t, st, "u-admin", "charlie_admin", "admin", "fcm-admin")
	seedPushUser(t, st, "u-outsider", "dave", "member", "fcm-outsider")

	const dmID = "dm-private-42"
	if err := st.CreateChannelWithACL(store.Channel{
		ChannelID:    dmID,
		Name:         "Direct",
		Kind:         "dm",
		DMPeerKey:    "u-alice:u-bob",
		CreatedBy:    "u-alice",
		CreatedAt:    1,
		AllowedUsers: []string{"u-alice", "u-bob"},
	}); err != nil {
		t.Fatal(err)
	}

	ps := newRecordingPushSender()
	hub := NewHub(st, slog.Default())
	hub.SetPushSender(ps)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	hub.StartPushWorkers(ctx)
	defer hub.StopPushWorkers()

	hub.notifyOfflineMessage(ctx, "u-alice", dmID, false)
	ps.waitCount(t, 1)
	time.Sleep(30 * time.Millisecond)

	sent := ps.snapshot()
	if len(sent) != 1 {
		t.Fatalf("expected strictly 1 DM push (to u-bob only), got %#v", sent)
	}
	if sent[0].token != "fcm-bob" {
		t.Fatalf("unexpected DM push recipient token: got %q, want fcm-bob", sent[0].token)
	}
	if strings.Contains(sent[0].title+sent[0].body, "alice_secret_name") || strings.Contains(sent[0].title+sent[0].body, dmID) {
		t.Fatalf("DM push leaked sender or channel metadata: %#v", sent[0])
	}
	if sent[0].title != "HyperCord" || sent[0].body != "New message" {
		t.Fatalf("unexpected DM wake-up payload: %#v", sent[0])
	}
}

func TestNotifyOfflineMessageRestrictedTextAndFailClosedControls(t *testing.T) {
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()

	seedPushUser(t, st, "u-alice", "alice", "member", "")
	seedPushUser(t, st, "u-bob", "bob", "member", "fcm-bob")
	seedPushUser(t, st, "u-admin", "charlie", "admin", "fcm-admin")
	seedPushUser(t, st, "u-outsider", "dave", "member", "fcm-outsider")

	const textID = "team-secret"
	if err := st.CreateChannelWithACL(store.Channel{
		ChannelID:    textID,
		Name:         "Team Secret",
		Kind:         "text",
		CreatedBy:    "u-admin",
		CreatedAt:    1,
		AllowedUsers: []string{"u-alice", "u-bob"},
	}); err != nil {
		t.Fatal(err)
	}

	ps := newRecordingPushSender()
	hub := NewHub(st, slog.Default())
	hub.SetPushSender(ps)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	hub.StartPushWorkers(ctx)
	defer hub.StopPushWorkers()

	hub.notifyOfflineMessage(ctx, "u-alice", textID, false)
	ps.waitCount(t, 2)
	time.Sleep(30 * time.Millisecond)

	sent := ps.snapshot()
	if len(sent) != 2 {
		t.Fatalf("expected 2 pushes (allowed member + admin) on non-DM channel, got %#v", sent)
	}
	gotTokens := map[string]bool{}
	for _, item := range sent {
		gotTokens[item.token] = true
		if !strings.Contains(item.body, "alice") || !strings.Contains(item.body, "#"+textID) {
			t.Fatalf("non-DM push missing expected metadata: %#v", item)
		}
	}
	if !gotTokens["fcm-bob"] || !gotTokens["fcm-admin"] || gotTokens["fcm-outsider"] {
		t.Fatalf("restricted text ACL mismatch: gotTokens=%#v", gotTokens)
	}

	// Corrupt ACL JSON directly and verify fail-closed suppression.
	if _, err := st.DB.Exec(`UPDATE channels SET allowed_users = '{corrupt' WHERE channel_id = ?`, textID); err != nil {
		t.Fatal(err)
	}
	hub.notifyOfflineMessage(ctx, "u-alice", textID, false)
	hub.notifyOfflineMessage(ctx, "u-alice", "nonexistent-channel", false)

	// Verify DND and disabled user exclusions on a fresh open channel.
	const openID = "open-room"
	if err := st.CreateChannelWithACL(store.Channel{
		ChannelID: openID,
		Name:      "Open",
		Kind:      "text",
		CreatedBy: "u-admin",
		CreatedAt: 1,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserPresenceStatus("u-bob", "dnd"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET disabled = 1 WHERE user_id = 'u-admin'`); err != nil {
		t.Fatal(err)
	}
	hub.notifyOfflineMessage(ctx, "u-alice", openID, false)
	ps.waitCount(t, 3)
	time.Sleep(30 * time.Millisecond)

	finalSent := ps.snapshot()
	if len(finalSent) != 3 || finalSent[2].token != "fcm-outsider" {
		t.Fatalf("expected only active non-DND u-outsider to receive open-room push, got %#v", finalSent)
	}
}
