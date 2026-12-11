package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"hypercord/server/internal/localization"
)

func TestLocalizationHTTPAuthorizationAndLifecycle(t *testing.T) {
	srv, h := newTestServer(t, 10)
	adminTok := createTestSession(t, srv, "admin", "admin")
	memberTok := createTestSession(t, srv, "alice", "member")

	// 1. Unauthenticated requests are rejected with 401.
	if rr := doJSON(t, h, http.MethodGet, "/api/localization/inventory", "", nil); rr.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %d", rr.Code)
	}

	// 2. Non-admin cannot install, delete, or change server default.
	jaPack := json.RawMessage(`{
		"schema_version": 1,
		"package_id": "community.ja",
		"version": "1.0.0",
		"locale": "ja",
		"display_name": "日本語",
		"direction": "ltr",
		"core_schema_version": 1,
		"local_origin": true,
		"messages": {
			"settings.appearance.title": "外観",
			"call.scope.sfu": "Go-SFU · {count} 人"
		}
	}`)
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", memberTok, map[string]any{
		"pack":                 jaPack,
		"approve_local_origin": true,
	}); rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for member install, got %d", rr.Code)
	}
	if rr := doJSON(t, h, http.MethodPut, "/api/admin/localization/default", memberTok, map[string]any{"locale": "en"}); rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for member default update, got %d", rr.Code)
	}
	if rr := doJSON(t, h, http.MethodDelete, "/api/admin/localization/packs/ja", memberTok, nil); rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for member delete, got %d", rr.Code)
	}

	// 3. local_origin pack without explicit approve_local_origin is rejected with 400.
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{
		"pack": jaPack,
	}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 without approve_local_origin, got %d: %s", rr.Code, rr.Body.String())
	}

	// 4. Digest mismatch is rejected with 400.
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{
		"pack":                 jaPack,
		"approve_local_origin": true,
		"expected_digest":      "0000000000000000000000000000000000000000000000000000000000000000",
	}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on digest mismatch, got %d", rr.Code)
	}

	// 4b. Unknown catalog key and placeholder mismatch are rejected with 400 against server-owned Core English reference.
	unknownKeyPack := json.RawMessage(`{
		"schema_version": 1,
		"package_id": "community.ja",
		"version": "1.0.0",
		"locale": "ja",
		"display_name": "日本語",
		"direction": "ltr",
		"core_schema_version": 1,
		"local_origin": true,
		"messages": {
			"nonexistent.arbitrary.key": "外観"
		}
	}`)
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{
		"pack":                 unknownKeyPack,
		"approve_local_origin": true,
	}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on unknown message key, got %d: %s", rr.Code, rr.Body.String())
	}

	placeholderMismatchPack := json.RawMessage(`{
		"schema_version": 1,
		"package_id": "community.ja",
		"version": "1.0.0",
		"locale": "ja",
		"display_name": "日本語",
		"direction": "ltr",
		"core_schema_version": 1,
		"local_origin": true,
		"messages": {
			"call.scope.sfu": "Go-SFU · {wrong_placeholder} 人"
		}
	}`)
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{
		"pack":                 placeholderMismatchPack,
		"approve_local_origin": true,
	}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on placeholder mismatch, got %d: %s", rr.Code, rr.Body.String())
	}

	// Preview is admin-only and read-only; activation uses its exact canonical digest.
	previewPath := "/api/admin/localization/packs/preview"
	if rr := doJSON(t, h, http.MethodPost, previewPath, memberTok, map[string]any{"pack": jaPack}); rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for member preview, got %d", rr.Code)
	}
	previewRR := doJSON(t, h, http.MethodPost, previewPath, adminTok, map[string]any{"pack": jaPack})
	if previewRR.Code != http.StatusOK {
		t.Fatalf("expected successful preview, got %d", previewRR.Code)
	}
	var preview struct {
		Revision int64 `json:"revision"`
		Pack     struct {
			ContentDigest string `json:"content_digest"`
			LocalOrigin   bool   `json:"local_origin"`
		} `json:"pack"`
	}
	if err := json.Unmarshal(previewRR.Body.Bytes(), &preview); err != nil {
		t.Fatal(err)
	}
	if preview.Revision != 0 || !preview.Pack.LocalOrigin || len(preview.Pack.ContentDigest) != 64 {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{
		"pack": jaPack, "approve_local_origin": true, "expected_revision": int64(0),
	}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected digest requirement, got %d", rr.Code)
	}
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{
		"pack": jaPack, "approve_local_origin": true, "expected_digest": preview.Pack.ContentDigest,
	}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected revision requirement, got %d", rr.Code)
	}

	// A publisher label is not authenticated provenance. Both preview and
	// installation must refuse it until signed publisher admission exists.
	publisherPack := json.RawMessage(strings.Replace(string(jaPack), `"local_origin": true`, `"publisher": "Example publisher"`, 1))
	publisherValidated, err := localization.ParseAndValidatePack(publisherPack, localization.CoreEnglishReference(), coreLocalizationSchemaVersion)
	if err != nil {
		t.Fatal(err)
	}
	if rr := doJSON(t, h, http.MethodPost, previewPath, adminTok, map[string]any{"pack": publisherPack}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected unverified publisher preview rejection, got %d", rr.Code)
	}
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{"pack": publisherPack, "expected_digest": publisherValidated.ContentDigest(), "expected_revision": int64(0)}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected unverified publisher install rejection, got %d", rr.Code)
	}

	// 5. Admin installs valid Japanese pack at revision 0 -> 201 Created, revision 1.
	rev0 := int64(0)
	rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{
		"pack":                 jaPack,
		"approve_local_origin": true,
		"expected_revision":    rev0,
		"expected_digest":      preview.Pack.ContentDigest,
	})
	if rr.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d: %s", rr.Code, rr.Body.String())
	}
	var installResp struct {
		Revision int64 `json:"revision"`
		Pack     struct {
			Locale         string `json:"locale"`
			ContentDigest  string `json:"content_digest"`
			TranslatedKeys int    `json:"translated_keys"`
			ReferenceKeys  int    `json:"reference_keys"`
		} `json:"pack"`
	}
	if err := json.Unmarshal(rr.Body.Bytes(), &installResp); err != nil {
		t.Fatalf("decode installResp: %v", err)
	}
	expectedRefCount := localization.CoreEnglishReferenceCount()
	if installResp.Revision != 1 || installResp.Pack.Locale != "ja" || installResp.Pack.ContentDigest == "" {
		t.Fatalf("unexpected install response: %+v", installResp)
	}
	if installResp.Pack.TranslatedKeys != 2 || installResp.Pack.ReferenceKeys != expectedRefCount {
		t.Fatalf("expected translated_keys=2 and reference_keys=%d, got %+v", expectedRefCount, installResp.Pack)
	}

	// 6. Ambiguous duplicate install without replace=true -> 409 Conflict.
	if rr := doJSON(t, h, http.MethodPost, "/api/admin/localization/packs", adminTok, map[string]any{
		"pack":                 jaPack,
		"approve_local_origin": true,
		"expected_revision":    int64(1),
		"expected_digest":      preview.Pack.ContentDigest,
	}); rr.Code != http.StatusConflict {
		t.Fatalf("expected 409 without replace=true, got %d", rr.Code)
	}

	// 7. Member fetches catalog with ETag & receives 304 Not Modified on matching If-None-Match.
	packRR := doJSON(t, h, http.MethodGet, "/api/localization/packs/ja", memberTok, nil)
	if packRR.Code != http.StatusOK {
		t.Fatalf("expected 200 GET pack, got %d", packRR.Code)
	}
	etag := packRR.Header().Get("ETag")
	if etag != `"`+installResp.Pack.ContentDigest+`"` {
		t.Fatalf("unexpected ETag %q", etag)
	}
	req304 := httptest.NewRequest(http.MethodGet, "/api/localization/packs/ja", nil)
	req304.Header.Set("Authorization", "Bearer "+memberTok)
	req304.Header.Set("If-None-Match", etag)
	rr304 := httptest.NewRecorder()
	h.ServeHTTP(rr304, req304)
	if rr304.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified, got %d", rr304.Code)
	}

	// 8. Admin sets server default to ja (rev 1 -> 2); member sets own preference to en; admin follows default.
	if rr := doJSON(t, h, http.MethodPut, "/api/admin/localization/default", adminTok, map[string]any{
		"locale":            "ja",
		"expected_revision": int64(1),
	}); rr.Code != http.StatusOK {
		t.Fatalf("expected 200 set default, got %d: %s", rr.Code, rr.Body.String())
	}
	if rr := doJSON(t, h, http.MethodPut, "/api/localization/preference", memberTok, map[string]any{"locale": "en"}); rr.Code != http.StatusOK {
		t.Fatalf("expected 200 member preference en, got %d", rr.Code)
	}
	// Member selecting unavailable locale fails with 400.
	if rr := doJSON(t, h, http.MethodPut, "/api/localization/preference", memberTok, map[string]any{"locale": "fr"}); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 unavailable preference, got %d", rr.Code)
	}

	// Verify two-account isolation and persisted reference_keys in /api/localization/inventory.
	adminInvRR := doJSON(t, h, http.MethodGet, "/api/localization/inventory", adminTok, nil)
	memberInvRR := doJSON(t, h, http.MethodGet, "/api/localization/inventory", memberTok, nil)
	var adminInv, memberInv struct {
		ServerDefault string `json:"server_default"`
		Packs         []struct {
			Locale         string `json:"locale"`
			TranslatedKeys int    `json:"translated_keys"`
			ReferenceKeys  int    `json:"reference_keys"`
		} `json:"packs"`
		Resolution struct {
			EffectiveLocale string `json:"effective_locale"`
			ShowSelector    bool   `json:"show_selector"`
		} `json:"resolution"`
	}
	_ = json.Unmarshal(adminInvRR.Body.Bytes(), &adminInv)
	_ = json.Unmarshal(memberInvRR.Body.Bytes(), &memberInv)
	if adminInv.Resolution.EffectiveLocale != "ja" || memberInv.Resolution.EffectiveLocale != "en" || !memberInv.Resolution.ShowSelector {
		t.Fatalf("account isolation mismatch: admin=%+v member=%+v", adminInv, memberInv)
	}
	if len(adminInv.Packs) != 1 || adminInv.Packs[0].ReferenceKeys != expectedRefCount || adminInv.Packs[0].TranslatedKeys != 2 {
		t.Fatalf("expected persisted pack reference_keys=%d translated_keys=2, got %+v", expectedRefCount, adminInv.Packs)
	}

	// 9. Stale expected_revision on DELETE returns 409; valid revision deletes and resets default to en.
	if rr := doJSON(t, h, http.MethodDelete, "/api/admin/localization/packs/ja?expected_revision=1", adminTok, nil); rr.Code != http.StatusConflict {
		t.Fatalf("expected 409 on stale delete revision, got %d", rr.Code)
	}
	delRR := doJSON(t, h, http.MethodDelete, "/api/admin/localization/packs/ja?expected_revision=2", adminTok, nil)
	if delRR.Code != http.StatusOK {
		t.Fatalf("expected 200 delete, got %d: %s", delRR.Code, delRR.Body.String())
	}
	var delResp struct {
		Revision      int64  `json:"revision"`
		ServerDefault string `json:"server_default"`
	}
	_ = json.Unmarshal(delRR.Body.Bytes(), &delResp)
	if delResp.Revision != 3 || delResp.ServerDefault != "en" {
		t.Fatalf("expected atomic default reset to en at rev 3, got %+v", delResp)
	}

	// 10. Audit log contains localization operations without leaking translation text.
	logs, err := srv.store.ListAuditLogs(20)
	if err != nil {
		t.Fatalf("ListAuditLogs: %v", err)
	}
	foundInstall := false
	for _, entry := range logs {
		if entry.Action == "localization.pack.install" && entry.Outcome == "allow" {
			foundInstall = true
		}
		if entry.Detail == "設定" {
			t.Fatalf("audit log must not record arbitrary translation text")
		}
	}
	if !foundInstall {
		t.Fatalf("expected localization.pack.install allow entry in audit logs")
	}
}
