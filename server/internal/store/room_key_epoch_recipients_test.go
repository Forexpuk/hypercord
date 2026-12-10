package store

import (
	"crypto/ecdh"
	"crypto/rand"
	"path/filepath"
	"testing"
)

func TestActiveRoomKeyUsersSkipsNonE2EEBots(t *testing.T) {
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
	for _, user := range []struct {
		id            string
		role          string
		isBot         int
		hasClientE2EE bool
		pubkey        []byte
	}{
		{id: "human", role: "member", pubkey: newX25519PublicKey()},
		{id: "chat-bot", role: "bot", isBot: 1, hasClientE2EE: true, pubkey: newX25519PublicKey()},
		{id: "non-chat-bot", role: "bot", isBot: 1, pubkey: make([]byte, 32)},
	} {
		if _, err := st.DB.Exec(`INSERT INTO users (user_id, username, role, kdf_salt, auth_pubkey, identity_pubkey, enc_key_bundle, created_at, is_bot) VALUES (?, ?, ?, '', zeroblob(32), ?, '', 1, ?)`, user.id, user.id, user.role, user.pubkey, user.isBot); err != nil {
			t.Fatalf("insert %s: %v", user.id, err)
		}
		if user.isBot != 0 {
			if _, err := st.DB.Exec(`INSERT INTO bots (bot_id, user_id, owner_user_id, description, enabled, has_client_e2ee_key, allowed_channels_json, scopes_json, created_at, updated_at) VALUES (?, ?, 'human', '', 1, ?, '[]', '[]', 1, 1)`, user.id+"-bot", user.id, boolToInt(user.hasClientE2EE)); err != nil {
				t.Fatalf("insert bot metadata %s: %v", user.id, err)
			}
		}
	}
	tx, err := st.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	users, err := activeRoomKeyUsersTx(tx)
	if err != nil {
		t.Fatal(err)
	}
	if len(users) != 2 {
		t.Fatalf("active E2EE recipients=%d, want human + E2EE bot (2)", len(users))
	}
	if _, ok := users["human"]; !ok {
		t.Fatal("human recipient missing")
	}
	if _, ok := users["chat-bot"]; !ok {
		t.Fatal("E2EE bot recipient missing")
	}
	if _, ok := users["non-chat-bot"]; ok {
		t.Fatal("non-E2EE bot must not be a room-key recipient")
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
