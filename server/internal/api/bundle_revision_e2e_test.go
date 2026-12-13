package api

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"hypercord/server/internal/auth"
	"hypercord/server/internal/store"
)

func TestBundleUpdateHTTPRevisionCAS(t *testing.T) {
	srv, h := newTestServer(t, 3)
	token := createTestSession(t, srv, "cas-member", "member")
	userID, _, err := srv.store.ValidateSession(auth.HashString(token), time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	initialRevision := int64(1)
	initialEnvelope := testEncryptedBundleEnvelope
	bundleGeneration, err := srv.store.GetBundleRevisionGeneration()
	if err != nil {
		t.Fatal(err)
	}
	if revision, err := srv.store.UpdateUserBundleVersionWithRevision(userID, initialEnvelope, 2, "MDEyMzQ1Njc4OWFiY2RlZg", &initialRevision, bundleGeneration); err != nil || revision != 2 {
		t.Fatalf("initialize v2 bundle revision=%d err=%v, want revision 2", revision, err)
	}

	// Bundle revisions are available only through the authenticated snapshot endpoint.
	unauthorizedSnapshot := doJSON(t, h, http.MethodGet, "/api/users/me/bundle", "", nil)
	if unauthorizedSnapshot.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated bundle snapshot status=%d, want 401", unauthorizedSnapshot.Code)
	}
	snapshot := doJSON(t, h, http.MethodGet, "/api/users/me/bundle", token, nil)
	if snapshot.Code != http.StatusOK {
		t.Fatalf("authenticated bundle snapshot status=%d: %s", snapshot.Code, snapshot.Body.String())
	}
	var snapshotBody struct {
		EncryptedBundle  string `json:"enc_key_bundle"`
		BundleVersion    int    `json:"bundle_version"`
		BundleRevision   int64  `json:"bundle_revision"`
		BundleCASVersion int    `json:"bundle_cas_version"`
		BundleGeneration string `json:"bundle_revision_generation"`
		KDFSalt          string `json:"kdf_salt"`
	}
	if err := json.Unmarshal(snapshot.Body.Bytes(), &snapshotBody); err != nil || snapshotBody.EncryptedBundle != initialEnvelope || snapshotBody.BundleVersion != 2 || snapshotBody.BundleRevision != 2 || snapshotBody.BundleCASVersion != 2 || snapshotBody.BundleGeneration != bundleGeneration || snapshotBody.KDFSalt != "MDEyMzQ1Njc4OWFiY2RlZg" {
		t.Fatalf("unexpected authenticated bundle snapshot: %+v err=%v", snapshotBody, err)
	}
	prelogin := doJSON(t, h, http.MethodGet, "/api/auth/prelogin?username=cas-member", "", nil)
	if prelogin.Code != http.StatusOK {
		t.Fatalf("prelogin status=%d: %s", prelogin.Code, prelogin.Body.String())
	}
	var preloginBody map[string]any
	if err := json.Unmarshal(prelogin.Body.Bytes(), &preloginBody); err != nil {
		t.Fatal(err)
	}
	if _, exposed := preloginBody["bundle_revision"]; exposed {
		t.Fatal("unauthenticated prelogin exposed the bundle write revision")
	}
	if _, exposed := preloginBody["bundle_cas_version"]; exposed {
		t.Fatal("unauthenticated prelogin exposed the bundle CAS capability")
	}
	if _, exposed := preloginBody["bundle_revision"]; exposed {
		t.Fatal("unauthenticated prelogin exposed the cumulative bundle write revision")
	}
	if _, exposed := preloginBody["bundle_revision_generation"]; exposed {
		t.Fatal("unauthenticated prelogin exposed the bundle revision generation")
	}

	// 1. Update with matching expected_bundle_revision=2 succeeds and returns revision 3.
	secondEnvelope := `{"n":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","c":"BBBBBBBBBBBBBBBBBBBBBB"}`
	ok1 := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle":                      secondEnvelope,
		"bundle_version":                      2,
		"expected_bundle_revision":            2,
		"expected_bundle_revision_generation": bundleGeneration,
	})
	if ok1.Code != http.StatusOK {
		t.Fatalf("first CAS update status=%d %s", ok1.Code, ok1.Body.String())
	}
	var body1 struct {
		OK             bool  `json:"ok"`
		BundleRevision int64 `json:"bundle_revision"`
	}
	if err := json.Unmarshal(ok1.Body.Bytes(), &body1); err != nil || !body1.OK || body1.BundleRevision != 3 {
		t.Fatalf("unexpected first CAS response: %s", ok1.Body.String())
	}

	// 2. Stale update still expecting revision 2 MUST return 409 and preserve secondEnvelope.
	staleEnvelope := `{"n":"CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC","c":"CCCCCCCCCCCCCCCCCCCCCC"}`
	conflict := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle":                      staleEnvelope,
		"bundle_version":                      2,
		"expected_bundle_revision":            2,
		"expected_bundle_revision_generation": bundleGeneration,
	})
	if conflict.Code != http.StatusConflict {
		t.Fatalf("stale CAS update status=%d, want 409 (%s)", conflict.Code, conflict.Body.String())
	}
	var bodyConflict struct {
		BundleRevision int64  `json:"bundle_revision"`
		Generation     string `json:"bundle_revision_generation"`
	}
	if err := json.Unmarshal(conflict.Body.Bytes(), &bodyConflict); err != nil || bodyConflict.BundleRevision != 3 || bodyConflict.Generation != bundleGeneration {
		t.Fatalf("unexpected conflict response: %s", conflict.Body.String())
	}
	u, err := srv.store.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	if u.EncKeyBundle != secondEnvelope || u.BundleRevision != 3 {
		t.Fatalf("stale write mutated stored bundle: %q rev=%d", u.EncKeyBundle, u.BundleRevision)
	}

	// 3. Reconciled retry with expected_bundle_revision=3 succeeds and advances to 4.
	ok2 := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle":                      staleEnvelope,
		"bundle_version":                      2,
		"expected_bundle_revision":            3,
		"expected_bundle_revision_generation": bundleGeneration,
	})
	if ok2.Code != http.StatusOK {
		t.Fatalf("reconciled CAS update status=%d %s", ok2.Code, ok2.Body.String())
	}

	// 4. Legacy clients may omit the revision. The new server preserves this API
	// contract but still serializes the write and advances the revision.
	legacyWrite := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle": secondEnvelope,
		"bundle_version": 2,
	})
	if legacyWrite.Code != http.StatusOK {
		t.Fatalf("revisionless compatibility update status=%d, want 200: %s", legacyWrite.Code, legacyWrite.Body.String())
	}
	var bodyLegacy struct {
		BundleRevision int64 `json:"bundle_revision"`
	}
	if err := json.Unmarshal(legacyWrite.Body.Bytes(), &bodyLegacy); err != nil || bodyLegacy.BundleRevision != 5 {
		t.Fatalf("expected revisionless update at rev 5, got %s", legacyWrite.Body.String())
	}
	// A revision-aware client holding revision 4 must now detect the legacy write.
	staleAfterLegacy := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle":                      staleEnvelope,
		"bundle_version":                      2,
		"expected_bundle_revision":            4,
		"expected_bundle_revision_generation": bundleGeneration,
	})
	if staleAfterLegacy.Code != http.StatusConflict {
		t.Fatalf("CAS update after legacy write status=%d, want 409: %s", staleAfterLegacy.Code, staleAfterLegacy.Body.String())
	}
	u, err = srv.store.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	if u.EncKeyBundle != secondEnvelope || u.BundleRevision != 5 {
		t.Fatalf("legacy compatibility update or stale CAS changed bundle unexpectedly: %q rev=%d", u.EncKeyBundle, u.BundleRevision)
	}
}

func TestBundleUpdateHTTPRevisionlessLegacyV1Migration(t *testing.T) {
	srv, h := newTestServer(t, 3)
	token := createTestSession(t, srv, "legacy-migration-member", "member")
	userID, _, err := srv.store.ValidateSession(auth.HashString(token), time.Now().Unix())
	if err != nil {
		t.Fatal(err)
	}
	before, err := srv.store.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	if before.BundleVersion != 1 || before.BundleRevision < 1 {
		t.Fatalf("test account is not a legacy bundle: version=%d revision=%d", before.BundleVersion, before.BundleRevision)
	}

	// Existing v1 clients do not know about bundle_revision. The current server
	// preserves this request shape while serializing it and advancing the counter.
	kdfSalt := "MDEyMzQ1Njc4OWFiY2RlZg"
	migration := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", token, map[string]any{
		"enc_key_bundle": testEncryptedBundleEnvelope,
		"bundle_version": 2,
		"kdf_salt":       kdfSalt,
	})
	if migration.Code != http.StatusOK {
		t.Fatalf("revisionless legacy migration status=%d, want 200: %s", migration.Code, migration.Body.String())
	}
	var response struct {
		BundleRevision int64 `json:"bundle_revision"`
	}
	if err := json.Unmarshal(migration.Body.Bytes(), &response); err != nil || response.BundleRevision != before.BundleRevision+1 {
		t.Fatalf("legacy migration revision response=%+v err=%v", response, err)
	}
	after, err := srv.store.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	if after.BundleVersion != 2 || after.BundleRevision != before.BundleRevision+1 || after.KdfSalt != kdfSalt || after.EncKeyBundle != testEncryptedBundleEnvelope {
		t.Fatalf("legacy migration did not atomically upgrade the account: version=%d revision=%d salt=%q", after.BundleVersion, after.BundleRevision, after.KdfSalt)
	}
}

func TestBundleUpdateHTTPRevisionCASConcurrentDevices(t *testing.T) {
	srv, h := newTestServer(t, 3)
	firstToken, userID, _, _ := createTestSessionWithKeys(t, srv, "cas-two-devices", "member")
	secondDeviceID := "cas-two-devices-laptop"
	now := time.Now().Unix()
	if err := srv.store.UpsertDevice(store.Device{
		DeviceID:   secondDeviceID,
		UserID:     userID,
		DeviceName: "Second test device",
		CreatedAt:  now,
		LastSeenAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	secondToken, secondHash, err := auth.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := srv.store.CreateSession(secondHash, userID, secondDeviceID, time.Now().Add(auth.SessionTTL).Unix()); err != nil {
		t.Fatal(err)
	}

	initialRevision := int64(1)
	bundleGeneration, err := srv.store.GetBundleRevisionGeneration()
	if err != nil {
		t.Fatal(err)
	}
	if revision, err := srv.store.UpdateUserBundleVersionWithRevision(userID, testEncryptedBundleEnvelope, 2, "MDEyMzQ1Njc4OWFiY2RlZg", &initialRevision, bundleGeneration); err != nil || revision != 2 {
		t.Fatalf("initialize shared bundle revision=%d err=%v, want 2", revision, err)
	}
	for name, token := range map[string]string{"first device": firstToken, "second device": secondToken} {
		snapshot := doJSON(t, h, http.MethodGet, "/api/users/me/bundle", token, nil)
		if snapshot.Code != http.StatusOK {
			t.Fatalf("%s snapshot status=%d: %s", name, snapshot.Code, snapshot.Body.String())
		}
		var state struct {
			Revision int64 `json:"bundle_revision"`
		}
		if err := json.Unmarshal(snapshot.Body.Bytes(), &state); err != nil || state.Revision != 2 {
			t.Fatalf("%s did not start from the same revision: %+v err=%v", name, state, err)
		}
	}

	firstEnvelope := `{"n":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","c":"BBBBBBBBBBBBBBBBBBBBBB"}`
	secondEnvelope := `{"n":"CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC","c":"CCCCCCCCCCCCCCCCCCCCCC"}`
	type response struct {
		device string
		status int
		body   string
	}
	responses := make(chan response, 2)
	go func() {
		r := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", firstToken, map[string]any{
			"enc_key_bundle": firstEnvelope, "bundle_version": 2, "expected_bundle_revision": 2,
			"expected_bundle_revision_generation": bundleGeneration,
		})
		responses <- response{device: "first", status: r.Code, body: r.Body.String()}
	}()
	go func() {
		r := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", secondToken, map[string]any{
			"enc_key_bundle": secondEnvelope, "bundle_version": 2, "expected_bundle_revision": 2,
			"expected_bundle_revision_generation": bundleGeneration,
		})
		responses <- response{device: "second", status: r.Code, body: r.Body.String()}
	}()
	one, two := <-responses, <-responses
	if !((one.status == http.StatusOK && two.status == http.StatusConflict) || (one.status == http.StatusConflict && two.status == http.StatusOK)) {
		t.Fatalf("two devices using revision 2 must produce one commit and one conflict: first=%+v second=%+v", one, two)
	}
	winner, loser := one, two
	if two.status == http.StatusOK {
		winner, loser = two, one
	}
	var winnerEnvelope string
	if winner.device == "first" {
		winnerEnvelope = firstEnvelope
	} else {
		winnerEnvelope = secondEnvelope
	}
	user, err := srv.store.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	if user.EncKeyBundle != winnerEnvelope || user.BundleRevision != 3 {
		t.Fatalf("concurrent CAS stored an unexpected winner: bundle=%q revision=%d", user.EncKeyBundle, user.BundleRevision)
	}
	var conflictBody struct {
		Revision int64 `json:"bundle_revision"`
	}
	if err := json.Unmarshal([]byte(loser.body), &conflictBody); err != nil || conflictBody.Revision != 3 {
		t.Fatalf("losing device did not receive current revision 3: %s err=%v", loser.body, err)
	}

	// The losing device reloads the authenticated snapshot and rebases its
	// own change onto revision 3 rather than resending the stale ciphertext.
	mergedEnvelope := `{"n":"DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD","c":"DDDDDDDDDDDDDDDDDDDDDD"}`
	loserToken := firstToken
	if loser.device == "second" {
		loserToken = secondToken
	}
	latest := doJSON(t, h, http.MethodGet, "/api/users/me/bundle", loserToken, nil)
	var latestBody struct {
		Bundle     string `json:"enc_key_bundle"`
		Revision   int64  `json:"bundle_revision"`
		Generation string `json:"bundle_revision_generation"`
	}
	if err := json.Unmarshal(latest.Body.Bytes(), &latestBody); err != nil || latest.Code != http.StatusOK || latestBody.Bundle != winnerEnvelope || latestBody.Revision != 3 || latestBody.Generation != bundleGeneration {
		t.Fatalf("losing device failed to read winner snapshot: status=%d body=%+v err=%v", latest.Code, latestBody, err)
	}
	rebased := doJSON(t, h, http.MethodPut, "/api/users/me/bundle", loserToken, map[string]any{
		"enc_key_bundle": mergedEnvelope, "bundle_version": 2, "expected_bundle_revision": latestBody.Revision,
		"expected_bundle_revision_generation": latestBody.Generation,
	})
	if rebased.Code != http.StatusOK {
		t.Fatalf("rebased second-device update failed: %d %s", rebased.Code, rebased.Body.String())
	}
	user, err = srv.store.GetUserByID(userID)
	if err != nil || user.EncKeyBundle != mergedEnvelope || user.BundleRevision != 4 {
		t.Fatalf("rebased multi-device state bundle=%q revision=%d err=%v", user.EncKeyBundle, user.BundleRevision, err)
	}
}
