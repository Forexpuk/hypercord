package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"hypercord/server/internal/localization"
)

// ErrLocaleUnavailable indicates an attempt to select a locale that is not
// currently installed as a compatible Core language pack (and is not "en").
var ErrLocaleUnavailable = errors.New("locale is not installed or available")

// LanguagePackRecord is the stored metadata for an installed data-only Core language pack.
type LanguagePackRecord struct {
	Locale            string `json:"locale"`
	PackageID         string `json:"package_id"`
	Version           string `json:"version"`
	DisplayName       string `json:"display_name"`
	Direction         string `json:"direction"`
	CoreSchemaVersion int    `json:"core_schema_version"`
	Publisher         string `json:"publisher,omitempty"`
	LocalOrigin       bool   `json:"local_origin,omitempty"`
	ContentDigest     string `json:"content_digest"`
	TranslatedKeys    int    `json:"translated_keys"`
	ReferenceKeys     int    `json:"reference_keys"`
	InstalledBy       string `json:"installed_by"`
	InstalledAt       int64  `json:"installed_at"`
	UpdatedAt         int64  `json:"updated_at"`
}

// LanguagePackResource bundles a stored pack's metadata, canonical JSON catalog,
// and the inventory revision at which it was read.
type LanguagePackResource struct {
	LanguagePackRecord
	Revision      int64  `json:"revision"`
	CanonicalJSON string `json:"-"`
}

// LocalizationInventory is the atomic server-owned view of installed Core language packs.
type LocalizationInventory struct {
	Revision      int64                `json:"revision"`
	ServerDefault string               `json:"server_default"`
	Packs         []LanguagePackRecord `json:"packs"`
}

func (s *Store) readLocalizationStateTx(ctx context.Context, tx *sql.Tx) (defaultLocale string, revision int64, err error) {
	err = tx.QueryRowContext(ctx, `SELECT default_locale, revision FROM localization_state WHERE id = 1`).Scan(&defaultLocale, &revision)
	if errors.Is(err, sql.ErrNoRows) {
		return localization.EnglishLocale, 0, nil
	}
	return defaultLocale, revision, err
}

// GetLocalizationInventory returns the current server revision, default locale,
// and metadata of all installed Core language packs in a consistent read transaction.
func (s *Store) GetLocalizationInventory(ctx context.Context) (*LocalizationInventory, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	defLoc, rev, err := s.readLocalizationStateTx(ctx, tx)
	if err != nil {
		return nil, err
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT locale, package_id, version, display_name, direction, core_schema_version,
		       publisher, local_origin, content_digest, translated_keys, reference_keys,
		       installed_by, installed_at, updated_at
		FROM language_packs
		ORDER BY locale ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	packs := make([]LanguagePackRecord, 0)
	for rows.Next() {
		var rec LanguagePackRecord
		var localOrigin int
		if err := rows.Scan(
			&rec.Locale,
			&rec.PackageID,
			&rec.Version,
			&rec.DisplayName,
			&rec.Direction,
			&rec.CoreSchemaVersion,
			&rec.Publisher,
			&localOrigin,
			&rec.ContentDigest,
			&rec.TranslatedKeys,
			&rec.ReferenceKeys,
			&rec.InstalledBy,
			&rec.InstalledAt,
			&rec.UpdatedAt,
		); err != nil {
			return nil, err
		}
		rec.LocalOrigin = localOrigin != 0
		packs = append(packs, rec)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return &LocalizationInventory{
		Revision:      rev,
		ServerDefault: defLoc,
		Packs:         packs,
	}, nil
}

// GetLanguagePackByLocale returns the validated canonical JSON and metadata for
// an installed locale along with the inventory revision.
func (s *Store) GetLanguagePackByLocale(ctx context.Context, rawLocale string) (*LanguagePackResource, error) {
	loc, ok := localization.CanonicalLocale(rawLocale)
	if !ok || loc == localization.EnglishLocale {
		return nil, ErrNotFound
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	_, rev, err := s.readLocalizationStateTx(ctx, tx)
	if err != nil {
		return nil, err
	}

	var res LanguagePackResource
	var localOrigin int
	err = tx.QueryRowContext(ctx, `
		SELECT locale, package_id, version, display_name, direction, core_schema_version,
		       publisher, local_origin, content_digest, canonical_json,
		       translated_keys, reference_keys, installed_by, installed_at, updated_at
		FROM language_packs
		WHERE locale = ?
	`, loc).Scan(
		&res.Locale,
		&res.PackageID,
		&res.Version,
		&res.DisplayName,
		&res.Direction,
		&res.CoreSchemaVersion,
		&res.Publisher,
		&localOrigin,
		&res.ContentDigest,
		&res.CanonicalJSON,
		&res.TranslatedKeys,
		&res.ReferenceKeys,
		&res.InstalledBy,
		&res.InstalledAt,
		&res.UpdatedAt,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	res.LocalOrigin = localOrigin != 0
	res.Revision = rev
	return &res, nil
}

// UpsertLanguagePack atomically installs or replaces a validated Core language pack.
// If expectedRevision >= 0 and does not match the current revision, ErrConflict is returned.
// If a pack already exists for the same locale and replaceExisting is false, ErrConflict is returned.
// Installing or replacing a pack never changes the administrator's server default locale.
func (s *Store) UpsertLanguagePack(
	ctx context.Context,
	pack *localization.ValidatedPack,
	actorID string,
	expectedRevision int64,
	replaceExisting bool,
) (*LanguagePackRecord, int64, error) {
	if pack == nil {
		return nil, 0, errors.New("validated pack is required")
	}

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = tx.Rollback() }()

	_, curRev, err := s.readLocalizationStateTx(ctx, tx)
	if err != nil {
		return nil, 0, err
	}
	if expectedRevision >= 0 && curRev != expectedRevision {
		return nil, curRev, ErrConflict
	}

	var existingInstalledAt int64
	var existingPkgID string
	err = tx.QueryRowContext(ctx, `SELECT package_id, installed_at FROM language_packs WHERE locale = ?`, pack.Metadata().Locale).Scan(&existingPkgID, &existingInstalledAt)
	hasExisting := err == nil
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, curRev, err
	}
	if hasExisting && !replaceExisting {
		return nil, curRev, ErrConflict
	}

	// Ensure package_id is not bound to a different locale.
	var otherLocale string
	err = tx.QueryRowContext(ctx, `SELECT locale FROM language_packs WHERE package_id = ? AND locale != ?`, pack.Metadata().PackageID, pack.Metadata().Locale).Scan(&otherLocale)
	if err == nil {
		return nil, curRev, ErrConflict
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, curRev, err
	}

	now := time.Now().Unix()
	installedAt := now
	if hasExisting && existingInstalledAt > 0 {
		installedAt = existingInstalledAt
	}
	localOriginInt := 0
	if pack.Metadata().LocalOrigin {
		localOriginInt = 1
	}

	if hasExisting {
		_, err = tx.ExecContext(ctx, `
			UPDATE language_packs
			SET package_id = ?, version = ?, display_name = ?, direction = ?,
			    core_schema_version = ?, publisher = ?, local_origin = ?,
			    content_digest = ?, canonical_json = ?, translated_keys = ?,
			    reference_keys = ?, installed_by = ?, updated_at = ?
			WHERE locale = ?
		`,
			pack.Metadata().PackageID,
			pack.Metadata().Version,
			pack.Metadata().DisplayName,
			pack.Metadata().Direction,
			pack.Metadata().CoreSchemaVersion,
			pack.Metadata().Publisher,
			localOriginInt,
			pack.ContentDigest(),
			string(pack.CanonicalJSON()),
			pack.TranslatedKeys(),
			pack.ReferenceKeys(),
			actorID,
			now,
			pack.Metadata().Locale,
		)
	} else {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO language_packs (
				locale, package_id, version, display_name, direction, core_schema_version,
				publisher, local_origin, content_digest, canonical_json,
				translated_keys, reference_keys, installed_by, installed_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`,
			pack.Metadata().Locale,
			pack.Metadata().PackageID,
			pack.Metadata().Version,
			pack.Metadata().DisplayName,
			pack.Metadata().Direction,
			pack.Metadata().CoreSchemaVersion,
			pack.Metadata().Publisher,
			localOriginInt,
			pack.ContentDigest(),
			string(pack.CanonicalJSON()),
			pack.TranslatedKeys(),
			pack.ReferenceKeys(),
			actorID,
			installedAt,
			now,
		)
	}
	if err != nil {
		return nil, curRev, fmt.Errorf("persist language pack: %w", err)
	}

	nextRev := curRev + 1
	if _, err := tx.ExecContext(ctx, `
		UPDATE localization_state
		SET revision = ?, updated_by = ?, updated_at = ?
		WHERE id = 1
	`, nextRev, actorID, now); err != nil {
		return nil, curRev, err
	}

	if err := tx.Commit(); err != nil {
		return nil, curRev, err
	}

	rec := &LanguagePackRecord{
		Locale:            pack.Metadata().Locale,
		PackageID:         pack.Metadata().PackageID,
		Version:           pack.Metadata().Version,
		DisplayName:       pack.Metadata().DisplayName,
		Direction:         pack.Metadata().Direction,
		CoreSchemaVersion: pack.Metadata().CoreSchemaVersion,
		Publisher:         pack.Metadata().Publisher,
		LocalOrigin:       pack.Metadata().LocalOrigin,
		ContentDigest:     pack.ContentDigest(),
		TranslatedKeys:    pack.TranslatedKeys(),
		ReferenceKeys:     pack.ReferenceKeys(),
		InstalledBy:       actorID,
		InstalledAt:       installedAt,
		UpdatedAt:         now,
	}
	return rec, nextRev, nil
}

// DeleteLanguagePack atomically removes an installed language pack, resets
// server default to "en" if the removed locale was the server default, and
// increments the inventory revision.
func (s *Store) DeleteLanguagePack(
	ctx context.Context,
	rawLocale string,
	actorID string,
	expectedRevision int64,
) (newDefault string, nextRev int64, err error) {
	loc, ok := localization.CanonicalLocale(rawLocale)
	if !ok || loc == localization.EnglishLocale {
		return "", 0, ErrNotFound
	}

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = tx.Rollback() }()

	defLoc, curRev, err := s.readLocalizationStateTx(ctx, tx)
	if err != nil {
		return "", 0, err
	}
	if expectedRevision >= 0 && curRev != expectedRevision {
		return defLoc, curRev, ErrConflict
	}

	res, err := tx.ExecContext(ctx, `DELETE FROM language_packs WHERE locale = ?`, loc)
	if err != nil {
		return defLoc, curRev, err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return defLoc, curRev, err
	}
	if affected == 0 {
		return defLoc, curRev, ErrNotFound
	}

	newDefault = defLoc
	if defLoc == loc {
		newDefault = localization.EnglishLocale
	}
	nextRev = curRev + 1
	now := time.Now().Unix()

	if _, err := tx.ExecContext(ctx, `
		UPDATE localization_state
		SET default_locale = ?, revision = ?, updated_by = ?, updated_at = ?
		WHERE id = 1
	`, newDefault, nextRev, actorID, now); err != nil {
		return defLoc, curRev, err
	}

	if err := tx.Commit(); err != nil {
		return defLoc, curRev, err
	}
	return newDefault, nextRev, nil
}

// SetServerDefaultLocale atomically updates the configured server default locale.
// Only "en" or an installed Core language pack locale may be selected.
func (s *Store) SetServerDefaultLocale(
	ctx context.Context,
	rawLocale string,
	actorID string,
	expectedRevision int64,
) (string, int64, error) {
	loc, ok := localization.CanonicalLocale(rawLocale)
	if !ok {
		return "", 0, ErrLocaleUnavailable
	}

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", 0, err
	}
	defer func() { _ = tx.Rollback() }()

	defLoc, curRev, err := s.readLocalizationStateTx(ctx, tx)
	if err != nil {
		return "", 0, err
	}
	if expectedRevision >= 0 && curRev != expectedRevision {
		return defLoc, curRev, ErrConflict
	}

	if loc != localization.EnglishLocale {
		var exists int
		err = tx.QueryRowContext(ctx, `SELECT 1 FROM language_packs WHERE locale = ?`, loc).Scan(&exists)
		if errors.Is(err, sql.ErrNoRows) {
			return defLoc, curRev, ErrLocaleUnavailable
		}
		if err != nil {
			return defLoc, curRev, err
		}
	}

	nextRev := curRev + 1
	now := time.Now().Unix()
	if _, err := tx.ExecContext(ctx, `
		UPDATE localization_state
		SET default_locale = ?, revision = ?, updated_by = ?, updated_at = ?
		WHERE id = 1
	`, loc, nextRev, actorID, now); err != nil {
		return defLoc, curRev, err
	}

	if err := tx.Commit(); err != nil {
		return defLoc, curRev, err
	}
	return loc, nextRev, nil
}

// GetUserLocalePreference returns the saved explicit locale preference for userID,
// or "" if the user follows the server default. Dormant unavailable preferences
// remain readable.
func (s *Store) GetUserLocalePreference(ctx context.Context, userID string) (string, error) {
	var loc string
	err := s.DB.QueryRowContext(ctx, `SELECT locale FROM user_locale_preferences WHERE user_id = ?`, userID).Scan(&loc)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return loc, nil
}

// SetUserLocalePreference persists an account-scoped locale preference.
// An empty rawLocale clears the explicit preference ("follow server default").
// Explicit selection of an unavailable locale is refused with ErrLocaleUnavailable.
func (s *Store) SetUserLocalePreference(ctx context.Context, userID, rawLocale string) (string, error) {
	if rawLocale == "" {
		if _, err := s.DB.ExecContext(ctx, `DELETE FROM user_locale_preferences WHERE user_id = ?`, userID); err != nil {
			return "", err
		}
		return "", nil
	}

	loc, ok := localization.CanonicalLocale(rawLocale)
	if !ok {
		return "", ErrLocaleUnavailable
	}

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback() }()

	if loc != localization.EnglishLocale {
		var exists int
		err = tx.QueryRowContext(ctx, `SELECT 1 FROM language_packs WHERE locale = ?`, loc).Scan(&exists)
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrLocaleUnavailable
		}
		if err != nil {
			return "", err
		}
	}

	now := time.Now().Unix()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO user_locale_preferences (user_id, locale, updated_at)
		VALUES (?, ?, ?)
		ON CONFLICT(user_id) DO UPDATE SET locale = excluded.locale, updated_at = excluded.updated_at
	`, userID, loc, now); err != nil {
		return "", err
	}

	if err := tx.Commit(); err != nil {
		return "", err
	}
	return loc, nil
}
