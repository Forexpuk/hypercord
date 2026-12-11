package store

import (
	"context"
	"errors"
	"testing"

	"hypercord/server/internal/localization"
)

func makeValidatedPack(t *testing.T, pkgID, version, locale, displayName string) *localization.ValidatedPack {
	t.Helper()
	raw := []byte(`{
		"schema_version": 1,
		"package_id": "` + pkgID + `",
		"version": "` + version + `",
		"locale": "` + locale + `",
		"display_name": "` + displayName + `",
		"direction": "ltr",
		"core_schema_version": 1,
		"local_origin": true,
		"messages": {
			"settings.title": "Translated ` + locale + `"
		}
	}`)
	ref := map[string]string{"settings.title": "Settings"}
	pack, err := localization.ParseAndValidatePack(raw, ref, 1)
	if err != nil {
		t.Fatalf("ParseAndValidatePack failed: %v", err)
	}
	return pack
}

func TestLanguagePackLifecycleAndAtomicity(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	st, err := Open(dir)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer st.Close()

	// 1. Initial empty inventory defaults to English at revision 0.
	inv, err := st.GetLocalizationInventory(ctx)
	if err != nil {
		t.Fatalf("GetLocalizationInventory failed: %v", err)
	}
	if inv.Revision != 0 || inv.ServerDefault != "en" || len(inv.Packs) != 0 {
		t.Fatalf("unexpected initial inventory: %+v", inv)
	}

	// 2. Setting server default to an uninstalled locale fails and preserves state.
	if _, _, err := st.SetServerDefaultLocale(ctx, "ja", "admin-1", 0); !errors.Is(err, ErrLocaleUnavailable) {
		t.Fatalf("expected ErrLocaleUnavailable, got %v", err)
	}

	// 3. Install Japanese pack at revision 0 -> revision 1.
	jaV1 := makeValidatedPack(t, "community.ja", "1.0.0", "ja", "日本語")
	rec, rev, err := st.UpsertLanguagePack(ctx, jaV1, "admin-1", 0, false)
	if err != nil {
		t.Fatalf("UpsertLanguagePack failed: %v", err)
	}
	if rev != 1 || rec.Locale != "ja" || rec.ContentDigest != jaV1.ContentDigest() {
		t.Fatalf("unexpected install result: rev=%d rec=%+v", rev, rec)
	}

	// 4. Stale expectedRevision is rejected with ErrConflict and retains prior state.
	jaV2 := makeValidatedPack(t, "community.ja", "1.1.0", "ja", "日本語")
	if _, _, err := st.UpsertLanguagePack(ctx, jaV2, "admin-1", 0, true); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict on stale revision, got %v", err)
	}

	// 5. Ambiguous replacement without replaceExisting=true is rejected.
	if _, _, err := st.UpsertLanguagePack(ctx, jaV2, "admin-1", 1, false); !errors.Is(err, ErrConflict) {
		t.Fatalf("expected ErrConflict without replaceExisting, got %v", err)
	}

	// 6. Explicit replacement succeeds and bumps revision to 2 while keeping default "en".
	rec2, rev, err := st.UpsertLanguagePack(ctx, jaV2, "admin-1", 1, true)
	if err != nil {
		t.Fatalf("replace failed: %v", err)
	}
	if rev != 2 || rec2.Version != "1.1.0" {
		t.Fatalf("unexpected replace result: rev=%d rec=%+v", rev, rec2)
	}

	// 7. Set server default to "ja" -> revision 3.
	def, rev, err := st.SetServerDefaultLocale(ctx, "ja", "admin-1", 2)
	if err != nil || def != "ja" || rev != 3 {
		t.Fatalf("SetServerDefaultLocale failed: def=%q rev=%d err=%v", def, rev, err)
	}

	// 8. User preferences: two accounts isolated, explicit unavailable refused.
	if _, err := st.SetUserLocalePreference(ctx, "user-1", "ja"); err != nil {
		t.Fatalf("SetUserLocalePreference(user-1, ja) failed: %v", err)
	}
	if _, err := st.SetUserLocalePreference(ctx, "user-2", "en"); err != nil {
		t.Fatalf("SetUserLocalePreference(user-2, en) failed: %v", err)
	}
	if _, err := st.SetUserLocalePreference(ctx, "user-2", "fr"); !errors.Is(err, ErrLocaleUnavailable) {
		t.Fatalf("expected ErrLocaleUnavailable for unavailable locale fr, got %v", err)
	}

	// 9. Deleting active server-default pack atomically resets default to "en" and bumps revision to 4.
	newDef, rev, err := st.DeleteLanguagePack(ctx, "ja", "admin-1", 3)
	if err != nil || newDef != "en" || rev != 4 {
		t.Fatalf("DeleteLanguagePack failed: newDef=%q rev=%d err=%v", newDef, rev, err)
	}

	// 10. Dormant preference for user-1 remains readable after pack deletion.
	pref1, err := st.GetUserLocalePreference(ctx, "user-1")
	if err != nil || pref1 != "ja" {
		t.Fatalf("expected dormant preference ja for user-1, got %q (err=%v)", pref1, err)
	}

	// 11. Reinstalling "ja" does not silently change administrator's default back from "en".
	_, rev, err = st.UpsertLanguagePack(ctx, jaV2, "admin-1", 4, false)
	if err != nil || rev != 5 {
		t.Fatalf("reinstall failed: rev=%d err=%v", rev, err)
	}
	inv, err = st.GetLocalizationInventory(ctx)
	if err != nil || inv.ServerDefault != "en" || inv.Revision != 5 || len(inv.Packs) != 1 {
		t.Fatalf("unexpected inventory after reinstall: %+v (err=%v)", inv, err)
	}

	// 12. Reopening SQLite preserves revision, packs, default, and user preferences across restart.
	if err := st.Close(); err != nil {
		t.Fatalf("Close failed: %v", err)
	}
	st2, err := Open(dir)
	if err != nil {
		t.Fatalf("re-Open failed: %v", err)
	}
	defer st2.Close()

	inv2, err := st2.GetLocalizationInventory(ctx)
	if err != nil || inv2.Revision != 5 || inv2.ServerDefault != "en" || len(inv2.Packs) != 1 {
		t.Fatalf("unexpected inventory after restart: %+v (err=%v)", inv2, err)
	}
	res, err := st2.GetLanguagePackByLocale(ctx, "ja")
	if err != nil || res.ContentDigest != jaV2.ContentDigest() || res.Revision != 5 {
		t.Fatalf("GetLanguagePackByLocale after restart failed: %+v (err=%v)", res, err)
	}
	pref2, err := st2.GetUserLocalePreference(ctx, "user-2")
	if err != nil || pref2 != "en" {
		t.Fatalf("expected user-2 preference en after restart, got %q (err=%v)", pref2, err)
	}
}
