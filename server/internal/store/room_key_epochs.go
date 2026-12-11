package store

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"sort"
	"time"

	"hypercord/server/internal/e2ee"
)

// MCPRoomKeyGrant is one sealed room-key envelope addressed to an active MCP
// credential. It deliberately contains no plaintext key material.
type MCPRoomKeyGrant struct {
	KeyID            string
	EncryptedRoomKey string
}

type RoomKeyEpochRecipientProof struct {
	Epoch         int
	RecipientType string
	RecipientID   string
	EnvelopeHash  string
}

type RoomKeyEpochCommitProof struct {
	Epoch           int
	TransitionID    string
	PreviousEpoch   int
	ActorUserID     string
	RequestHash     string
	TransitionHash  string
	Signature       []byte
	ActorAuthPubkey []byte
	CreatedAt       int64
	Recipients      []RoomKeyEpochRecipientProof
}

type epochUserEnvelope struct {
	UserID           string `json:"user_id"`
	EncryptedRoomKey string `json:"encrypted_room_key"`
}

type epochMCPEnvelope struct {
	KeyID            string `json:"key_id"`
	EncryptedRoomKey string `json:"encrypted_room_key"`
}

type epochTransitionDigest struct {
	ActorUserID  string              `json:"actor_user_id"`
	Previous     int                 `json:"previous_epoch"`
	Epoch        int                 `json:"epoch"`
	Users        []epochUserEnvelope `json:"users"`
	HistoryUsers []epochUserEnvelope `json:"history_users"`
	MCP          []epochMCPEnvelope  `json:"mcp"`
}

func requireActiveAdminTx(tx *sql.Tx, actorUserID string) error {
	if actorUserID == "" {
		return ErrConflict
	}
	var role string
	var disabled int
	if err := tx.QueryRow(`SELECT role, disabled FROM users WHERE user_id = ?`, actorUserID).Scan(&role, &disabled); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if role != "admin" || disabled != 0 {
		return ErrConflict
	}
	return nil
}

// SaveRoomKeyTransition atomically commits a single new global room-key epoch
// for the complete active recipient snapshot. Exact retries are idempotent;
// a competing transition for the same epoch is rejected. Historical grants
// included in keys are saved in the same transaction but are not part of the
// new-epoch recipient set.
func (s *Store) SaveRoomKeyTransition(actorUserID, transitionID string, previousEpoch int, keys []RoomKey, mcpKeys []MCPRoomKeyGrant, transitionSignature []byte, now int64) (bool, error) {
	if actorUserID == "" || transitionID == "" || previousEpoch < 1 || len(keys) == 0 {
		return false, ErrConflict
	}
	if now <= 0 {
		now = time.Now().Unix()
	}
	epoch := previousEpoch + 1
	newUserKeys := make([]RoomKey, 0, len(keys))
	historicalKeys := make([]RoomKey, 0, len(keys))
	type userEpoch struct {
		epoch  int
		userID string
	}
	seenUsers := make(map[userEpoch]struct{}, len(keys))
	for _, key := range keys {
		if key.Epoch < 1 || key.UserID == "" || key.EncryptedRoomKey == "" {
			return false, ErrConflict
		}
		identity := userEpoch{epoch: key.Epoch, userID: key.UserID}
		if _, exists := seenUsers[identity]; exists {
			return false, ErrConflict
		}
		seenUsers[identity] = struct{}{}
		if key.Epoch == epoch {
			newUserKeys = append(newUserKeys, key)
		} else if key.Epoch <= previousEpoch {
			historicalKeys = append(historicalKeys, key)
		} else {
			return false, ErrConflict
		}
	}
	if len(newUserKeys) == 0 {
		return false, ErrConflict
	}
	newMCPKeys := append([]MCPRoomKeyGrant(nil), mcpKeys...)
	seenMCP := make(map[string]struct{}, len(newMCPKeys))
	for _, key := range newMCPKeys {
		if key.KeyID == "" || key.EncryptedRoomKey == "" {
			return false, ErrConflict
		}
		if _, exists := seenMCP[key.KeyID]; exists {
			return false, ErrConflict
		}
		seenMCP[key.KeyID] = struct{}{}
	}

	sort.Slice(newUserKeys, func(i, j int) bool { return newUserKeys[i].UserID < newUserKeys[j].UserID })
	sort.Slice(historicalKeys, func(i, j int) bool {
		if historicalKeys[i].Epoch != historicalKeys[j].Epoch {
			return historicalKeys[i].Epoch < historicalKeys[j].Epoch
		}
		return historicalKeys[i].UserID < historicalKeys[j].UserID
	})
	sort.Slice(newMCPKeys, func(i, j int) bool { return newMCPKeys[i].KeyID < newMCPKeys[j].KeyID })
	digestInput := epochTransitionDigest{
		ActorUserID:  actorUserID,
		Previous:     previousEpoch,
		Epoch:        epoch,
		Users:        make([]epochUserEnvelope, 0, len(newUserKeys)),
		HistoryUsers: make([]epochUserEnvelope, 0, len(historicalKeys)),
		MCP:          make([]epochMCPEnvelope, 0, len(newMCPKeys)),
	}
	for _, key := range newUserKeys {
		digestInput.Users = append(digestInput.Users, epochUserEnvelope{UserID: key.UserID, EncryptedRoomKey: key.EncryptedRoomKey})
	}
	for _, key := range historicalKeys {
		digestInput.HistoryUsers = append(digestInput.HistoryUsers, epochUserEnvelope{UserID: key.UserID, EncryptedRoomKey: key.EncryptedRoomKey})
	}
	for _, key := range newMCPKeys {
		digestInput.MCP = append(digestInput.MCP, epochMCPEnvelope{KeyID: key.KeyID, EncryptedRoomKey: key.EncryptedRoomKey})
	}
	canonical, err := json.Marshal(digestInput)
	if err != nil {
		return false, err
	}
	digest := sha256.Sum256(canonical)
	digestHex := hex.EncodeToString(digest[:])
	transitionRecipients := make([]e2ee.RoomKeyTransitionRecipient, 0, len(newUserKeys)+len(historicalKeys)+len(newMCPKeys))
	for _, key := range historicalKeys {
		transitionRecipients = append(transitionRecipients, e2ee.RoomKeyTransitionRecipient{Epoch: key.Epoch, RecipientType: "user", RecipientID: key.UserID, EncryptedRoomKey: key.EncryptedRoomKey})
	}
	for _, key := range newUserKeys {
		transitionRecipients = append(transitionRecipients, e2ee.RoomKeyTransitionRecipient{Epoch: key.Epoch, RecipientType: "user", RecipientID: key.UserID, EncryptedRoomKey: key.EncryptedRoomKey})
	}
	for _, key := range newMCPKeys {
		transitionRecipients = append(transitionRecipients, e2ee.RoomKeyTransitionRecipient{Epoch: epoch, RecipientType: "mcp", RecipientID: key.KeyID, EncryptedRoomKey: key.EncryptedRoomKey})
	}
	transitionHash, err := e2ee.RoomKeyEpochTransitionHash(actorUserID, transitionID, previousEpoch, epoch, transitionRecipients)
	if err != nil || len(transitionSignature) != 64 {
		return false, ErrConflict
	}
	transitionHashHex := hex.EncodeToString(transitionHash[:])

	tx, err := s.DB.Begin()
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback() }()

	if err := requireActiveAdminTx(tx, actorUserID); err != nil {
		return false, err
	}
	var actorAuthPubkey []byte
	if err := tx.QueryRow(`SELECT auth_pubkey FROM users WHERE user_id = ?`, actorUserID).Scan(&actorAuthPubkey); err != nil {
		return false, err
	}
	if e2ee.VerifyRoomKeyEpochTransitionSignature(actorAuthPubkey, transitionHash, transitionSignature) != nil {
		return false, ErrConflict
	}

	// A retry using the original id must not be able to change its payload or signature.
	var existingEpoch, existingPrevious int
	var existingActor, existingHash, existingTransitionHash string
	var existingSignature, existingActorAuthPubkey []byte
	err = tx.QueryRow(
		`SELECT epoch, previous_epoch, actor_user_id, request_hash, transition_hash, transition_signature, actor_auth_pubkey
		 FROM room_key_epoch_commits WHERE transition_id = ?`, transitionID,
	).Scan(&existingEpoch, &existingPrevious, &existingActor, &existingHash, &existingTransitionHash, &existingSignature, &existingActorAuthPubkey)
	if err == nil {
		if existingEpoch != epoch || existingPrevious != previousEpoch || existingActor != actorUserID || existingHash != digestHex || existingTransitionHash != transitionHashHex || !bytes.Equal(existingSignature, transitionSignature) || !bytes.Equal(existingActorAuthPubkey, actorAuthPubkey) {
			return false, ErrConflict
		}
		if err := verifyCommittedRoomKeyEpochTx(tx, epoch, newUserKeys, historicalKeys, newMCPKeys); err != nil {
			return false, err
		}
		if err := verifyCommittedTransitionEntriesTx(tx, epoch, transitionRecipients); err != nil {
			return false, err
		}
		return false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}

	// A new id may retry an already committed identical epoch after the
	// caller lost its original id. Different material for that epoch conflicts.
	err = tx.QueryRow(
		`SELECT previous_epoch, actor_user_id, request_hash, transition_hash, transition_signature, actor_auth_pubkey
		 FROM room_key_epoch_commits WHERE epoch = ?`, epoch,
	).Scan(&existingPrevious, &existingActor, &existingHash, &existingTransitionHash, &existingSignature, &existingActorAuthPubkey)
	if err == nil {
		// A new transition ID may retry the same committed payload after the
		// original response was lost. The new ID has a different signature hash,
		// but its signature has already been verified above and the request digest
		// must match the immutable committed payload exactly.
		if existingPrevious != previousEpoch || existingActor != actorUserID || existingHash != digestHex || !bytes.Equal(existingActorAuthPubkey, actorAuthPubkey) {
			return false, ErrConflict
		}
		if err := verifyCommittedRoomKeyEpochTx(tx, epoch, newUserKeys, historicalKeys, newMCPKeys); err != nil {
			return false, err
		}
		if err := verifyCommittedTransitionEntriesTx(tx, epoch, transitionRecipients); err != nil {
			return false, err
		}
		return false, tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}

	currentEpoch, err := maxRoomKeyEpochTx(tx)
	if err != nil {
		return false, err
	}
	if currentEpoch < 1 {
		currentEpoch = 1 // epoch 1 is born in the first administrator's local bundle
	}
	if previousEpoch != currentEpoch {
		return false, ErrConflict
	}
	var recipientSequenceSnapshot int64
	if err := tx.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM room_key_recipient_sequence`).Scan(&recipientSequenceSnapshot); err != nil {
		return false, err
	}

	activeUsers, err := activeRoomKeyUsersTx(tx)
	if err != nil {
		return false, err
	}
	if len(activeUsers) != len(newUserKeys) {
		return false, ErrConflict
	}
	var usersMissingSequence int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM users u WHERE u.disabled = 0 AND NOT EXISTS (
		SELECT 1 FROM room_key_recipient_sequence s WHERE s.recipient_type = 'user' AND s.recipient_id = u.user_id
	)`).Scan(&usersMissingSequence); err != nil {
		return false, err
	}
	if usersMissingSequence != 0 {
		return false, ErrConflict
	}
	for _, key := range newUserKeys {
		pqcPub, ok := activeUsers[key.UserID]
		if !ok {
			return false, ErrConflict
		}
		context := e2ee.RoomKeyContext{RoomScope: e2ee.GlobalRoomScope, Epoch: epoch, RecipientType: "user", RecipientID: key.UserID}
		if e2ee.ValidateRoomKeyEnvelopeV3ForRecipient(key.EncryptedRoomKey, context, len(pqcPub) == 1568) != nil {
			return false, ErrConflict
		}
	}
	activeMCPKeys, err := activeRoomKeyMCPRecipientsTx(tx, now)
	if err != nil {
		return false, err
	}
	if len(activeMCPKeys) != len(newMCPKeys) {
		return false, ErrConflict
	}
	var mcpMissingSequence int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM mcp_api_keys k WHERE k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > ?) AND k.e2ee_pubkey IS NOT NULL AND length(k.e2ee_pubkey) > 0 AND NOT EXISTS (
		SELECT 1 FROM room_key_recipient_sequence s WHERE s.recipient_type = 'mcp' AND s.recipient_id = k.key_id
	)`, now).Scan(&mcpMissingSequence); err != nil {
		return false, err
	}
	if mcpMissingSequence != 0 {
		return false, ErrConflict
	}
	for _, key := range newMCPKeys {
		if _, ok := activeMCPKeys[key.KeyID]; !ok {
			return false, ErrConflict
		}
		context := e2ee.RoomKeyContext{RoomScope: e2ee.GlobalRoomScope, Epoch: epoch, RecipientType: "mcp", RecipientID: key.KeyID}
		if e2ee.ValidateRoomKeyEnvelopeV3ForRecipient(key.EncryptedRoomKey, context, false) != nil {
			return false, ErrConflict
		}
	}

	if err := saveHistoricalRoomKeysTx(tx, historicalKeys, ""); err != nil {
		return false, err
	}
	if _, err := tx.Exec(
		`INSERT INTO room_key_epoch_commits (epoch, transition_id, previous_epoch, actor_user_id, request_hash, transition_hash, transition_signature, actor_auth_pubkey, created_at, recipient_sequence_snapshot)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		epoch, transitionID, previousEpoch, actorUserID, digestHex, transitionHashHex, transitionSignature, actorAuthPubkey, now, recipientSequenceSnapshot,
	); err != nil {
		return false, err
	}
	for _, recipient := range transitionRecipients {
		envelopeHash := sha256.Sum256([]byte(recipient.EncryptedRoomKey))
		if _, err := tx.Exec(
			`INSERT INTO room_key_epoch_transition_entries (transition_epoch, grant_epoch, recipient_type, recipient_id, envelope_hash) VALUES (?, ?, ?, ?, ?)`,
			epoch, recipient.Epoch, recipient.RecipientType, recipient.RecipientID, hex.EncodeToString(envelopeHash[:]),
		); err != nil {
			return false, err
		}
	}
	for _, key := range newUserKeys {
		if _, err := tx.Exec(
			`INSERT INTO room_key_epoch_recipients (epoch, recipient_type, recipient_id) VALUES (?, 'user', ?)`,
			epoch, key.UserID,
		); err != nil {
			return false, err
		}
		if _, err := tx.Exec(
			`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at) VALUES (?, ?, ?, ?, ?)`,
			key.Epoch, key.UserID, key.EncryptedRoomKey, actorUserID, now,
		); err != nil {
			return false, err
		}
	}
	for _, key := range newMCPKeys {
		if _, err := tx.Exec(
			`INSERT INTO room_key_epoch_recipients (epoch, recipient_type, recipient_id) VALUES (?, 'mcp', ?)`,
			epoch, key.KeyID,
		); err != nil {
			return false, err
		}
		if _, err := tx.Exec(
			`INSERT INTO mcp_key_room_keys (key_id, epoch, encrypted_room_key, granted_by, created_at) VALUES (?, ?, ?, ?, ?)`,
			key.KeyID, epoch, key.EncryptedRoomKey, actorUserID, now,
		); err != nil {
			return false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return false, err
	}
	return true, nil
}

func verifyCommittedTransitionEntriesTx(tx *sql.Tx, transitionEpoch int, recipients []e2ee.RoomKeyTransitionRecipient) error {
	var count int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM room_key_epoch_transition_entries WHERE transition_epoch = ?`, transitionEpoch).Scan(&count); err != nil {
		return err
	}
	if count != len(recipients) {
		return ErrConflict
	}
	for _, recipient := range recipients {
		envelopeHash := sha256.Sum256([]byte(recipient.EncryptedRoomKey))
		var stored string
		if err := tx.QueryRow(
			`SELECT envelope_hash FROM room_key_epoch_transition_entries WHERE transition_epoch = ? AND grant_epoch = ? AND recipient_type = ? AND recipient_id = ?`,
			transitionEpoch, recipient.Epoch, recipient.RecipientType, recipient.RecipientID,
		).Scan(&stored); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrConflict
			}
			return err
		}
		if stored != hex.EncodeToString(envelopeHash[:]) {
			return ErrConflict
		}
	}
	return nil
}

// ListRoomKeyEpochCommitProofs returns immutable, public verification material
// for signed and legacy epoch commits. Empty signatures identify legacy rows.
func (s *Store) ListRoomKeyEpochCommitProofs() ([]RoomKeyEpochCommitProof, error) {
	rows, err := s.DB.Query(`
		SELECT epoch, transition_id, previous_epoch, actor_user_id, request_hash, transition_hash,
		       transition_signature, actor_auth_pubkey, created_at
		FROM room_key_epoch_commits ORDER BY epoch ASC`)
	if err != nil {
		return nil, err
	}
	proofs := make([]RoomKeyEpochCommitProof, 0)
	for rows.Next() {
		var proof RoomKeyEpochCommitProof
		if err := rows.Scan(&proof.Epoch, &proof.TransitionID, &proof.PreviousEpoch, &proof.ActorUserID,
			&proof.RequestHash, &proof.TransitionHash, &proof.Signature, &proof.ActorAuthPubkey, &proof.CreatedAt); err != nil {
			_ = rows.Close()
			return nil, err
		}
		proofs = append(proofs, proof)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	for i := range proofs {
		entryRows, err := s.DB.Query(`
			SELECT grant_epoch, recipient_type, recipient_id, envelope_hash
			FROM room_key_epoch_transition_entries WHERE transition_epoch = ?
			ORDER BY grant_epoch ASC, recipient_type ASC, recipient_id ASC`, proofs[i].Epoch)
		if err != nil {
			return nil, err
		}
		proofs[i].Recipients = make([]RoomKeyEpochRecipientProof, 0)
		for entryRows.Next() {
			var recipient RoomKeyEpochRecipientProof
			if err := entryRows.Scan(&recipient.Epoch, &recipient.RecipientType, &recipient.RecipientID, &recipient.EnvelopeHash); err != nil {
				_ = entryRows.Close()
				return nil, err
			}
			proofs[i].Recipients = append(proofs[i].Recipients, recipient)
		}
		if err := entryRows.Err(); err != nil {
			_ = entryRows.Close()
			return nil, err
		}
		if err := entryRows.Close(); err != nil {
			return nil, err
		}
	}
	return proofs, nil
}

func verifyCommittedRoomKeyEpochTx(tx *sql.Tx, epoch int, users, history []RoomKey, mcpKeys []MCPRoomKeyGrant) error {
	var recipientCount int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM room_key_epoch_recipients WHERE epoch = ?`, epoch).Scan(&recipientCount); err != nil {
		return err
	}
	if recipientCount != len(users)+len(mcpKeys) {
		return ErrConflict
	}
	for _, key := range users {
		var expected int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM room_key_epoch_recipients WHERE epoch = ? AND recipient_type = 'user' AND recipient_id = ?`, epoch, key.UserID).Scan(&expected); err != nil {
			return err
		}
		var stored string
		if err := tx.QueryRow(`SELECT encrypted_room_key FROM room_keys WHERE epoch = ? AND user_id = ?`, epoch, key.UserID).Scan(&stored); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrConflict
			}
			return err
		}
		if expected != 1 || stored != key.EncryptedRoomKey {
			return ErrConflict
		}
	}
	for _, key := range mcpKeys {
		var expected int
		if err := tx.QueryRow(`SELECT COUNT(*) FROM room_key_epoch_recipients WHERE epoch = ? AND recipient_type = 'mcp' AND recipient_id = ?`, epoch, key.KeyID).Scan(&expected); err != nil {
			return err
		}
		var stored string
		if err := tx.QueryRow(`SELECT encrypted_room_key FROM mcp_key_room_keys WHERE epoch = ? AND key_id = ?`, epoch, key.KeyID).Scan(&stored); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrConflict
			}
			return err
		}
		if expected != 1 || stored != key.EncryptedRoomKey {
			return ErrConflict
		}
	}
	for _, key := range history {
		var stored string
		if err := tx.QueryRow(`SELECT encrypted_room_key FROM room_keys WHERE epoch = ? AND user_id = ?`, key.Epoch, key.UserID).Scan(&stored); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return ErrConflict
			}
			return err
		}
		if stored != key.EncryptedRoomKey {
			return ErrConflict
		}
	}
	return nil
}

func saveHistoricalRoomKeysTx(tx *sql.Tx, keys []RoomKey, grantBatchID string) error {
	for _, key := range keys {
		var existing, existingBatchID string
		err := tx.QueryRow(`SELECT encrypted_room_key, grant_batch_id FROM room_keys WHERE epoch = ? AND user_id = ?`, key.Epoch, key.UserID).Scan(&existing, &existingBatchID)
		if err == nil {
			if existing != key.EncryptedRoomKey || (grantBatchID != "" && existingBatchID != "" && existingBatchID != grantBatchID) {
				return ErrConflict
			}
			if grantBatchID != "" && existingBatchID == "" {
				// Re-attestation must not turn arbitrary legacy database contents into
				// signed grants. Revalidate the current recipient key record and the
				// exact envelope context before attaching the administrator proof.
				if _, err := validateHistoricalRoomKeyRecipientTx(tx, key); err != nil {
					return err
				}
				if _, err := tx.Exec(`UPDATE room_keys SET grant_batch_id = ?, granted_by = ? WHERE epoch = ? AND user_id = ? AND grant_batch_id = ''`, grantBatchID, key.GrantedBy, key.Epoch, key.UserID); err != nil {
					return err
				}
			}
			continue
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		userCreatedAt, err := validateHistoricalRoomKeyRecipientTx(tx, key)
		if err != nil {
			return err
		}
		var expected int
		if err := tx.QueryRow(
			`SELECT COUNT(*) FROM room_key_epoch_recipients WHERE epoch = ? AND recipient_type = 'user' AND recipient_id = ?`,
			key.Epoch, key.UserID,
		).Scan(&expected); err != nil {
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
			if err := tx.QueryRow(`SELECT seq FROM room_key_recipient_sequence WHERE recipient_type = 'user' AND recipient_id = ?`, key.UserID).Scan(&recipientSequence); err != nil {
				if errors.Is(err, sql.ErrNoRows) {
					return ErrConflict
				}
				return err
			}
			if recipientSequence <= sequenceSnapshot.Int64 {
				return ErrConflict
			}
		} else if userCreatedAt == 0 {
			return ErrConflict
		}
		if _, err := tx.Exec(
			`INSERT INTO room_keys (epoch, user_id, encrypted_room_key, granted_by, created_at, grant_batch_id) VALUES (?, ?, ?, ?, ?, ?)`,
			key.Epoch, key.UserID, key.EncryptedRoomKey, key.GrantedBy, key.CreatedAt, grantBatchID,
		); err != nil {
			return err
		}
	}
	return nil
}

func validateHistoricalRoomKeyRecipientTx(tx *sql.Tx, key RoomKey) (int64, error) {
	var disabled, isBot, hasClientE2EEKey int
	var keyGeneration int64
	var signerUserID, ownerUserID string
	var authPub, identityPubkey, pqcPub, keyRecordSignature []byte
	var userCreatedAt int64
	if err := tx.QueryRow(`SELECT u.disabled, u.auth_pubkey, u.identity_pubkey, u.pqc_kem_pubkey, u.key_generation, u.key_record_signature, u.key_record_signer_user_id, u.created_at, u.is_bot, COALESCE(b.has_client_e2ee_key, 0), COALESCE(b.owner_user_id, '')
		FROM users u LEFT JOIN bots b ON b.user_id = u.user_id WHERE u.user_id = ?`, key.UserID).Scan(&disabled, &authPub, &identityPubkey, &pqcPub, &keyGeneration, &keyRecordSignature, &signerUserID, &userCreatedAt, &isBot, &hasClientE2EEKey, &ownerUserID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		return 0, err
	}
	if disabled != 0 || e2ee.ValidateX25519PublicKey(identityPubkey) != nil || (len(pqcPub) != 0 && len(pqcPub) != 1568) {
		return 0, ErrConflict
	}
	if err := verifyRoomKeyRecipientRecordTx(tx, key.UserID, signerUserID, ownerUserID, isBot, hasClientE2EEKey, authPub, identityPubkey, pqcPub, keyRecordSignature, keyGeneration); err != nil {
		return 0, err
	}
	requireHybrid := len(pqcPub) == 1568
	context := e2ee.RoomKeyContext{RoomScope: e2ee.GlobalRoomScope, Epoch: key.Epoch, RecipientType: "user", RecipientID: key.UserID}
	if e2ee.ValidateRoomKeyEnvelopeV3ForRecipient(key.EncryptedRoomKey, context, requireHybrid) != nil {
		return 0, ErrConflict
	}
	return userCreatedAt, nil
}

func maxRoomKeyEpochTx(tx *sql.Tx) (int, error) {
	var epoch int
	err := tx.QueryRow(
		`SELECT MAX(ep) FROM (
			SELECT COALESCE(MAX(epoch), 0) AS ep FROM room_keys
			UNION ALL
			SELECT COALESCE(MAX(epoch), 0) AS ep FROM mcp_key_room_keys
			UNION ALL
			SELECT COALESCE(MAX(epoch), 0) AS ep FROM room_key_epoch_commits
		)`,
	).Scan(&epoch)
	return epoch, err
}

func verifyRoomKeyRecipientRecordTx(tx *sql.Tx, userID, signerUserID, ownerUserID string, isBot, hasClientE2EEKey int, authPub, identityPub, pqcPub, signature []byte, generation int64) error {
	if isBot == 0 {
		if signerUserID != userID || e2ee.VerifyAccountKeyRecord(userID, uint64(generation), authPub, identityPub, pqcPub, signature) != nil {
			return ErrConflict
		}
		return nil
	}
	if hasClientE2EEKey == 0 || ownerUserID == "" || signerUserID != ownerUserID || len(pqcPub) != 0 || generation != 1 {
		return ErrConflict
	}
	var ownerAuthPub, ownerIdentityPub, ownerPQCPub, ownerSignature []byte
	var ownerGeneration int64
	var ownerSigner string
	var ownerIsBot, ownerDisabled int
	if err := tx.QueryRow(`SELECT auth_pubkey, identity_pubkey, pqc_kem_pubkey, key_generation, key_record_signature, key_record_signer_user_id, is_bot, disabled
		FROM users WHERE user_id = ?`, ownerUserID).Scan(&ownerAuthPub, &ownerIdentityPub, &ownerPQCPub, &ownerGeneration, &ownerSignature, &ownerSigner, &ownerIsBot, &ownerDisabled); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrConflict
		}
		return err
	}
	if ownerIsBot != 0 || ownerDisabled != 0 || ownerSigner != ownerUserID ||
		e2ee.VerifyAccountKeyRecord(ownerUserID, uint64(ownerGeneration), ownerAuthPub, ownerIdentityPub, ownerPQCPub, ownerSignature) != nil {
		return ErrConflict
	}
	if e2ee.VerifyBotAccountKeyRecord(userID, ownerUserID, uint64(generation), ownerAuthPub, identityPub, pqcPub, signature) != nil {
		return ErrConflict
	}
	return nil
}

func activeRoomKeyUsersTx(tx *sql.Tx) (map[string][]byte, error) {
	type recipient struct {
		userID, signerUserID, ownerUserID       string
		authPub, identityPub, pqcPub, signature []byte
		generation                              int64
		isBot, hasClientE2EEKey                 int
	}
	rows, err := tx.Query(`SELECT u.user_id, u.auth_pubkey, u.identity_pubkey, u.pqc_kem_pubkey,
		u.key_generation, u.key_record_signature, u.key_record_signer_user_id, u.is_bot,
		COALESCE(b.has_client_e2ee_key, 0), COALESCE(b.owner_user_id, '')
		FROM users u LEFT JOIN bots b ON b.user_id = u.user_id WHERE u.disabled = 0`)
	if err != nil {
		return nil, err
	}
	var snapshot []recipient
	for rows.Next() {
		var item recipient
		if err := rows.Scan(&item.userID, &item.authPub, &item.identityPub, &item.pqcPub,
			&item.generation, &item.signature, &item.signerUserID, &item.isBot, &item.hasClientE2EEKey, &item.ownerUserID); err != nil {
			_ = rows.Close()
			return nil, err
		}
		snapshot = append(snapshot, item)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	users := make(map[string][]byte)
	for _, item := range snapshot {
		// Non-chat bots are not room-key recipients. E2EE bots require an
		// owner-signed record, verified against the owner's own signed account key.
		if item.isBot != 0 && item.hasClientE2EEKey == 0 {
			continue
		}
		if item.userID == "" || e2ee.ValidateX25519PublicKey(item.identityPub) != nil || (len(item.pqcPub) != 0 && len(item.pqcPub) != 1568) {
			return nil, ErrConflict
		}
		if len(item.pqcPub) == 1568 && e2ee.ValidateMLKEM1024PublicKey(item.pqcPub) != nil {
			return nil, ErrConflict
		}
		if err := verifyRoomKeyRecipientRecordTx(tx, item.userID, item.signerUserID, item.ownerUserID, item.isBot, item.hasClientE2EEKey,
			item.authPub, item.identityPub, item.pqcPub, item.signature, item.generation); err != nil {
			return nil, err
		}
		users[item.userID] = item.pqcPub
	}
	return users, nil
}

func activeRoomKeyMCPRecipientsTx(tx *sql.Tx, now int64) (map[string]struct{}, error) {
	rows, err := tx.Query(
		`SELECT key_id, e2ee_pubkey FROM mcp_api_keys
		 WHERE revoked_at IS NULL
		   AND (expires_at IS NULL OR expires_at > ?)
		   AND e2ee_pubkey IS NOT NULL AND length(e2ee_pubkey) > 0`, now,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	keys := make(map[string]struct{})
	for rows.Next() {
		var keyID string
		var publicKey []byte
		if err := rows.Scan(&keyID, &publicKey); err != nil {
			return nil, err
		}
		if e2ee.ValidateX25519PublicKey(publicKey) != nil {
			return nil, ErrConflict
		}
		keys[keyID] = struct{}{}
	}
	return keys, rows.Err()
}
