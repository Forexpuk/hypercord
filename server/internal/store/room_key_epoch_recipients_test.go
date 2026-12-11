package store

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"path/filepath"

	"hypercord/server/internal/e2ee"
	"testing"
)

func TestActiveRoomKeyUsersRequiresSignedHumanRecordsAndRejectsE2EEBots(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	newX25519PublicKey := func() []byte {
		t.Helper()
		key, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		return key.PublicKey().Bytes()
	}
	newSignedHuman := func(userID string) (authPub, identityPub, signature []byte) {
		t.Helper()
		authPub, authPriv, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		identityPub = newX25519PublicKey()
		message, err := e2ee.AccountKeyRecordMessage(userID, 1, identityPub, nil)
		if err != nil {
			t.Fatal(err)
		}
		return authPub, identityPub, ed25519.Sign(authPriv, message)
	}
	authPub, humanPub, signature := newSignedHuman("human")
	if _, err := st.DB.Exec(`INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, key_generation, key_record_signature, key_record_signer_user_id, enc_key_bundle, created_at, is_bot) VALUES (?, ?, 'member', '', ?, ?, 1, ?, ?, '', 1, 0)`, "human", "human", authPub, humanPub, signature, "human"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at, is_bot) VALUES ('non-chat-bot', 'non-chat-bot', 'bot', '', zeroblob(32), zeroblob(32), '', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`INSERT INTO bots (bot_id, user_id, owner_user_id, description, enabled, has_client_e2ee_key, allowed_channels_json, scopes_json, created_at, updated_at) VALUES ('non-chat-bot-id', 'non-chat-bot', 'human', '', 1, 0, '[]', '[]', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	tx, err := st.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	users, err := activeRoomKeyUsersTx(tx)
	_ = tx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	if len(users) != 1 {
		t.Fatalf("active E2EE recipients=%d, want signed human only (1)", len(users))
	}
	if _, ok := users["human"]; !ok {
		t.Fatal("signed human recipient missing")
	}
	if _, ok := users["non-chat-bot"]; ok {
		t.Fatal("non-E2EE bot must not be a room-key recipient")
	}

	if _, err := st.DB.Exec(`INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at, is_bot) VALUES ('chat-bot', 'chat-bot', 'bot', '', zeroblob(32), ?, '', 1, 1)`, newX25519PublicKey()); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`INSERT INTO bots (bot_id, user_id, owner_user_id, description, enabled, has_client_e2ee_key, allowed_channels_json, scopes_json, created_at, updated_at) VALUES ('chat-bot-id', 'chat-bot', 'human', '', 1, 1, '[]', '[]', 1, 1)`); err != nil {
		t.Fatal(err)
	}
	tx, err = st.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	_, err = activeRoomKeyUsersTx(tx)
	_ = tx.Rollback()
	if err != ErrConflict {
		t.Fatalf("E2EE bot without owner attestation error=%v, want ErrConflict", err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET key_record_signature = zeroblob(64) WHERE user_id = 'human'`); err != nil {
		t.Fatal(err)
	}
	tx, err = st.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	_, err = activeRoomKeyUsersTx(tx)
	_ = tx.Rollback()
	if err != ErrConflict {
		t.Fatalf("human with invalid self-signature error=%v, want ErrConflict", err)
	}
}

func TestCreateMCPAPIKeyRejectsLowOrderRecipientKey(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	err = st.CreateMCPAPIKey(MCPAPIKey{
		KeyID:      "mcp-low-order",
		Name:       "invalid recipient",
		KeyPrefix:  "hc_test",
		KeyHash:    "test-hash",
		E2EEPubkey: make([]byte, 32),
		CreatedAt:  1,
	})
	if err == nil || err != ErrConflict {
		t.Fatalf("CreateMCPAPIKey error=%v, want ErrConflict for low-order X25519 key", err)
	}
}

func TestCreateBotAtomicRejectsLowOrderIdentityKey(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	err = st.CreateBotAtomic(
		10,
		User{UserID: "bot-user", Username: "bot", Role: "bot", IsBot: true, IdentityPubkey: make([]byte, 32)},
		Device{DeviceID: "bot-device", UserID: "bot-user"},
		Bot{BotID: "bot-id", UserID: "bot-user", HasClientE2EEKey: true},
		MCPAPIKey{},
	)
	if err == nil || err != ErrConflict {
		t.Fatalf("CreateBotAtomic error=%v, want ErrConflict for low-order X25519 key", err)
	}
}

func TestSaveHistoricalRoomKeysRejectsNonE2EEBot(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	ownerKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	botKey, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	for _, user := range []struct {
		id    string
		role  string
		isBot int
		pub   []byte
	}{
		{id: "owner", role: "admin", pub: ownerKey.PublicKey().Bytes()},
		{id: "non-chat-bot", role: "bot", isBot: 1, pub: botKey.PublicKey().Bytes()},
	} {
		if _, err := st.DB.Exec(`INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at, is_bot) VALUES (?, ?, ?, '', zeroblob(32), ?, '', 100, ?)`, user.id, user.id, user.role, user.pub, user.isBot); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.DB.Exec(`INSERT INTO bots (bot_id, user_id, owner_user_id, description, enabled, has_client_e2ee_key, allowed_channels_json, scopes_json, created_at, updated_at) VALUES ('bot-id', 'non-chat-bot', 'owner', '', 1, 0, '[]', '[]', 100, 100)`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`INSERT INTO room_key_recipient_sequence (recipient_type, recipient_id, created_at) VALUES ('user', 'non-chat-bot', 100)`); err != nil {
		t.Fatal(err)
	}
	sealed, err := e2ee.SealRoomKeyV3(make([]byte, 32), botKey.PublicKey().Bytes(), nil, e2ee.RoomKeyContext{
		RoomScope: e2ee.GlobalRoomScope, Epoch: 1, RecipientType: "user", RecipientID: "non-chat-bot",
	})
	if err != nil {
		t.Fatal(err)
	}
	tx, err := st.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	err = saveHistoricalRoomKeysTx(tx, []RoomKey{{
		Epoch: 1, UserID: "non-chat-bot", EncryptedRoomKey: sealed, GrantedBy: "owner", CreatedAt: 101,
	}}, "")
	if err != ErrConflict {
		t.Fatalf("historical grant error=%v, want ErrConflict for non-E2EE bot", err)
	}
}

func TestActiveRoomKeyMCPRecipientsRejectsMalformedStoredKey(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if _, err := st.DB.Exec(`INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at) VALUES ('owner', 'owner', 'admin', '', zeroblob(32), zeroblob(32), '', 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(`INSERT INTO mcp_api_keys (key_id, name, key_prefix, key_hash, owner_user_id, created_by, created_at, e2ee_pubkey) VALUES ('mcp-malformed', 'malformed', 'prefix', 'hash', 'owner', 'owner', 2, zeroblob(31))`); err != nil {
		t.Fatal(err)
	}
	tx, err := st.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := activeRoomKeyMCPRecipientsTx(tx, 3); err != ErrConflict {
		t.Fatalf("active MCP recipient error=%v, want ErrConflict for malformed stored key", err)
	}
}
