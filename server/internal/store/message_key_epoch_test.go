package store

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestInsertMessageRequiresCurrentRoomKeyEpoch(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateUserAndDevice(
		User{UserID: "actor", Username: "actor", Role: "member", KdfSalt: "fixture", AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32), EncKeyBundle: "fixture", CreatedAt: 1},
		Device{DeviceID: "device", UserID: "actor", CreatedAt: 1, LastSeenAt: 1}, nil,
	); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession("active", "actor", "device", time.Now().Add(time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(
		`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (?, ?, ?, ?, ?)`,
		1, "actor", "sealed-room-key", "actor", int64(1),
	); err != nil {
		t.Fatal(err)
	}

	beforeRotation := Message{
		MessageID: "before-rotation", ChannelID: "general", SenderUserID: "actor", SenderDeviceID: "device",
		KeyEpoch: 1, Ciphertext: "epoch-one-ciphertext", Nonce: "epoch-one-nonce", CreatedAt: time.Now().Unix(),
	}
	firstSeq, inserted, err := st.InsertMessageForSession(beforeRotation, "active")
	if err != nil || !inserted || firstSeq <= 0 {
		t.Fatalf("initial epoch message: seq=%d inserted=%t err=%v", firstSeq, inserted, err)
	}
	if _, err := st.DB.Exec(
		`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (?, ?, ?, ?, ?)`,
		2, "actor", "sealed-room-key-two", "actor", time.Now().Unix(),
	); err != nil {
		t.Fatal(err)
	}

	stale := Message{
		MessageID: "stale-after-rotation", ChannelID: "general", SenderUserID: "actor", SenderDeviceID: "device",
		KeyEpoch: 1, Ciphertext: "stale-ciphertext", Nonce: "stale-nonce", CreatedAt: time.Now().Unix(),
	}
	if _, inserted, err := st.InsertMessageForSession(stale, "active"); inserted || !errors.Is(err, ErrRoomKeyEpochMismatch) {
		t.Fatalf("stale epoch write: inserted=%t err=%v, want ErrRoomKeyEpochMismatch", inserted, err)
	}
	if _, err := st.GetMessageByID(stale.MessageID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("stale message was persisted: err=%v", err)
	}

	current := stale
	current.MessageID = "current-after-rotation"
	current.KeyEpoch = 2
	if _, inserted, err := st.InsertMessageForSession(current, "active"); err != nil || !inserted {
		t.Fatalf("current epoch write: inserted=%t err=%v", inserted, err)
	}

	// A retry for an already committed message remains idempotent even after
	// the room advances; it must not be reclassified as a new stale write.
	if seq, inserted, err := st.InsertMessageForSession(beforeRotation, "active"); err != nil || inserted || seq != firstSeq {
		t.Fatalf("exact pre-rotation retry: seq=%d inserted=%t err=%v", seq, inserted, err)
	}
	conflictingRetry := beforeRotation
	conflictingRetry.Ciphertext = "substituted-ciphertext"
	if _, inserted, err := st.InsertMessageForSession(conflictingRetry, "active"); inserted || !errors.Is(err, ErrConflict) {
		t.Fatalf("conflicting pre-rotation retry: inserted=%t err=%v, want ErrConflict", inserted, err)
	}
}

func TestInsertSystemCallEndedRequiresCurrentRoomKeyEpoch(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	for _, id := range []string{"actor", "peer"} {
		if err := st.CreateUserAndDevice(
			User{UserID: id, Username: id, Role: "member", KdfSalt: "fixture", AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32), EncKeyBundle: "fixture", CreatedAt: 1},
			Device{DeviceID: id + "-device", UserID: id, CreatedAt: 1, LastSeenAt: 1}, nil,
		); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.CreateSession("active", "actor", "actor-device", time.Now().Add(time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	dm, err := st.GetOrCreateDMChannel("actor", "peer")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(
		`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (?, ?, ?, ?, ?)`,
		1, "actor", "sealed-room-key-1", "actor", time.Now().Unix(),
	); err != nil {
		t.Fatal(err)
	}
	first := Message{
		MessageID: "call-ended-epoch-one", ChannelID: dm.ChannelID, SenderDeviceID: "actor-device",
		KeyEpoch: 1, Ciphertext: "call-ended-epoch-one-ciphertext", Nonce: "call-ended-epoch-one-nonce",
		SystemType: "call_ended", CreatedAt: time.Now().Unix(),
	}
	firstSeq, inserted, err := st.InsertSystemMessageForSession("actor", "active", first)
	if err != nil || !inserted || firstSeq <= 0 {
		t.Fatalf("initial call-ended message: seq=%d inserted=%t err=%v", firstSeq, inserted, err)
	}
	if _, err := st.DB.Exec(
		`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (?, ?, ?, ?, ?)`,
		2, "actor", "sealed-room-key-2", "actor", time.Now().Unix(),
	); err != nil {
		t.Fatal(err)
	}
	stale := first
	stale.MessageID = "call-ended-stale-epoch"
	stale.Ciphertext = "stale-call-ended-ciphertext"
	stale.Nonce = "stale-call-ended-nonce"
	if _, inserted, err := st.InsertSystemMessageForSession("actor", "active", stale); inserted || !errors.Is(err, ErrRoomKeyEpochMismatch) {
		t.Fatalf("stale call-ended message: inserted=%t err=%v, want ErrRoomKeyEpochMismatch", inserted, err)
	}
	if _, err := st.GetMessageByID(stale.MessageID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("stale call-ended message was persisted: %v", err)
	}
	if seq, inserted, err := st.InsertSystemMessageForSession("actor", "active", first); err != nil || inserted || seq != firstSeq {
		t.Fatalf("exact pre-rotation call-ended retry: seq=%d inserted=%t err=%v", seq, inserted, err)
	}
	current := stale
	current.MessageID = "call-ended-current-epoch"
	current.KeyEpoch = 2
	if _, inserted, err := st.InsertSystemMessageForSession("actor", "active", current); err != nil || !inserted {
		t.Fatalf("current-epoch call-ended message: inserted=%t err=%v", inserted, err)
	}
}

func TestMCPRoomKeyEpochIndexSupportsMaxEpochQuery(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	rows, err := st.DB.Query(`EXPLAIN QUERY PLAN SELECT COALESCE(MAX(epoch), 0) FROM mcp_key_room_keys`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var details []string
	for rows.Next() {
		var id, parent, unused int
		var detail string
		if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
			t.Fatal(err)
		}
		details = append(details, detail)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(strings.Join(details, "\n"), "idx_mcp_key_room_keys_epoch") {
		t.Fatalf("MCP maximum epoch query does not use the covering index: %v", details)
	}
}
