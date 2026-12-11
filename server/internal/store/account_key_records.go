package store

import (
	"bytes"
	"database/sql"
	"errors"

	"hypercord/server/internal/e2ee"
)

// SetUserKeyRecord installs the first client-signed account key record
// or upgrades generation 1 to generation 2 when an already-registered ML-KEM
// key must be included. Identity/authentication-key replacement is unsupported.
func (s *Store) SetUserKeyRecord(userID string, generation int64, signature []byte) error {
	if userID == "" || (generation != 1 && generation != 2) || len(signature) != 64 {
		return ErrConflict
	}
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	var currentGeneration int64
	var isBot int
	var currentSignature, pqcPublicKey, authPub, identityPub []byte
	var currentSigner string
	if err := tx.QueryRow(
		`SELECT key_generation, key_record_signature, key_record_signer_user_id, is_bot, pqc_kem_pubkey, auth_pubkey, identity_pubkey FROM users WHERE user_id = ?`, userID,
	).Scan(&currentGeneration, &currentSignature, &currentSigner, &isBot, &pqcPublicKey, &authPub, &identityPub); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if currentSignature == nil {
		currentSignature = []byte{}
	}
	if isBot != 0 || (generation == 1 && len(pqcPublicKey) != 0) || (generation == 2 && len(pqcPublicKey) != 1568) || (currentSigner != "" && currentSigner != userID) {
		return ErrConflict
	}
	if e2ee.VerifyAccountKeyRecord(userID, uint64(generation), authPub, identityPub, pqcPublicKey, signature) != nil {
		return ErrConflict
	}
	if currentGeneration == generation && bytes.Equal(currentSignature, signature) {
		if currentSigner == userID {
			return tx.Commit()
		}
		if currentSigner != "" {
			return ErrConflict
		}
		if _, err := tx.Exec(`UPDATE users SET key_record_signer_user_id = user_id WHERE user_id = ? AND key_generation = ? AND key_record_signature = ? AND key_record_signer_user_id = ''`, userID, generation, signature); err != nil {
			return err
		}
		return tx.Commit()
	}
	previousGenerationVerified := currentGeneration == 1 && len(currentSignature) == 64 && len(pqcPublicKey) == 1568 &&
		e2ee.VerifyAccountKeyRecord(userID, 1, authPub, identityPub, nil, currentSignature) == nil
	allowedUpgrade := previousGenerationVerified && generation == 2
	initialEnrollment := currentGeneration == 0 && len(currentSignature) == 0
	if !initialEnrollment && !allowedUpgrade {
		return ErrConflict
	}
	res, err := tx.Exec(
		`UPDATE users SET key_generation = ?, key_record_signature = ?, key_record_signer_user_id = user_id WHERE user_id = ? AND is_bot = 0 AND key_generation = ? AND key_record_signature = ? AND key_record_signer_user_id = ?`,
		generation, signature, userID, currentGeneration, currentSignature, currentSigner,
	)
	if err != nil {
		return err
	}
	updated, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if updated != 1 {
		return ErrConflict
	}
	return tx.Commit()
}

// SetBotKeyRecord stores an immutable owner-signed bot identity-key record.
// A bot key may be enrolled once; changing the identity key clears the record
// and requires a new owner attestation before any room-key grant is accepted.
func (s *Store) SetBotKeyRecord(botUserID, ownerUserID string, generation int64, signature []byte) error {
	if botUserID == "" || ownerUserID == "" || botUserID == ownerUserID || generation != 1 || len(signature) != 64 {
		return ErrConflict
	}
	tx, err := s.DB.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var storedOwner string
	var hasClientKey, currentGeneration int64
	var currentSignature, identityPub, pqcPub []byte
	var currentSigner string
	if err := tx.QueryRow(`SELECT b.owner_user_id, b.has_client_e2ee_key, u.key_generation, u.key_record_signature, u.key_record_signer_user_id, u.identity_pubkey, u.pqc_kem_pubkey
		FROM bots b JOIN users u ON u.user_id = b.user_id WHERE b.user_id = ?`, botUserID).
		Scan(&storedOwner, &hasClientKey, &currentGeneration, &currentSignature, &currentSigner, &identityPub, &pqcPub); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if storedOwner != ownerUserID || hasClientKey != 1 || len(pqcPub) != 0 || e2ee.ValidateX25519PublicKey(identityPub) != nil {
		return ErrConflict
	}
	var ownerAuthPub, ownerIdentityPub, ownerPQCPub, ownerSignature []byte
	var ownerGeneration int64
	var ownerSigner, ownerRole string
	var ownerIsBot, ownerDisabled int
	if err := tx.QueryRow(`SELECT auth_pubkey, identity_pubkey, pqc_kem_pubkey, key_generation, key_record_signature, key_record_signer_user_id, role, is_bot, disabled
		FROM users WHERE user_id = ?`, ownerUserID).Scan(&ownerAuthPub, &ownerIdentityPub, &ownerPQCPub, &ownerGeneration, &ownerSignature, &ownerSigner, &ownerRole, &ownerIsBot, &ownerDisabled); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrConflict
		}
		return err
	}
	if ownerRole != "admin" || ownerIsBot != 0 || ownerDisabled != 0 || ownerSigner != ownerUserID ||
		e2ee.VerifyAccountKeyRecord(ownerUserID, uint64(ownerGeneration), ownerAuthPub, ownerIdentityPub, ownerPQCPub, ownerSignature) != nil ||
		e2ee.VerifyBotAccountKeyRecord(botUserID, ownerUserID, uint64(generation), ownerAuthPub, identityPub, pqcPub, signature) != nil {
		return ErrConflict
	}
	if currentGeneration == generation && currentSigner == ownerUserID && bytes.Equal(currentSignature, signature) {
		return tx.Commit()
	}
	if currentGeneration != 0 || len(currentSignature) != 0 || currentSigner != "" {
		return ErrConflict
	}
	res, err := tx.Exec(`UPDATE users SET key_generation = 1, key_record_signature = ?, key_record_signer_user_id = ?
		WHERE user_id = ? AND is_bot = 1 AND identity_pubkey = ? AND key_generation = 0 AND key_record_signature = X'' AND key_record_signer_user_id = ''`,
		signature, ownerUserID, botUserID, identityPub)
	if err != nil {
		return err
	}
	updated, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if updated != 1 {
		return ErrConflict
	}
	return tx.Commit()
}
