package store

import (
	"database/sql"
	"errors"
	"path/filepath"
	"testing"
)

func TestRoomKeyRecipientSequenceMigrationBackfillsLegacyEpochSnapshots(t *testing.T) {
	dataDir := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(dataDir, "hypercord.db"))
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(`
		CREATE TABLE users (
			user_id TEXT PRIMARY KEY,
			username TEXT UNIQUE NOT NULL,
			role TEXT NOT NULL,
			kdf_salt TEXT NOT NULL,
			auth_pubkey BLOB NOT NULL,
			identity_pubkey BLOB NOT NULL,
			enc_key_bundle TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			disabled INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE mcp_api_keys (
			key_id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			key_prefix TEXT NOT NULL,
			key_hash TEXT UNIQUE NOT NULL,
			owner_user_id TEXT NOT NULL REFERENCES users(user_id),
			bot_id TEXT NOT NULL DEFAULT '',
			scopes_json TEXT NOT NULL DEFAULT '[]',
			allowed_channels_json TEXT NOT NULL DEFAULT '[]',
			created_by TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			expires_at INTEGER,
			last_used_at INTEGER,
			revoked_at INTEGER
		);
		CREATE TABLE room_key_epoch_commits (
			epoch INTEGER PRIMARY KEY CHECK(epoch > 1),
			transition_id TEXT NOT NULL UNIQUE,
			previous_epoch INTEGER NOT NULL CHECK(previous_epoch > 0),
			actor_user_id TEXT NOT NULL REFERENCES users(user_id),
			request_hash TEXT NOT NULL,
			created_at INTEGER NOT NULL,
			CHECK(epoch = previous_epoch + 1)
		);
		INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at)
		VALUES ('legacy-admin', 'legacy-admin', 'admin', '', zeroblob(32), zeroblob(32), '', 100);
		INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at)
		VALUES ('late-user', 'late-user', 'member', '', zeroblob(32), zeroblob(32), '', 200);
		INSERT INTO mcp_api_keys (key_id, name, key_prefix, key_hash, owner_user_id, created_by, created_at)
		VALUES ('legacy-mcp', 'legacy', 'prefix', 'legacy-hash', 'legacy-admin', 'legacy-admin', 125);
		INSERT INTO room_key_epoch_commits (epoch, transition_id, previous_epoch, actor_user_id, request_hash, created_at)
		VALUES (2, 'legacy-transition', 1, 'legacy-admin', 'legacy-hash', 150);
	`)
	if err != nil {
		_ = db.Close()
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	st, err := Open(dataDir)
	if err != nil {
		t.Fatalf("open/migrate legacy database: %v", err)
	}
	defer st.Close()

	var snapshot, lateUserSequence int64
	if err := st.DB.QueryRow(`SELECT recipient_sequence_snapshot FROM room_key_epoch_commits WHERE epoch = 2`).Scan(&snapshot); err != nil {
		t.Fatal(err)
	}
	if err := st.DB.QueryRow(`SELECT seq FROM room_key_recipient_sequence WHERE recipient_type = 'user' AND recipient_id = 'late-user'`).Scan(&lateUserSequence); err != nil {
		t.Fatal(err)
	}
	if snapshot != 2 || lateUserSequence != 3 || lateUserSequence <= snapshot {
		t.Fatalf("legacy sequence backfill snapshot=%d late-user-seq=%d, want 2/3", snapshot, lateUserSequence)
	}

	if err := st.migrate(); err != nil {
		t.Fatalf("second migration must be idempotent: %v", err)
	}
	var secondSnapshot int64
	if err := st.DB.QueryRow(`SELECT recipient_sequence_snapshot FROM room_key_epoch_commits WHERE epoch = 2`).Scan(&secondSnapshot); err != nil {
		t.Fatal(err)
	}
	if secondSnapshot != snapshot {
		t.Fatalf("idempotent migration changed snapshot: before=%d after=%d", snapshot, secondSnapshot)
	}
}

func TestRoomKeyRecipientSequenceCreationIsAtomic(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if err := st.CreateUserAndDevice(
		User{UserID: "sequence-owner", Username: "sequence-owner", Role: "admin", AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32), EncKeyBundle: "bundle", CreatedAt: 10},
		Device{DeviceID: "sequence-owner-device", UserID: "sequence-owner", CreatedAt: 10, LastSeenAt: 10},
		nil,
	); err != nil {
		t.Fatal(err)
	}

	if _, err := st.DB.Exec(`CREATE TRIGGER fail_user_sequence BEFORE INSERT ON room_key_recipient_sequence WHEN NEW.recipient_type = 'user' BEGIN SELECT RAISE(ABORT, 'injected user sequence failure'); END`); err != nil {
		t.Fatal(err)
	}
	userErr := st.CreateUserAndDevice(
		User{UserID: "sequence-failed-user", Username: "sequence-failed-user", Role: "member", AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32), EncKeyBundle: "bundle", CreatedAt: 11},
		Device{DeviceID: "sequence-failed-device", UserID: "sequence-failed-user", CreatedAt: 11, LastSeenAt: 11},
		nil,
	)
	if userErr == nil {
		t.Fatal("user creation unexpectedly succeeded after sequence insert failure")
	}
	if _, err := st.GetUserByUsername("sequence-failed-user"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("partially created user remains after rollback: %v", err)
	}
	if _, err := st.DB.Exec(`DROP TRIGGER fail_user_sequence`); err != nil {
		t.Fatal(err)
	}

	if _, err := st.DB.Exec(`CREATE TRIGGER fail_mcp_sequence BEFORE INSERT ON room_key_recipient_sequence WHEN NEW.recipient_type = 'mcp' BEGIN SELECT RAISE(ABORT, 'injected MCP sequence failure'); END`); err != nil {
		t.Fatal(err)
	}
	mcpErr := st.CreateMCPAPIKey(MCPAPIKey{
		KeyID: "sequence-failed-mcp", Name: "test", KeyPrefix: "prefix", KeyHash: "sequence-failed-hash",
		OwnerUserID: "sequence-owner", CreatedBy: "sequence-owner", Scopes: []string{"chat:read"}, CreatedAt: 12,
	})
	if mcpErr == nil {
		t.Fatal("MCP key creation unexpectedly succeeded after sequence insert failure")
	}
	if _, err := st.GetMCPAPIKeyByID("sequence-failed-mcp"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("partially created MCP credential remains after rollback: %v", err)
	}
}
