package api

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"hypercord/server/internal/e2ee"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"hypercord/server/internal/mcp"
	"hypercord/server/internal/store"
)

func TestMCPRoomKeyAuthorityOverHTTP(t *testing.T) {
	srv, router := newTestServer(t, 3)
	adminToken, adminID, adminAuthPrivateKey, _ := createTestSessionWithKeys(t, srv, "room-key-observer", "admin")
	admin, err := srv.store.GetUserByID(adminID)
	if err != nil {
		t.Fatal(err)
	}
	priv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pub := base64.RawURLEncoding.EncodeToString(priv.PublicKey().Bytes())
	bot, key, err := srv.mcp.CreateBot(admin.UserID, mcp.CreateBotParams{Username: "roomkeybot", IdentityPubkey: pub, Scopes: []string{mcp.ScopeChatRead}})
	if err != nil {
		t.Fatal(err)
	}
	botRecordMessage, err := e2ee.BotAccountKeyRecordMessage(bot.UserID, admin.UserID, 1, bot.IdentityPubkey, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.store.SetBotKeyRecord(bot.UserID, admin.UserID, 1, ed25519.Sign(adminAuthPrivateKey, botRecordMessage)); err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(router)
	defer ts.Close()
	type reply struct {
		Keys         []store.RoomKey `json:"keys"`
		KeyScope     string          `json:"key_scope"`
		E2EEKeyScope string          `json:"e2ee_key_scope"`
		E2EEReady    bool            `json:"e2ee_ready"`
		Epochs       []int           `json:"e2ee_epochs"`
		LatestEpoch  int             `json:"latest_epoch"`
		GrantBatches []struct {
			BatchID     string `json:"batch_id"`
			ActorUserID string `json:"actor_user_id"`
			Recipients  []struct {
				Epoch         int    `json:"epoch"`
				RecipientType string `json:"recipient_type"`
				RecipientID   string `json:"recipient_id"`
			} `json:"recipients"`
		} `json:"grant_batches"`
	}
	call := func(tool string, args map[string]any, wantSuccess bool) reply {
		t.Helper()
		raw, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": tool, "arguments": args}})
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequest(http.MethodPost, ts.URL+"/mcp", bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("Content-Type", "application/json")
		client := &http.Client{Timeout: 5 * time.Second}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out struct {
			Error  any `json:"error"`
			Result *struct {
				IsError bool `json:"isError"`
				Content []struct {
					Text string `json:"text"`
				} `json:"content"`
			} `json:"result"`
		}
		if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
			t.Fatal(err)
		}
		success := res.StatusCode == http.StatusOK && out.Error == nil && out.Result != nil && !out.Result.IsError
		if success != wantSuccess {
			t.Errorf("%s success=%t want=%t", tool, success, wantSuccess)
		}
		if !wantSuccess && out.Result != nil {
			for _, c := range out.Result.Content {
				if strings.Contains(c.Text, `"encrypted_room_key"`) || strings.Contains(c.Text, `"e2ee_epochs"`) || strings.Contains(c.Text, "owner-only-fixture") {
					t.Error("denied response disclosed key material or epoch metadata")
				}
			}
		}
		var result reply

		if success {
			if len(out.Result.Content) != 1 {
				t.Fatal("MCP content count")
			}
			if err := json.Unmarshal([]byte(out.Result.Content[0].Text), &result); err != nil {
				t.Fatal(err)
			}
		}
		return result
	}
	plain := bytes.Repeat([]byte{7}, 32)
	sealed, err := e2ee.SealRoomKeyV3(plain, priv.PublicKey().Bytes(), nil, e2ee.RoomKeyContext{
		RoomScope: e2ee.GlobalRoomScope, Epoch: 1, RecipientType: "user", RecipientID: bot.UserID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := saveRoomKeyGrantBatchTest(t, srv.store, admin.UserID, adminAuthPrivateKey, []store.RoomKeyGrant{{Epoch: 1, RecipientType: "user", RecipientID: bot.UserID, EncryptedRoomKey: sealed}}); err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (9, ?, 'owner-only-fixture', ?, 1)`, admin.UserID, admin.UserID); err != nil {
		t.Fatal(err)
	}
	read := func(scope, recipient string, epoch int, p *ecdh.PrivateKey) {
		t.Helper()
		result := call("room_keys_list", nil, true)
		if len(result.Keys) != 1 || result.KeyScope != scope || result.LatestEpoch != epoch || result.Keys[0].UserID != recipient {
			t.Errorf("room result: %+v", result)
			return
		}
		recipientType := "user"
		if scope == "mcp_key" {
			recipientType = "mcp"
		}
		context := e2ee.RoomKeyContext{RoomScope: e2ee.GlobalRoomScope, Epoch: epoch, RecipientType: recipientType, RecipientID: recipient}
		decoded, err := e2ee.UnsealRoomKeyAny(result.Keys[0].EncryptedRoomKey, p.Bytes(), nil, context)
		if err != nil || !bytes.Equal(decoded, plain) {
			t.Errorf("client unseal: %v", err)
		}
		if result.Keys[0].GrantBatchID == "" || len(result.GrantBatches) != 1 || result.GrantBatches[0].BatchID != result.Keys[0].GrantBatchID ||
			result.GrantBatches[0].ActorUserID != admin.UserID || len(result.GrantBatches[0].Recipients) == 0 {
			t.Errorf("room key missing client-verifiable grant batch proof: %+v", result)
		}
		who := call("mcp_whoami", nil, true)
		if !who.E2EEReady || who.E2EEKeyScope != scope || who.LatestEpoch != epoch || len(who.Epochs) != 1 || who.Epochs[0] != epoch {
			t.Errorf("epoch metadata: %+v", who)
		}
	}
	emptyWho := func() {
		t.Helper()
		who := call("mcp_whoami", nil, true)
		if who.E2EEReady || who.LatestEpoch != 0 || len(who.Epochs) != 0 || who.E2EEKeyScope != "none" {
			t.Errorf("unexpected epoch metadata: %+v", who)
		}
	}
	denyBoth := func() {
		t.Helper()
		call("room_keys_list", nil, false)
		call("mcp_whoami", nil, false)
	}
	read("user", bot.UserID, 1, priv)
	scopes := []string{}
	if _, err := srv.store.UpdateBot(bot.BotID, store.BotPatch{Scopes: &scopes}, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	call("room_keys_list", nil, false)
	emptyWho()
	scopes = []string{mcp.ScopeChatRead}
	if _, err := srv.store.UpdateBot(bot.BotID, store.BotPatch{Scopes: &scopes}, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	read("user", bot.UserID, 1, priv)
	if _, err := srv.store.DB.Exec("ALTER TABLE room_keys RENAME TO unavailable_room_keys"); err != nil {
		t.Fatal(err)
	}
	denyBoth()
	if _, err := srv.store.DB.Exec("ALTER TABLE unavailable_room_keys RENAME TO room_keys"); err != nil {
		t.Fatal(err)
	}
	_, replacement, err := srv.mcp.RotateBotKey(bot.BotID, admin.UserID)
	if err != nil {
		t.Fatal(err)
	}
	denyBoth()
	key = replacement
	read("user", bot.UserID, 1, priv)
	if err := srv.store.RevokeDevice(bot.UserID, "bot-"+bot.BotID); err != nil {
		t.Fatal(err)
	}
	denyBoth()
	dedicatedPriv, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	dedicated, raw, err := srv.mcp.CreateMCPKeyForUserWithE2EE(admin.UserID, admin.UserID, "dedicated-room", []string{mcp.ScopeChatRead}, "", nil, 0, base64.RawURLEncoding.EncodeToString(dedicatedPriv.PublicKey().Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	key = raw
	empty := call("room_keys_list", nil, true)
	if len(empty.Keys) != 0 || empty.KeyScope != "mcp_key" || empty.LatestEpoch != 0 {
		t.Errorf("ungranted dedicated key: %+v", empty)
	}
	envelope, err := e2ee.SealRoomKeyV3(plain, dedicatedPriv.PublicKey().Bytes(), nil, e2ee.RoomKeyContext{
		RoomScope: e2ee.GlobalRoomScope, Epoch: 2, RecipientType: "mcp", RecipientID: dedicated.KeyID,
	})
	if err != nil {
		t.Fatal(err)
	}
	dedicatedGrantBody := map[string]any{
		"keys": []map[string]any{{"epoch": 2, "encrypted_room_key": envelope}},
	}
	attachRoomKeyGrantBatchTest(t, admin.UserID, adminAuthPrivateKey, dedicatedGrantBody, []store.RoomKeyGrant{{
		Epoch: 2, RecipientType: "mcp", RecipientID: dedicated.KeyID, EncryptedRoomKey: envelope,
	}})
	dedicatedGrantResponse := doJSON(t, router, http.MethodPost, "/api/admin/mcp-keys/"+dedicated.KeyID+"/room-keys", adminToken, dedicatedGrantBody)
	if dedicatedGrantResponse.Code != http.StatusOK {
		t.Fatalf("signed MCP REST grant status=%d: %s", dedicatedGrantResponse.Code, dedicatedGrantResponse.Body.String())
	}
	read("mcp_key", dedicated.KeyID, 2, dedicatedPriv)
	if _, err := srv.store.DB.Exec("ALTER TABLE mcp_key_room_keys RENAME TO unavailable_mcp_room_keys"); err != nil {
		t.Fatal(err)
	}
	denyBoth()
	if _, err := srv.store.DB.Exec("ALTER TABLE unavailable_mcp_room_keys RENAME TO mcp_key_room_keys"); err != nil {
		t.Fatal(err)
	}
	if err := srv.store.RevokeMCPAPIKey(dedicated.KeyID, time.Now().Unix()); err != nil {
		t.Fatal(err)
	}
	denyBoth()
	noReadKey, noRead, err := srv.mcp.CreateMCPKeyForUserWithE2EE(admin.UserID, admin.UserID, "no-read-room", []string{mcp.ScopeUsersRead}, "", nil, 0, pub)
	if err != nil {
		t.Fatal(err)
	}
	noReadPub, err := base64.RawURLEncoding.DecodeString(pub)
	if err != nil {
		t.Fatal(err)
	}
	noReadEnvelope, err := e2ee.SealRoomKeyV3(plain, noReadPub, nil, e2ee.RoomKeyContext{
		RoomScope: e2ee.GlobalRoomScope, Epoch: 3, RecipientType: "mcp", RecipientID: noReadKey.KeyID,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := saveRoomKeyGrantBatchTest(t, srv.store, admin.UserID, adminAuthPrivateKey, []store.RoomKeyGrant{{Epoch: 3, RecipientType: "mcp", RecipientID: noReadKey.KeyID, EncryptedRoomKey: noReadEnvelope}}); err != nil {
		t.Fatal(err)
	}
	key = noRead
	call("room_keys_list", nil, false)
	emptyWho()
}
