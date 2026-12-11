package store

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"sort"

	"hypercord/server/internal/e2ee"
)

type RoomKeyGrant struct {
	Epoch            int
	RecipientType    string
	RecipientID      string
	EncryptedRoomKey string
}

type RoomKeyGrantBatchProof struct {
	BatchID         string
	ActorUserID     string
	GrantHash       string
	Signature       []byte
	ActorAuthPubkey []byte
	CreatedAt       int64
	Recipients      []e2ee.RoomKeyGrantBatchRecipientProof
}

// SaveHistoricalRoomKeyGrantBatch persists an administrator-signed batch of
// immutable historical user/bot and MCP room-key grants in one transaction.
func (s *Store) SaveHistoricalRoomKeyGrantBatch(actorUserID, batchID string, signature []byte, grants []RoomKeyGrant, now int64) (bool, error) {
	if len(grants) == 0 || len(grants) > 2000 || len(signature) != 64 || now < 0 {
		return false, ErrConflict
	}

	// A proof is returned to its recipient and contains the complete signed
	// recipient set. Keep each batch scoped to one recipient identity so that
	// proving a grant never discloses another user's or MCP key's identifier.
	batchRecipientType, batchRecipientID := grants[0].RecipientType, grants[0].RecipientID
	recipients := make([]e2ee.RoomKeyGrantBatchRecipient, 0, len(grants))
	userKeys := make([]RoomKey, 0, len(grants))
	mcpKeys := make(map[string][]RoomKey)
	type grantIdentity struct {
		epoch       int
		typeName    string
		recipientID string
	}
	seen := make(map[grantIdentity]struct{}, len(grants))
	for _, grant := range grants {
		if grant.Epoch < 1 || grant.RecipientID == "" || grant.EncryptedRoomKey == "" || len(grant.EncryptedRoomKey) > 8192 {
			return false, ErrConflict
		}
		if grant.RecipientType != "user" && grant.RecipientType != "mcp" {
			return false, ErrConflict
		}
		if grant.RecipientType != batchRecipientType || grant.RecipientID != batchRecipientID {
			return false, ErrConflict
		}
		identity := grantIdentity{epoch: grant.Epoch, typeName: grant.RecipientType, recipientID: grant.RecipientID}
		if _, exists := seen[identity]; exists {
			return false, ErrConflict
		}
		seen[identity] = struct{}{}
		recipients = append(recipients, e2ee.RoomKeyGrantBatchRecipient{
			Epoch: grant.Epoch, RecipientType: grant.RecipientType,
			RecipientID: grant.RecipientID, EncryptedRoomKey: grant.EncryptedRoomKey,
		})
		key := RoomKey{Epoch: grant.Epoch, UserID: grant.RecipientID, EncryptedRoomKey: grant.EncryptedRoomKey, GrantedBy: actorUserID, CreatedAt: now, GrantBatchID: batchID}
		if grant.RecipientType == "user" {
			userKeys = append(userKeys, key)
		} else {
			mcpKeys[grant.RecipientID] = append(mcpKeys[grant.RecipientID], key)
		}
	}
	grantHash, err := e2ee.RoomKeyGrantBatchHash(actorUserID, batchID, recipients)
	if err != nil {
		return false, ErrConflict
	}
	grantHashHex := hex.EncodeToString(grantHash[:])

	tx, err := s.DB.Begin()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := requireActiveAdminTx(tx, actorUserID); err != nil {
		return false, err
	}

	var actorAuthPubkey, actorIdentityPubkey, actorPQCPubkey, actorKeyRecordSignature []byte
	var actorGeneration int64
	var actorSigner string
	if err := tx.QueryRow(`SELECT auth_pubkey, identity_pubkey, pqc_kem_pubkey, key_generation, key_record_signature, key_record_signer_user_id
		FROM users WHERE user_id = ? AND is_bot = 0 AND disabled = 0`, actorUserID).Scan(
		&actorAuthPubkey, &actorIdentityPubkey, &actorPQCPubkey, &actorGeneration, &actorKeyRecordSignature, &actorSigner,
	); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, ErrNotFound
		}
		return false, err
	}
	if actorSigner != actorUserID || e2ee.VerifyAccountKeyRecord(actorUserID, uint64(actorGeneration), actorAuthPubkey, actorIdentityPubkey, actorPQCPubkey, actorKeyRecordSignature) != nil ||
		e2ee.VerifyRoomKeyGrantBatchSignature(actorAuthPubkey, grantHash, signature) != nil {
		return false, ErrConflict
	}

	// The batch ID is an idempotency key. Replays must match the exact signed
	// metadata, complete recipient set, and every linked envelope row.
	var existingActor, existingHash string
	var existingSignature, existingActorAuthPubkey []byte
	var existingCreatedAt int64
	err = tx.QueryRow(`SELECT actor_user_id, grant_hash, signature, actor_auth_pubkey, created_at
		FROM room_key_grant_batches WHERE batch_id = ?`, batchID).Scan(
		&existingActor, &existingHash, &existingSignature, &existingActorAuthPubkey, &existingCreatedAt,
	)
	if err == nil {
		if existingActor != actorUserID || existingHash != grantHashHex || !bytes.Equal(existingSignature, signature) || !bytes.Equal(existingActorAuthPubkey, actorAuthPubkey) {
			return false, ErrConflict
		}
		if err := verifyStoredGrantBatchTx(tx, batchID, recipients); err != nil {
			return false, err
		}
		if err := verifyGrantBatchRowsTx(tx, batchID, userKeys, mcpKeys); err != nil {
			return false, err
		}
		if err := tx.Commit(); err != nil {
			return false, err
		}
		return false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}

	currentEpoch, err := maxRoomKeyEpochTx(tx)
	if err != nil {
		return false, err
	}
	if currentEpoch < 1 {
		currentEpoch = 1
	}
	for _, grant := range grants {
		if grant.Epoch > currentEpoch {
			return false, ErrConflict
		}
	}
	for _, recipient := range recipients {
		var existingBatchID string
		err := tx.QueryRow(`SELECT batch_id FROM room_key_grant_batch_entries
			WHERE grant_epoch = ? AND recipient_type = ? AND recipient_id = ?`,
			recipient.Epoch, recipient.RecipientType, recipient.RecipientID).Scan(&existingBatchID)
		if err == nil {
			return false, ErrConflict
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
	}

	if _, err := tx.Exec(`INSERT INTO room_key_grant_batches (batch_id, actor_user_id, grant_hash, signature, actor_auth_pubkey, created_at)
		VALUES (?, ?, ?, ?, ?, ?)`, batchID, actorUserID, grantHashHex, signature, actorAuthPubkey, now); err != nil {
		return false, err
	}
	proofRecipients := make([]e2ee.RoomKeyGrantBatchRecipientProof, 0, len(recipients))
	for _, recipient := range recipients {
		// Hash each exact envelope independently for the public proof table.
		// The full batch digest above remains the signed authority.
		proofHash := sha256HexString(recipient.EncryptedRoomKey)
		proofRecipients = append(proofRecipients, e2ee.RoomKeyGrantBatchRecipientProof{
			Epoch: recipient.Epoch, RecipientType: recipient.RecipientType,
			RecipientID: recipient.RecipientID, EnvelopeHash: proofHash,
		})
	}
	sort.Slice(proofRecipients, func(i, j int) bool {
		if proofRecipients[i].Epoch != proofRecipients[j].Epoch {
			return proofRecipients[i].Epoch < proofRecipients[j].Epoch
		}
		if proofRecipients[i].RecipientType != proofRecipients[j].RecipientType {
			return proofRecipients[i].RecipientType < proofRecipients[j].RecipientType
		}
		return proofRecipients[i].RecipientID < proofRecipients[j].RecipientID
	})
	for _, recipient := range proofRecipients {
		if _, err := tx.Exec(`INSERT INTO room_key_grant_batch_entries (batch_id, grant_epoch, recipient_type, recipient_id, envelope_hash)
			VALUES (?, ?, ?, ?, ?)`, batchID, recipient.Epoch, recipient.RecipientType, recipient.RecipientID, recipient.EnvelopeHash); err != nil {
			return false, err
		}
	}
	if err := saveHistoricalRoomKeysTx(tx, userKeys, batchID); err != nil {
		return false, err
	}
	mcpIDs := make([]string, 0, len(mcpKeys))
	for keyID := range mcpKeys {
		mcpIDs = append(mcpIDs, keyID)
	}
	sort.Strings(mcpIDs)
	for _, keyID := range mcpIDs {
		if err := saveHistoricalMCPKeyRoomKeysTx(tx, keyID, mcpKeys[keyID], batchID, now); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

func sha256HexString(value string) string {
	hash := sha256.Sum256([]byte(value))
	return hex.EncodeToString(hash[:])
}

func verifyStoredGrantBatchTx(tx *sql.Tx, batchID string, recipients []e2ee.RoomKeyGrantBatchRecipient) error {
	var count int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM room_key_grant_batch_entries WHERE batch_id = ?`, batchID).Scan(&count); err != nil {
		return err
	}
	if count != len(recipients) {
		return ErrConflict
	}
	for _, recipient := range recipients {
		hash := sha256HexString(recipient.EncryptedRoomKey)
		var stored string
		if err := tx.QueryRow(`SELECT envelope_hash FROM room_key_grant_batch_entries
			WHERE batch_id = ? AND grant_epoch = ? AND recipient_type = ? AND recipient_id = ?`,
			batchID, recipient.Epoch, recipient.RecipientType, recipient.RecipientID).Scan(&stored); err != nil {
			return ErrConflict
		}
		if stored != hash {
			return ErrConflict
		}
	}
	return nil
}

func verifyGrantBatchRowsTx(tx *sql.Tx, batchID string, userKeys []RoomKey, mcpKeys map[string][]RoomKey) error {
	for _, key := range userKeys {
		var stored, storedBatchID string
		if err := tx.QueryRow(`SELECT encrypted_room_key, grant_batch_id FROM room_keys WHERE epoch = ? AND user_id = ?`, key.Epoch, key.UserID).Scan(&stored, &storedBatchID); err != nil {
			return ErrConflict
		}
		if stored != key.EncryptedRoomKey || storedBatchID != batchID {
			return ErrConflict
		}
	}
	for keyID, keys := range mcpKeys {
		for _, key := range keys {
			var stored, storedBatchID string
			if err := tx.QueryRow(`SELECT encrypted_room_key, grant_batch_id FROM mcp_key_room_keys WHERE key_id = ? AND epoch = ?`, keyID, key.Epoch).Scan(&stored, &storedBatchID); err != nil {
				return ErrConflict
			}
			if stored != key.EncryptedRoomKey || storedBatchID != batchID {
				return ErrConflict
			}
		}
	}
	return nil
}

func (s *Store) ListRoomKeyGrantBatchProofsForRecipient(recipientType, recipientID string) ([]RoomKeyGrantBatchProof, error) {
	if (recipientType != "user" && recipientType != "mcp") || recipientID == "" {
		return nil, ErrConflict
	}
	rows, err := s.DB.Query(`SELECT DISTINCT b.batch_id, b.actor_user_id, b.grant_hash, b.signature, b.actor_auth_pubkey, b.created_at
		FROM room_key_grant_batches b JOIN room_key_grant_batch_entries e ON e.batch_id = b.batch_id
		WHERE e.recipient_type = ? AND e.recipient_id = ? ORDER BY b.created_at ASC, b.batch_id ASC`, recipientType, recipientID)
	if err != nil {
		return nil, err
	}
	var out []RoomKeyGrantBatchProof
	for rows.Next() {
		var proof RoomKeyGrantBatchProof
		if err := rows.Scan(&proof.BatchID, &proof.ActorUserID, &proof.GrantHash, &proof.Signature, &proof.ActorAuthPubkey, &proof.CreatedAt); err != nil {
			_ = rows.Close()
			return nil, err
		}
		out = append(out, proof)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	for i := range out {
		entryRows, err := s.DB.Query(`SELECT grant_epoch, recipient_type, recipient_id, envelope_hash
			FROM room_key_grant_batch_entries WHERE batch_id = ? ORDER BY grant_epoch ASC, recipient_type ASC, recipient_id ASC`, out[i].BatchID)
		if err != nil {
			return nil, err
		}
		for entryRows.Next() {
			var entry e2ee.RoomKeyGrantBatchRecipientProof
			if err := entryRows.Scan(&entry.Epoch, &entry.RecipientType, &entry.RecipientID, &entry.EnvelopeHash); err != nil {
				_ = entryRows.Close()
				return nil, err
			}
			out[i].Recipients = append(out[i].Recipients, entry)
		}
		if err := entryRows.Err(); err != nil {
			_ = entryRows.Close()
			return nil, err
		}
		if err := entryRows.Close(); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func saveHistoricalMCPKeyRoomKeysTx(tx *sql.Tx, keyID string, keys []RoomKey, grantBatchID string, now int64) error {
	if len(keys) == 0 {
		return nil
	}
	var revoked, expires sql.NullInt64
	var e2eePub []byte
	var keyCreatedAt int64
	var botID string
	if err := tx.QueryRow(`SELECT revoked_at, expires_at, e2ee_pubkey, created_at, bot_id FROM mcp_api_keys WHERE key_id = ?`, keyID).Scan(&revoked, &expires, &e2eePub, &keyCreatedAt, &botID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if botID != "" || revoked.Valid || (expires.Valid && expires.Int64 <= now) || e2ee.ValidateX25519PublicKey(e2eePub) != nil {
		return ErrConflict
	}
	currentEpoch, err := maxRoomKeyEpochTx(tx)
	if err != nil {
		return err
	}
	if currentEpoch < 1 {
		currentEpoch = 1
	}
	seen := make(map[int]struct{}, len(keys))
	for _, key := range keys {
		if key.Epoch < 1 || key.Epoch > currentEpoch || key.EncryptedRoomKey == "" {
			return ErrConflict
		}
		if _, exists := seen[key.Epoch]; exists {
			return ErrConflict
		}
		seen[key.Epoch] = struct{}{}
		context := e2ee.RoomKeyContext{RoomScope: e2ee.GlobalRoomScope, Epoch: key.Epoch, RecipientType: "mcp", RecipientID: keyID}
		if e2ee.ValidateRoomKeyEnvelopeV3ForRecipient(key.EncryptedRoomKey, context, false) != nil {
			return ErrConflict
		}
		var existing, existingBatchID string
		err = tx.QueryRow(`SELECT encrypted_room_key, grant_batch_id FROM mcp_key_room_keys WHERE key_id = ? AND epoch = ?`, keyID, key.Epoch).Scan(&existing, &existingBatchID)
		if err == nil {
			if existing != key.EncryptedRoomKey || (grantBatchID != "" && existingBatchID != "" && existingBatchID != grantBatchID) {
				return ErrConflict
			}
			if grantBatchID != "" && existingBatchID == "" {
				if _, err := tx.Exec(`UPDATE mcp_key_room_keys SET grant_batch_id = ?, granted_by = ? WHERE key_id = ? AND epoch = ? AND grant_batch_id = ''`, grantBatchID, key.GrantedBy, keyID, key.Epoch); err != nil {
					return err
				}
			}
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		var expected int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM room_key_epoch_recipients WHERE epoch = ? AND recipient_type = 'mcp' AND recipient_id = ?`, key.Epoch, keyID).Scan(&expected); err != nil {
			return err
		}
		if expected != 0 {
			return ErrConflict
		}
		var sequenceSnapshot sql.NullInt64
		if err := tx.QueryRow(`SELECT recipient_sequence_snapshot FROM room_key_epoch_commits WHERE epoch = ?`, key.Epoch).Scan(&sequenceSnapshot); err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if sequenceSnapshot.Valid {
			if sequenceSnapshot.Int64 < 0 {
				return ErrConflict
			}
			var recipientSequence int64
			if err := tx.QueryRow(`SELECT seq FROM room_key_recipient_sequence WHERE recipient_type = 'mcp' AND recipient_id = ?`, keyID).Scan(&recipientSequence); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return ErrConflict
				}
				return err
			}
			if recipientSequence <= sequenceSnapshot.Int64 {
				return ErrConflict
			}
		} else if keyCreatedAt == 0 {
			return ErrConflict
		}
		if _, err := tx.Exec(`INSERT INTO mcp_key_room_keys (key_id, epoch, encrypted_room_key, granted_by, created_at, grant_batch_id) VALUES (?, ?, ?, ?, ?, ?)`, keyID, key.Epoch, key.EncryptedRoomKey, key.GrantedBy, key.CreatedAt, grantBatchID); err != nil {
			return err
		}
	}
	return nil
}
