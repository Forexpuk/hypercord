package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"testing"
	"time"

	"hypercord/server/internal/store"
)

func TestDMPreviewHistoryExcludesExpiredBeforeLimit(t *testing.T) {
	srv, h := newTestServer(t, 10)
	aliceToken := createTestSession(t, srv, "preview-expiry-alice", "member")
	createTestSession(t, srv, "preview-expiry-bob", "member")
	otherToken := createTestSession(t, srv, "preview-expiry-other", "member")
	alice, err := srv.store.GetUserByUsername("preview-expiry-alice")
	if err != nil {
		t.Fatal(err)
	}
	bob, err := srv.store.GetUserByUsername("preview-expiry-bob")
	if err != nil {
		t.Fatal(err)
	}
	dm, err := srv.store.GetOrCreateDMChannel(alice.UserID, bob.UserID)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	expired, equal, future := now-120, now, now+3600
	insert := func(id string, expiry *int64) int64 {
		t.Helper()
		seq, _, err := srv.store.InsertMessageForUser(store.Message{
			MessageID: id, ChannelID: dm.ChannelID, SenderUserID: alice.UserID,
			SenderDeviceID: "preview-device", KeyEpoch: 1, Ciphertext: "ciphertext",
			Nonce: "nonce", CreatedAt: now - 300, ExpiresAt: expiry,
		}, "member")
		if err != nil {
			t.Fatal(err)
		}
		return seq
	}
	oldest := insert("preview-valid-old", nil)
	newest := insert("preview-valid-new", &future)
	insert("preview-expired", &expired)
	insert("preview-boundary", &equal)
	base := "/api/messages?channel_id=" + dm.ChannelID
	check := func(query, want string, more bool) {
		t.Helper()
		resp := doJSON(t, h, http.MethodGet, base+query, aliceToken, nil)
		if resp.Code != http.StatusOK {
			t.Fatalf("history status=%d body=%s", resp.Code, resp.Body.String())
		}
		var page struct {
			Messages []store.Message `json:"messages"`
			HasMore  bool            `json:"has_more"`
		}
		if err := json.Unmarshal(resp.Body.Bytes(), &page); err != nil {
			t.Fatal(err)
		}
		if want == "" {
			if len(page.Messages) != 0 || page.HasMore {
				t.Fatalf("expected empty page: %#v", page)
			}
		} else if len(page.Messages) != 1 || page.Messages[0].MessageID != want || page.HasMore != more {
			t.Fatalf("history page=%#v, want %s, has_more=%t", page, want, more)
		}
	}
	check("&before_seq=0&limit=1", "preview-valid-new", true)
	check("&before_seq="+strconv.FormatInt(newest, 10)+"&limit=1", "preview-valid-old", false)
	check("&after_seq="+strconv.FormatInt(oldest, 10)+"&limit=1", "preview-valid-new", false)
	check("&after_seq="+strconv.FormatInt(newest, 10)+"&limit=1", "", false)
	if r := doJSON(t, h, http.MethodGet, base+"&limit=1", otherToken, nil); r.Code != http.StatusNotFound {
		t.Fatalf("unexpected unauthorized status: %d", r.Code)
	}
	// Expiring the remaining rows must return authoritative empty history,
	// without relying on the background purge.
	if _, err := srv.store.DB.Exec("UPDATE messages SET expires_at=? WHERE channel_id=?", expired, dm.ChannelID); err != nil {
		t.Fatal(err)
	}
	check("&before_seq=0&limit=1", "", false)
	// The expired rows remain in storage: correctness cannot depend on cleanup.
	var count int
	if err := srv.store.DB.QueryRow("SELECT COUNT(*) FROM messages WHERE channel_id=?", dm.ChannelID).Scan(&count); err != nil || count != 4 {
		t.Fatalf("stored rows=%d err=%v", count, err)
	}
}
