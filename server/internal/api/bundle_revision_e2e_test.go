package api

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"hypercord/server/internal/auth"
)

func TestBundleUpdateHTTPRevisionCAS(t *testing.T) {
	srv, h := newTestServer(t, 3)
	token := createTestSession(t, srv, "cas-member", "member")
	userID, _, err := srv.store.ValidateSession(auth.HashString(token), time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := srv.store.DB.Exec(`UPDATE users SET bundle_version = 2, bundle_revision = 1, enc_key_bundle = ? WHERE user_id = ?`, testEncryptedBundleEnvelope, userID); err != nil {
		t.Fatal(err)
	}

	// 1. Update with matching expected_bundle_revision=1 succeeds and returns bundle_revision=2.
	secondEnvelope := `{"n":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","c":"BBBBBBBBBBBBBBBBBBBBBB"}`
	ok1 := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle":           secondEnvelope,
		"bundle_version":           2,
		"expected_bundle_revision": 1,
	})
	if ok1.Code != http.StatusOK {
		t.Fatalf("first CAS update status=%d %s", ok1.Code, ok1.Body.String())
	}
	var body1 struct {
		OK             bool  `json:"ok"`
		BundleRevision int64 `json:"bundle_revision"`
	}
	if err := json.Unmarshal(ok1.Body.Bytes(), &body1); err != nil || !body1.OK || body1.BundleRevision != 2 {
		t.Fatalf("unexpected first CAS response: %s", ok1.Body.String())
	}

	// 2. Stale update still expecting revision 1 MUST return 409 Conflict and preserve secondEnvelope.
	staleEnvelope := `{"n":"CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC","c":"CCCCCCCCCCCCCCCCCCCCCC"}`
	conflict := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle":           staleEnvelope,
		"bundle_version":           2,
		"expected_bundle_revision": 1,
	})
	if conflict.Code != http.StatusConflict {
		t.Fatalf("stale CAS update status=%d, want 409 (%s)", conflict.Code, conflict.Body.String())
	}
	var bodyConflict struct {
		BundleRevision int64 `json:"bundle_revision"`
	}
	if err := json.Unmarshal(conflict.Body.Bytes(), &bodyConflict); err != nil || bodyConflict.BundleRevision != 2 {
		t.Fatalf("unexpected conflict response: %s", conflict.Body.String())
	}
	u, err := srv.store.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	if u.EncKeyBundle != secondEnvelope || u.BundleRevision != 2 {
		t.Fatalf("stale write mutated stored bundle: %q rev=%d", u.EncKeyBundle, u.BundleRevision)
	}

	// 3. Reconciled retry with expected_bundle_revision=2 succeeds and advances to 3.
	ok2 := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle":           staleEnvelope,
		"bundle_version":           2,
		"expected_bundle_revision": 2,
	})
	if ok2.Code != http.StatusOK {
		t.Fatalf("reconciled CAS update status=%d %s", ok2.Code, ok2.Body.String())
	}

	// 4. Legacy caller omitting expected_bundle_revision still succeeds and advances revision to 4.
	legacyOk := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle": secondEnvelope,
		"bundle_version": 2,
	})
	if legacyOk.Code != http.StatusOK {
		t.Fatalf("legacy omitted-revision update status=%d %s", legacyOk.Code, legacyOk.Body.String())
	}
	var bodyLegacy struct {
		BundleRevision int64 `json:"bundle_revision"`
	}
	if err := json.Unmarshal(legacyOk.Body.Bytes(), &bodyLegacy); err != nil || bodyLegacy.BundleRevision != 4 {
		t.Fatalf("expected legacy advance to rev 4, got %s", legacyOk.Body.String())
	}
}
