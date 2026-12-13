package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"hypercord/server/internal/localization"
	"hypercord/server/internal/store"
)

const (
	// coreLocalizationSchemaVersion is the current Core language-pack schema compatibility version.
	coreLocalizationSchemaVersion = 1
	maxLocalizationRequestBytes   = localization.MaxPackBytes + 16*1024
)

func (s *Server) handleGetLocalizationInventory(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	inv, err := s.store.GetLocalizationInventory(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load localization inventory")
		return
	}
	pref, err := s.store.GetUserLocalePreference(r.Context(), userID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load locale preference")
		return
	}
	installedLocales := make([]string, 0, len(inv.Packs))
	for _, p := range inv.Packs {
		installedLocales = append(installedLocales, p.Locale)
	}
	res := localization.ResolveLocale(installedLocales, inv.ServerDefault, pref)
	writeJSON(w, http.StatusOK, map[string]any{
		"revision":        inv.Revision,
		"server_default":  inv.ServerDefault,
		"packs":           inv.Packs,
		"user_preference": pref,
		"resolution":      res,
	})
}

func (s *Server) handleGetLanguagePack(w http.ResponseWriter, r *http.Request) {
	rawLocale := strings.TrimSpace(r.PathValue("locale"))
	pack, err := s.store.GetLanguagePackByLocale(r.Context(), rawLocale)
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "language pack not found")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load language pack")
		return
	}

	etag := `"` + pack.ContentDigest + `"`
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, max-age=300")
	w.Header().Set("X-Localization-Revision", strconv.FormatInt(pack.Revision, 10))
	w.Header().Set("X-Content-Digest", pack.ContentDigest)

	if strings.TrimSpace(r.Header.Get("If-None-Match")) == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(pack.CanonicalJSON))
}

func (s *Server) handleSetUserLocalePreference(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	var req struct {
		Locale string `json:"locale"`
	}
	if err := decodeJSONBody(w, r, &req, 4*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}

	saved, err := s.store.SetUserLocalePreference(r.Context(), userID, strings.TrimSpace(req.Locale))
	if errors.Is(err, store.ErrLocaleUnavailable) {
		writeErr(w, http.StatusBadRequest, "locale_unavailable")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to save locale preference")
		return
	}

	inv, err := s.store.GetLocalizationInventory(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load localization inventory")
		return
	}
	installedLocales := make([]string, 0, len(inv.Packs))
	for _, p := range inv.Packs {
		installedLocales = append(installedLocales, p.Locale)
	}
	res := localization.ResolveLocale(installedLocales, inv.ServerDefault, saved)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"revision":        inv.Revision,
		"user_preference": saved,
		"resolution":      res,
	})
}

// Preview validates the same canonical bytes as install without changing inventory.
func (s *Server) handleAdminPreviewLanguagePack(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		s.auditLog(r, userID, role, "localization.pack.preview", "", "deny", "admin_only")
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}
	var req struct {
		Pack json.RawMessage `json:"pack"`
	}
	if err := decodeJSONBody(w, r, &req, maxLocalizationRequestBytes); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	validated, err := localization.ParseAndValidatePack(req.Pack, localization.CoreEnglishReference(), coreLocalizationSchemaVersion)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !validated.Metadata().LocalOrigin {
		writeErr(w, http.StatusBadRequest, "publisher verification is not available; only explicitly approved local-origin packs are supported")
		return
	}
	inv, err := s.store.GetLocalizationInventory(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to load localization inventory")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{
		"revision": inv.Revision,
		"pack": struct {
			localization.PackMetadata
			ContentDigest  string `json:"content_digest"`
			TranslatedKeys int    `json:"translated_keys"`
			ReferenceKeys  int    `json:"reference_keys"`
		}{validated.Metadata(), validated.ContentDigest(), validated.TranslatedKeys(), validated.ReferenceKeys()},
	})
}

func (s *Server) handleAdminInstallLanguagePack(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		s.auditLog(r, userID, role, "localization.pack.install", "", "deny", "admin_only")
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}

	var req struct {
		Pack               json.RawMessage `json:"pack"`
		ExpectedRevision   *int64          `json:"expected_revision"`
		ExpectedDigest     string          `json:"expected_digest"`
		Replace            bool            `json:"replace"`
		ApproveLocalOrigin bool            `json:"approve_local_origin"`
	}
	if err := decodeJSONBody(w, r, &req, maxLocalizationRequestBytes); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	if len(req.Pack) == 0 {
		writeErr(w, http.StatusBadRequest, "pack payload is required")
		return
	}

	validated, err := localization.ParseAndValidatePack(req.Pack, localization.CoreEnglishReference(), coreLocalizationSchemaVersion)
	if err != nil {
		s.auditLog(r, userID, role, "localization.pack.install", "", "deny", "validation_failed")
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	// Until a publisher verification mechanism is integrated, do not treat a
	// publisher label as proof of authenticity.
	if !validated.Metadata().LocalOrigin {
		s.auditLog(r, userID, role, "localization.pack.install", validated.Metadata().Locale, "deny", "publisher_unverified")
		writeErr(w, http.StatusBadRequest, "publisher verification is not available; only explicitly approved local-origin packs are supported")
		return
	}
	if !req.ApproveLocalOrigin {
		s.auditLog(r, userID, role, "localization.pack.install", validated.Metadata().Locale, "deny", "local_origin_unapproved")
		writeErr(w, http.StatusBadRequest, "local_origin pack requires explicit approve_local_origin confirmation")
		return
	}
	if expected := strings.ToLower(strings.TrimSpace(req.ExpectedDigest)); expected != validated.ContentDigest() {
		s.auditLog(r, userID, role, "localization.pack.install", validated.Metadata().Locale, "deny", "digest_mismatch")
		writeErr(w, http.StatusBadRequest, "expected_digest does not match canonical pack content digest")
		return
	}

	if req.ExpectedRevision == nil || *req.ExpectedRevision < 0 {
		writeErr(w, http.StatusBadRequest, "expected_revision is required")
		return
	}
	expectedRev := *req.ExpectedRevision

	rec, nextRev, err := s.store.UpsertLanguagePack(r.Context(), validated, userID, expectedRev, req.Replace)
	if errors.Is(err, store.ErrConflict) {
		s.auditLog(r, userID, role, "localization.pack.install", validated.Metadata().Locale, "deny", "conflict")
		writeErr(w, http.StatusConflict, "revision conflict or pack already installed")
		return
	}
	if err != nil {
		s.auditLog(r, userID, role, "localization.pack.install", validated.Metadata().Locale, "error", "persist_failed")
		writeErr(w, http.StatusInternalServerError, "failed to persist language pack")
		return
	}

	s.auditLog(
		r, userID, role,
		"localization.pack.install",
		rec.Locale,
		"allow",
		fmt.Sprintf("pkg=%s ver=%s rev=%d digest=%s", rec.PackageID, rec.Version, nextRev, rec.ContentDigest[:16]),
	)
	writeJSON(w, http.StatusCreated, map[string]any{
		"ok":       true,
		"revision": nextRev,
		"pack":     rec,
	})
}

func (s *Server) handleAdminDeleteLanguagePack(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		s.auditLog(r, userID, role, "localization.pack.delete", "", "deny", "admin_only")
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}

	rawLocale := strings.TrimSpace(r.PathValue("locale"))
	expectedRev := int64(-1)
	if revStr := strings.TrimSpace(r.URL.Query().Get("expected_revision")); revStr != "" {
		parsed, err := strconv.ParseInt(revStr, 10, 64)
		if err != nil || parsed < 0 {
			writeErr(w, http.StatusBadRequest, "invalid expected_revision")
			return
		}
		expectedRev = parsed
	}

	newDef, nextRev, err := s.store.DeleteLanguagePack(r.Context(), rawLocale, userID, expectedRev)
	if errors.Is(err, store.ErrConflict) {
		s.auditLog(r, userID, role, "localization.pack.delete", rawLocale, "deny", "conflict")
		writeErr(w, http.StatusConflict, "revision conflict")
		return
	}
	if errors.Is(err, store.ErrNotFound) {
		writeErr(w, http.StatusNotFound, "language pack not found")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to delete language pack")
		return
	}

	s.auditLog(
		r, userID, role,
		"localization.pack.delete",
		rawLocale,
		"allow",
		fmt.Sprintf("rev=%d default=%s", nextRev, newDef),
	)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"revision":       nextRev,
		"server_default": newDef,
	})
}

func (s *Server) handleAdminSetDefaultLocale(w http.ResponseWriter, r *http.Request) {
	userID, _ := r.Context().Value(ctxUserID).(string)
	role, _ := r.Context().Value(ctxRole).(string)
	if role != "admin" {
		s.auditLog(r, userID, role, "localization.default.update", "", "deny", "admin_only")
		writeErr(w, http.StatusForbidden, "admin only")
		return
	}

	var req struct {
		Locale           string `json:"locale"`
		ExpectedRevision *int64 `json:"expected_revision"`
	}
	if err := decodeJSONBody(w, r, &req, 4*1024); err != nil {
		writeJSONDecodeError(w, err)
		return
	}
	expectedRev := int64(-1)
	if req.ExpectedRevision != nil {
		expectedRev = *req.ExpectedRevision
	}

	def, nextRev, err := s.store.SetServerDefaultLocale(r.Context(), strings.TrimSpace(req.Locale), userID, expectedRev)
	if errors.Is(err, store.ErrConflict) {
		s.auditLog(r, userID, role, "localization.default.update", req.Locale, "deny", "conflict")
		writeErr(w, http.StatusConflict, "revision conflict")
		return
	}
	if errors.Is(err, store.ErrLocaleUnavailable) {
		s.auditLog(r, userID, role, "localization.default.update", req.Locale, "deny", "locale_unavailable")
		writeErr(w, http.StatusBadRequest, "locale_unavailable")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to update default locale")
		return
	}

	s.auditLog(
		r, userID, role,
		"localization.default.update",
		def,
		"allow",
		fmt.Sprintf("rev=%d", nextRev),
	)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"revision":       nextRev,
		"server_default": def,
	})
}
