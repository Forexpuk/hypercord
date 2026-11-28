package store

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestOpenMigratesExistingDatabaseForTOTPReplayProtection(t *testing.T) {
	dataDir := t.TempDir()
	dbPath := filepath.Join(dataDir, "hypercord.db")
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`CREATE TABLE users (
		user_id TEXT PRIMARY KEY,
		username TEXT UNIQUE NOT NULL,
		role TEXT NOT NULL,
		kdf_salt TEXT NOT NULL,
		auth_pubkey BLOB NOT NULL,
		identity_pubkey BLOB NOT NULL,
		enc_key_bundle TEXT NOT NULL,
		sync_key TEXT NOT NULL DEFAULT '',
		totp_secret TEXT NOT NULL DEFAULT '',
		totp_verified INTEGER NOT NULL DEFAULT 0,
		status_text TEXT NOT NULL DEFAULT '',
		status_color TEXT NOT NULL DEFAULT '#5865F2',
		created_at INTEGER NOT NULL,
		disabled INTEGER NOT NULL DEFAULT 0
	)`)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := Open(dataDir)
	if err != nil {
		t.Fatalf("open/migrate existing database: %v", err)
	}
	defer st.Close()

	var columnCount int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('users') WHERE name = 'totp_last_step'`).Scan(&columnCount); err != nil {
		t.Fatal(err)
	}
	if columnCount != 1 {
		t.Fatalf("totp_last_step column count = %d, want 1", columnCount)
	}
}

func TestConsumeTOTPStepRejectsReplayAndConcurrentReuse(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateUserAndDevice(User{
		UserID:         "totp-user",
		Username:       "totp-user",
		Role:           "admin",
		KdfSalt:        "salt",
		AuthPubkey:     make([]byte, 32),
		IdentityPubkey: make([]byte, 32),
		EncKeyBundle:   "bundle",
		CreatedAt:      1,
	}, Device{
		DeviceID:   "totp-device",
		UserID:     "totp-user",
		DeviceName: "test",
		CreatedAt:  1,
		LastSeenAt: 1,
	}, nil); err != nil {
		t.Fatal(err)
	}
	if err := st.ConsumeTOTPStep("totp-user", 123456); err != nil {
		t.Fatalf("first TOTP step should be consumed: %v", err)
	}
	if err := st.ConsumeTOTPStep("totp-user", 123456); err != ErrConflict {
		t.Fatalf("replayed TOTP step should return ErrConflict, got %v", err)
	}
	if err := st.ConsumeTOTPStep("totp-user", 123455); err != ErrConflict {
		t.Fatalf("older TOTP step should return ErrConflict, got %v", err)
	}
	if err := st.ConsumeTOTPStep("totp-user", 123457); err != nil {
		t.Fatalf("next TOTP step should be accepted: %v", err)
	}
}

func TestExpiredBlobsDoNotCountTowardQuotaOrAppearInLists(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	now := int64(1_000)
	expiredAt := now - 1
	liveAt := now + 100
	expiredID := "expired-blob"
	liveID := "live-blob"
	if err := st.CreateBlob(Blob{BlobID: expiredID, UploaderUserID: "uploader", Size: 90, Status: "complete", ChunkCount: 1, CreatedAt: 1, ExpiresAt: &expiredAt}); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateBlob(Blob{BlobID: liveID, UploaderUserID: "uploader", Size: 10, Status: "complete", ChunkCount: 1, CreatedAt: 2, ExpiresAt: &liveAt}); err != nil {
		t.Fatal(err)
	}

	used, err := st.TotalBlobBytesAt(now)
	if err != nil || used != 10 {
		t.Fatalf("active blob usage = %d, err=%v; want 10", used, err)
	}
	listed, err := st.ListCompleteBlobsAt(now)
	if err != nil || len(listed) != 1 || listed[0].BlobID != liveID {
		t.Fatalf("admin file list = %#v, err=%v; want only live blob", listed, err)
	}
	listed, err = st.ListCompleteBlobsForUserAt("uploader", now)
	if err != nil || len(listed) != 1 || listed[0].BlobID != liveID {
		t.Fatalf("uploader file list = %#v, err=%v; want only live blob", listed, err)
	}

	reservedID := "new-blob"
	if err := st.CreateBlobWithinQuota(Blob{BlobID: reservedID, UploaderUserID: "uploader", Size: 10, Status: "uploading", ChunkCount: 1, CreatedAt: now, ExpiresAt: &liveAt}, 10); err != nil {
		t.Fatalf("expired reservation incorrectly consumed quota: %v", err)
	}
}

func TestCleanupExpiredIsTransactionalAndReturnsRemovedBlobIDs(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	now := int64(2_000)
	expiredAt := now - 1
	liveAt := now + 1
	if err := st.CreateBlob(Blob{BlobID: "expired-blob", UploaderUserID: "uploader", Size: 10, Status: "uploading", ChunkCount: 1, CreatedAt: 1, ExpiresAt: &expiredAt}); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateBlob(Blob{BlobID: "live-blob", UploaderUserID: "uploader", Size: 20, Status: "complete", ChunkCount: 1, CreatedAt: 2, ExpiresAt: &liveAt}); err != nil {
		t.Fatal(err)
	}

	removed, err := st.CleanupExpired(now)
	if err != nil {
		t.Fatal(err)
	}
	if len(removed) != 1 || removed[0] != "expired-blob" {
		t.Fatalf("cleanup returned %v, want only expired-blob", removed)
	}
	if _, err := st.GetBlob("expired-blob"); err != ErrNotFound {
		t.Fatalf("expired blob still exists after cleanup: %v", err)
	}
	if _, err := st.GetBlob("live-blob"); err != nil {
		t.Fatalf("live blob was deleted: %v", err)
	}
}

func TestRecoverInterruptedBlobCompletionsRestoresRetryableUploads(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateBlob(Blob{BlobID: "interrupted", UploaderUserID: "uploader", Size: 10, Status: "completing", ChunkCount: 1, CreatedAt: 1}); err != nil {
		t.Fatal(err)
	}
	recovered, err := st.RecoverInterruptedBlobCompletions()
	if err != nil || recovered != 1 {
		t.Fatalf("recovered count = %d, err=%v; want 1", recovered, err)
	}
	blob, err := st.GetBlob("interrupted")
	if err != nil || blob.Status != "uploading" {
		t.Fatalf("interrupted upload state = %q, err=%v; want uploading", blob.Status, err)
	}
}

func TestCreateBlobWithinLimitsBoundsFileCountAndActiveUploads(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	makeBlob := func(id, user, status string) Blob {
		expiresAt := time.Now().Add(time.Hour).Unix()
		return Blob{BlobID: id, UploaderUserID: user, Size: 1, Status: status, ChunkCount: 1, CreatedAt: time.Now().Unix(), ExpiresAt: &expiresAt}
	}
	if err := st.CreateBlobWithinLimits(makeBlob("one", "alice", "uploading"), 100, 2, 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateBlobWithinLimits(makeBlob("two", "bob", "uploading"), 100, 2, 1, 1); !errors.Is(err, ErrUploadLimitReached) {
		t.Fatalf("global active-upload limit error = %v, want ErrUploadLimitReached", err)
	}
	if _, err := st.DB.Exec(`UPDATE blobs SET status = 'complete' WHERE blob_id = 'one'`); err != nil {
		t.Fatal(err)
	}
	if err := st.CreateBlobWithinLimits(makeBlob("two", "alice", "uploading"), 100, 2, 1, 1); err != nil {
		t.Fatalf("second file within per-user total cap failed: %v", err)
	}
	if err := st.CreateBlobWithinLimits(makeBlob("three", "alice", "uploading"), 100, 2, 1, 1); !errors.Is(err, ErrUploadLimitReached) {
		t.Fatalf("per-user file count error = %v, want ErrUploadLimitReached", err)
	}
}

func TestInsertMessageExactRetryIsIdempotent(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	message := Message{
		MessageID: "retry-message-1", ChannelID: "general",
		SenderUserID: "user-1", SenderDeviceID: "device-1",
		KeyEpoch: 3, Ciphertext: "ciphertext", Nonce: "nonce", CreatedAt: 100,
	}
	firstSeq, inserted, err := st.InsertMessageForUser(message, "member")
	if err != nil || !inserted || firstSeq <= 0 {
		t.Fatalf("first insert = (%d, %v, %v), want inserted durable message", firstSeq, inserted, err)
	}

	// CreatedAt is assigned by the server on each attempt; all immutable
	// client-supplied fields must match for a retry to be idempotent.
	message.CreatedAt = 200
	secondSeq, inserted, err := st.InsertMessageForUser(message, "member")
	if err != nil || inserted || secondSeq != firstSeq {
		t.Fatalf("exact retry = (%d, %v, %v), want original seq and inserted=false", secondSeq, inserted, err)
	}

	var count int
	if err := st.DB.QueryRow(`SELECT COUNT(*) FROM messages WHERE message_id = ?`, message.MessageID).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("durable copies for retried message = %d, want 1", count)
	}
}

func TestInsertMessageRejectsMessageIDReuseWithDifferentPayloadOrOwner(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	original := Message{
		MessageID: "retry-message-2", ChannelID: "general",
		SenderUserID: "user-1", SenderDeviceID: "device-1",
		KeyEpoch: 3, Ciphertext: "ciphertext", Nonce: "nonce", CreatedAt: 100,
	}
	if _, inserted, err := st.InsertMessageForUser(original, "member"); err != nil || !inserted {
		t.Fatalf("original insert = (inserted=%v, err=%v)", inserted, err)
	}

	for _, changed := range []Message{
		{MessageID: original.MessageID, ChannelID: original.ChannelID, SenderUserID: original.SenderUserID, SenderDeviceID: original.SenderDeviceID, KeyEpoch: original.KeyEpoch, Ciphertext: "different-ciphertext", Nonce: original.Nonce, CreatedAt: 200},
		{MessageID: original.MessageID, ChannelID: original.ChannelID, SenderUserID: "other-user", SenderDeviceID: "other-device", KeyEpoch: original.KeyEpoch, Ciphertext: original.Ciphertext, Nonce: original.Nonce, CreatedAt: 200},
	} {
		if _, inserted, err := st.InsertMessageForUser(changed, "member"); !errors.Is(err, ErrConflict) || inserted {
			t.Fatalf("message ID reuse should conflict, got inserted=%v err=%v", inserted, err)
		}
	}
}

func TestInsertMessageReportsAmbiguousStorageFailureWhenNoCommitCanBeResolved(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := st.DB.Exec(`CREATE TRIGGER reject_message_insert BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'forced storage failure'); END`); err != nil {
		t.Fatal(err)
	}
	message := Message{MessageID: "retry-message-3", ChannelID: "general", SenderUserID: "user-1", SenderDeviceID: "device-1", KeyEpoch: 1, Ciphertext: "ciphertext", Nonce: "nonce", CreatedAt: 100}
	if _, inserted, err := st.InsertMessageForUser(message, "member"); err == nil || inserted {
		t.Fatalf("forced storage failure = inserted=%v err=%v, want failure", inserted, err)
	}
}

func TestChannelAccessListAndMessageSyncFailClosed(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	for _, user := range []struct {
		id   string
		role string
	}{
		{id: "acl-alice", role: "member"},
		{id: "acl-bob", role: "member"},
		{id: "acl-admin", role: "admin"},
	} {
		if err := st.CreateUserAndDevice(User{
			UserID:         user.id,
			Username:       user.id,
			Role:           user.role,
			KdfSalt:        "test-salt",
			AuthPubkey:     make([]byte, 32),
			IdentityPubkey: make([]byte, 32),
			EncKeyBundle:   "test-bundle",
			CreatedAt:      1,
		}, Device{
			DeviceID:   user.id + "-device",
			UserID:     user.id,
			DeviceName: "test",
			CreatedAt:  1,
			LastSeenAt: 1,
		}, nil); err != nil {
			t.Fatalf("create user %s: %v", user.id, err)
		}
	}

	if err := st.CreateChannel(Channel{
		ChannelID: "acl-private",
		Name:      "private",
		CreatedBy: "acl-admin",
		CreatedAt: 2,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateChannel("acl-private", "private", []string{"acl-alice", "acl-alice"}); err != nil {
		t.Fatalf("set private channel ACL: %v", err)
	}

	for _, msg := range []Message{
		{MessageID: "acl-public-message", ChannelID: "general", SenderUserID: "acl-alice", SenderDeviceID: "acl-alice-device", KeyEpoch: 1, Ciphertext: "public-cipher", Nonce: "n1", CreatedAt: 3},
		{MessageID: "acl-private-message", ChannelID: "acl-private", SenderUserID: "acl-alice", SenderDeviceID: "acl-alice-device", KeyEpoch: 1, Ciphertext: "private-cipher", Nonce: "n2", CreatedAt: 4},
	} {
		if _, _, err := st.InsertMessageForUser(msg, "member"); err != nil {
			t.Fatalf("insert %s: %v", msg.MessageID, err)
		}
	}

	if allowed, err := st.CanUserAccessChannel("acl-private", "acl-bob", "member"); err != nil || allowed {
		t.Fatalf("unauthorized member access = %v, err=%v; want false", allowed, err)
	}
	if allowed, err := st.CanUserAccessChannel("acl-private", "acl-alice", "member"); err != nil || !allowed {
		t.Fatalf("listed member access = %v, err=%v; want true", allowed, err)
	}
	if allowed, err := st.CanUserAccessChannel("acl-private", "acl-admin", "admin"); err != nil || !allowed {
		t.Fatalf("admin access = %v, err=%v; want true", allowed, err)
	}

	bobChannels, err := st.ListAccessibleChannels("acl-bob", "member")
	if err != nil {
		t.Fatal(err)
	}
	if len(bobChannels) != 1 || bobChannels[0].ChannelID != "general" {
		t.Fatalf("Bob accessible channels = %#v, want only general", bobChannels)
	}
	aliceChannels, err := st.ListAccessibleChannels("acl-alice", "member")
	if err != nil {
		t.Fatal(err)
	}
	if len(aliceChannels) != 2 {
		t.Fatalf("Alice accessible channels = %#v, want public and private", aliceChannels)
	}

	bobMessages, err := st.ListMessagesAfterForUser("acl-bob", "member", 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(bobMessages) != 1 || bobMessages[0].MessageID != "acl-public-message" {
		t.Fatalf("Bob sync returned %#v, want only public message", bobMessages)
	}
	aliceMessages, err := st.ListMessagesAfterForUser("acl-alice", "member", 0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(aliceMessages) != 2 {
		t.Fatalf("Alice sync returned %d messages, want 2", len(aliceMessages))
	}
	adminMessages, err := st.ListMessagesAfterForUser("acl-admin", "admin", 0, 100)
	if err != nil || len(adminMessages) != 2 {
		t.Fatalf("admin sync returned %d messages, err=%v; want 2", len(adminMessages), err)
	}

	if err := st.UpdateChannel("acl-private", "private", []string{"missing-user"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown ACL member error = %v, want ErrNotFound", err)
	}
	if err := st.UpdateChannel("acl-private", "private", []string{""}); !errors.Is(err, ErrInvalidChannelAccessList) {
		t.Fatalf("empty ACL member error = %v, want ErrInvalidChannelAccessList", err)
	}
	tooMany := make([]string, 257)
	for i := range tooMany {
		tooMany[i] = "acl-alice"
	}
	if err := st.UpdateChannel("acl-private", "private", tooMany); !errors.Is(err, ErrInvalidChannelAccessList) {
		t.Fatalf("oversized ACL error = %v, want ErrInvalidChannelAccessList", err)
	}

	if _, err := st.DB.Exec(`UPDATE channels SET allowed_users = 'not-json' WHERE channel_id = 'acl-private'`); err != nil {
		t.Fatal(err)
	}
	if allowed, err := st.CanUserAccessChannel("acl-private", "acl-alice", "member"); allowed || !errors.Is(err, ErrInvalidChannelAccessList) {
		t.Fatalf("corrupt ACL access = %v, err=%v; must fail closed", allowed, err)
	}
	if _, err := st.ListAccessibleChannels("acl-alice", "member"); !errors.Is(err, ErrInvalidChannelAccessList) {
		t.Fatalf("corrupt ACL channel listing error = %v, want ErrInvalidChannelAccessList", err)
	}
}

func TestMessageHistoryAndSyncPropagateReactionReadFailures(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	message := Message{
		MessageID:      "reaction-read-failure",
		ChannelID:      "general",
		SenderUserID:   "member-1",
		SenderDeviceID: "device-1",
		KeyEpoch:       1,
		Ciphertext:     "ciphertext",
		Nonce:          "nonce",
		CreatedAt:      1,
	}
	if _, _, err := st.InsertMessageForUser(message, "member"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec("DROP TABLE reactions"); err != nil {
		t.Fatal(err)
	}

	if _, _, err := st.ListMessagesBeforeForUser("general", "member-1", "member", 0, 10); err == nil {
		t.Fatal("history read succeeded after its reaction table became unavailable")
	}
	if _, err := st.ListMessagesAfterForUser("member-1", "member", 0, 10); err == nil {
		t.Fatal("sync read succeeded after its reaction table became unavailable")
	}
}

func TestSharedMediaQuotaIsBoundedAndSharedWithBlobStorage(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().Unix()
	expiresAt := now + 3600
	if err := st.CreateBlob(Blob{
		BlobID: "existing-blob", UploaderUserID: "alice", Size: 60,
		Status: "complete", ChunkCount: 1, CreatedAt: now, ExpiresAt: &expiresAt,
	}); err != nil {
		t.Fatal(err)
	}

	media := SharedMedia{
		MediaID:   "11111111-1111-4111-8111-111111111111.mp3",
		ChannelID: "private", UploaderUserID: "alice",
		Size: 30, CreatedAt: now, ExpiresAt: expiresAt,
	}
	if err := st.CreateSharedMediaWithinQuota(media, 100, 40, 4); err != nil {
		t.Fatalf("media within global and per-user quota rejected: %v", err)
	}
	if got, err := st.TotalStoredBytesAt(now); err != nil || got != 90 {
		t.Fatalf("combined storage usage = %d, err=%v; want 90", got, err)
	}

	second := media
	second.MediaID = "22222222-2222-4222-8222-222222222222.mp3"
	second.Size = 11
	if err := st.CreateSharedMediaWithinQuota(second, 100, 100, 4); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("media exceeding combined blob+media quota error = %v; want ErrQuotaExceeded", err)
	}

	blob := Blob{
		BlobID: "blob-over-media-quota", UploaderUserID: "bob", Size: 11,
		Status: "uploading", ChunkCount: 1, CreatedAt: now, ExpiresAt: &expiresAt,
	}
	if err := st.CreateBlobWithinQuota(blob, 100); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("blob exceeding combined media+blob quota error = %v; want ErrQuotaExceeded", err)
	}

	perUserOverflow := media
	perUserOverflow.MediaID = "33333333-3333-4333-8333-333333333333.mp3"
	perUserOverflow.Size = 11
	if err := st.CreateSharedMediaWithinQuota(perUserOverflow, 200, 40, 4); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("per-user media quota error = %v; want ErrQuotaExceeded", err)
	}
	oversized := media
	oversized.MediaID = "77777777-7777-4777-8777-777777777777.mp3"
	oversized.Size = MaxSharedMediaBytes + 1
	if err := st.CreateSharedMediaWithinQuota(oversized, 1<<30, 1<<30, 4); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("per-item shared media size limit error = %v; want ErrQuotaExceeded", err)
	}
}

func TestSharedMediaItemLimitAndExpiredCleanup(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	now := time.Now().Unix()
	liveExpiry := now + 3600
	live := SharedMedia{
		MediaID:   "44444444-4444-4444-8444-444444444444.mp3",
		ChannelID: "general", UploaderUserID: "alice",
		Size: 10, CreatedAt: now, ExpiresAt: liveExpiry,
	}
	if err := st.CreateSharedMediaWithinQuota(live, 100, 100, 1); err != nil {
		t.Fatal(err)
	}
	second := live
	second.MediaID = "55555555-5555-4555-8555-555555555555.mp3"
	if err := st.CreateSharedMediaWithinQuota(second, 100, 100, 1); !errors.Is(err, ErrUploadLimitReached) {
		t.Fatalf("per-user media item cap error = %v; want ErrUploadLimitReached", err)
	}

	expired := SharedMedia{
		MediaID:   "66666666-6666-4666-8666-666666666666.mp3",
		ChannelID: "general", UploaderUserID: "bob",
		Size: 5, CreatedAt: now - 100, ExpiresAt: now - 1,
	}
	if err := st.CreateSharedMediaWithinQuota(expired, 100, 100, 2); err != nil {
		t.Fatalf("expired record setup failed: %v", err)
	}
	removed, err := st.ListExpiredSharedMedia(now)
	if err != nil {
		t.Fatal(err)
	}
	if len(removed) != 1 || removed[0] != expired.MediaID {
		t.Fatalf("expired shared media listing returned %v; want %q", removed, expired.MediaID)
	}
	if _, err := st.GetSharedMedia(expired.MediaID); err != nil {
		t.Fatalf("expired shared media metadata disappeared before its file was removed: %v", err)
	}
	if err := st.DeleteExpiredSharedMedia(removed, now); err != nil {
		t.Fatal(err)
	}
	if _, err := st.GetSharedMedia(expired.MediaID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired shared media metadata still exists: %v", err)
	}
	if _, err := st.GetSharedMedia(live.MediaID); err != nil {
		t.Fatalf("live shared media metadata was removed: %v", err)
	}
}
