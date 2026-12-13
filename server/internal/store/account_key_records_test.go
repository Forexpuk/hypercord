package store

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"sync"
	"testing"

	"hypercord/server/internal/e2ee"
)

func TestSetUserKeyRecordVerifiesSignatureAtStoreBoundary(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	authPub, authPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivate, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPub := identityPrivate.PublicKey().Bytes()
	user := User{
		UserID: "record-owner", Username: "record-owner", Role: "member", KdfSalt: "fixture",
		AuthPubkey: authPub, IdentityPubkey: identityPub, EncKeyBundle: "fixture", CreatedAt: 1,
	}
	device := Device{DeviceID: "record-owner-device", UserID: user.UserID, CreatedAt: 1, LastSeenAt: 1}
	if err := st.CreateUserAndDevice(user, device, nil); err != nil {
		t.Fatal(err)
	}
	message, err := e2ee.AccountKeyRecordMessage(user.UserID, 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	validSignature := ed25519.Sign(authPrivate, message)
	invalidSignature := append([]byte(nil), validSignature...)
	invalidSignature[0] ^= 0x80
	if err := st.SetUserKeyRecord(user.UserID, 1, invalidSignature); err != ErrConflict {
		t.Fatalf("invalid signature error=%v, want ErrConflict", err)
	}
	stored, err := st.GetUserByID(user.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.KeyGeneration != 0 || len(stored.KeyRecordSignature) != 0 || stored.KeyRecordSignerUserID != "" {
		t.Fatalf("invalid record mutated stored account: %+v", stored)
	}
	if err := st.SetUserKeyRecord(user.UserID, 1, validSignature); err != nil {
		t.Fatalf("valid signature rejected: %v", err)
	}
	stored, err = st.GetUserByID(user.UserID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.KeyGeneration != 1 || stored.KeyRecordSignerUserID != user.UserID || len(stored.KeyRecordSignature) != ed25519.SignatureSize {
		t.Fatalf("valid record was not stored: %+v", stored)
	}
}

func TestInsertUserRejectsUnverifiedAccountKeyRecord(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	authPub, authPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivate, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	userID := "insert-signed-account"
	identityPub := identityPrivate.PublicKey().Bytes()
	message, err := e2ee.AccountKeyRecordMessage(userID, 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	validSignature := ed25519.Sign(authPrivate, message)
	invalidSignature := append([]byte(nil), validSignature...)
	invalidSignature[0] ^= 0x40
	user := User{
		UserID: userID, Username: userID, Role: "member", KdfSalt: "fixture",
		AuthPubkey: authPub, IdentityPubkey: identityPub, KeyGeneration: 1,
		KeyRecordSignature: invalidSignature, KeyRecordSignerUserID: userID,
		EncKeyBundle: "fixture", BundleVersion: 2, CreatedAt: 1,
	}
	device := Device{DeviceID: userID + "-device", UserID: userID, CreatedAt: 1, LastSeenAt: 1}
	if err := st.CreateUserAndDevice(user, device, nil); err != ErrConflict {
		t.Fatalf("invalid signed account insert error=%v, want ErrConflict", err)
	}
	if _, err := st.GetUserByID(userID); err != ErrNotFound {
		t.Fatalf("invalid signed account was persisted: lookup error=%v", err)
	}
	user.KeyGeneration = 0
	user.KeyRecordSignature = nil
	user.KeyRecordSignerUserID = ""
	user.PQCKEMPubkey = make([]byte, 1568)
	if err := st.CreateUserAndDevice(user, device, nil); err != ErrConflict {
		t.Fatalf("unsigned initial account with a PQC key error=%v, want ErrConflict", err)
	}
	user.KeyGeneration = 1
	user.PQCKEMPubkey = nil

	user.KeyRecordSignature = validSignature
	user.KeyRecordSignerUserID = "mallory"
	if err := st.CreateUserAndDevice(user, device, nil); err != ErrConflict {
		t.Fatalf("substituted initial signer insert error=%v, want ErrConflict", err)
	}
	user.KeyRecordSignerUserID = userID
	if err := st.CreateUserAndDevice(user, device, nil); err != nil {
		t.Fatalf("valid signed account insert rejected: %v", err)
	}
	stored, err := st.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.KeyGeneration != 1 || stored.KeyRecordSignerUserID != userID || !bytes.Equal(stored.KeyRecordSignature, validSignature) {
		t.Fatalf("valid account key record was not preserved: %+v", stored)
	}
}

func TestSetUserKeyRecordGenerationUpgradeRequiresValidPreviousRecord(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	authPub, authPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivate, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	userID := "record-upgrade-owner"
	identityPub := identityPrivate.PublicKey().Bytes()
	initialMessage, err := e2ee.AccountKeyRecordMessage(userID, 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	initialSignature := ed25519.Sign(authPrivate, initialMessage)
	if err := st.CreateUserAndDevice(User{
		UserID: userID, Username: userID, Role: "member", KdfSalt: "fixture",
		AuthPubkey: authPub, IdentityPubkey: identityPub, KeyGeneration: 1,
		KeyRecordSignature: initialSignature, KeyRecordSignerUserID: userID,
		EncKeyBundle: "fixture", BundleVersion: 2, CreatedAt: 1,
	}, Device{DeviceID: userID + "-device", UserID: userID, CreatedAt: 1, LastSeenAt: 1}, nil); err != nil {
		t.Fatal(err)
	}
	_, pqcPublicKey, err := e2ee.GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	bundleGeneration := currentBundleRevisionGeneration(t, st)
	keyTx, err := st.DB.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := authorizeBundleRevisionWrite(keyTx, userID, 1, bundleGeneration); err != nil {
		t.Fatal(err)
	}
	if _, err := keyTx.Exec(`UPDATE users SET pqc_kem_pubkey = ?, bundle_revision = bundle_revision + 1 WHERE user_id = ?`, pqcPublicKey, userID); err != nil {
		t.Fatal(err)
	}
	if err := keyTx.Commit(); err != nil {
		t.Fatal(err)
	}
	generation2Message, err := e2ee.AccountKeyRecordMessage(userID, 2, identityPub, pqcPublicKey)
	if err != nil {
		t.Fatal(err)
	}
	generation2Signature := ed25519.Sign(authPrivate, generation2Message)
	if _, err := st.DB.Exec(`UPDATE users SET key_record_signature = ? WHERE user_id = ?`, make([]byte, 64), userID); err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserKeyRecord(userID, 2, generation2Signature); err != ErrConflict {
		t.Fatalf("generation-2 upgrade with forged generation-1 record error=%v, want ErrConflict", err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET key_record_signature = ?, key_record_signer_user_id = '' WHERE user_id = ?`, initialSignature, userID); err != nil {
		t.Fatal(err)
	}
	if err := st.SetUserKeyRecord(userID, 2, generation2Signature); err != nil {
		t.Fatalf("verified legacy generation-1 record should upgrade and backfill self signer: %v", err)
	}
	stored, err := st.GetUserByID(userID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.KeyGeneration != 2 || stored.KeyRecordSignerUserID != userID || !bytes.Equal(stored.KeyRecordSignature, generation2Signature) {
		t.Fatalf("generation-2 upgrade did not commit the verified owner record: %+v", stored)
	}
}

func TestRegisterUserPQCKeyAndBundleVerifiesSignaturesAndSerializesRetries(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	authPub, authPrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	identityPrivate, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	userID := "pqc-record-account"
	identityPub := identityPrivate.PublicKey().Bytes()
	initialMessage, err := e2ee.AccountKeyRecordMessage(userID, 1, identityPub, nil)
	if err != nil {
		t.Fatal(err)
	}
	initialSignature := ed25519.Sign(authPrivate, initialMessage)
	initialBundle := `{"n":"` + base64.RawURLEncoding.EncodeToString(make([]byte, 24)) + `","c":"` + base64.RawURLEncoding.EncodeToString(make([]byte, 32)) + `"}`
	if err := st.CreateUserAndDevice(User{
		UserID: userID, Username: userID, Role: "member", KdfSalt: "fixture",
		AuthPubkey: authPub, IdentityPubkey: identityPub, KeyGeneration: 1,
		KeyRecordSignature: initialSignature, KeyRecordSignerUserID: userID,
		EncKeyBundle: initialBundle, BundleVersion: 2, CreatedAt: 1,
	}, Device{DeviceID: userID + "-device", UserID: userID, CreatedAt: 1, LastSeenAt: 1}, nil); err != nil {
		t.Fatal(err)
	}

	_, pqcPublicKey, err := e2ee.GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	generation2Message, err := e2ee.AccountKeyRecordMessage(userID, 2, identityPub, pqcPublicKey)
	if err != nil {
		t.Fatal(err)
	}
	generation2Signature := ed25519.Sign(authPrivate, generation2Message)
	invalidSignature := append([]byte(nil), generation2Signature...)
	invalidSignature[0] ^= 0x20
	updatedBundle := `{"n":"` + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{1}, 24)) + `","c":"` + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32)) + `"}`
	bundleGeneration := currentBundleRevisionGeneration(t, st)
	if _, err := st.RegisterUserPQCKeyAndBundle(userID, pqcPublicKey, updatedBundle, 2, 1, bundleGeneration, invalidSignature); err != ErrConflict {
		t.Fatalf("invalid generation-2 signature error=%v, want ErrConflict", err)
	}
	state, err := st.GetUserPQCRegistrationState(userID)
	if err != nil {
		t.Fatal(err)
	}
	if state.KeyGeneration != 1 || len(state.PublicKey) != 0 || state.EncryptedBundle != initialBundle || !bytes.Equal(state.KeyRecordSignature, initialSignature) {
		t.Fatalf("invalid PQC registration mutated the generation-1 state: %+v", state)
	}
	if _, err := st.DB.Exec(`UPDATE users SET key_record_signer_user_id = 'mallory' WHERE user_id = ?`, userID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.RegisterUserPQCKeyAndBundle(userID, pqcPublicKey, updatedBundle, 2, 1, bundleGeneration, generation2Signature); err != ErrConflict {
		t.Fatalf("PQC registration with a substituted signer error=%v, want ErrConflict", err)
	}
	if _, err := st.DB.Exec(`UPDATE users SET key_record_signer_user_id = ? WHERE user_id = ?`, userID, userID); err != nil {
		t.Fatal(err)
	}

	// A second session advances the encrypted bundle after this client loaded
	// revision 1. PQC enrollment from that stale snapshot must not overwrite it.
	interveningBundle := `{"n":"` + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{3}, 24)) + `","c":"` + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{4}, 32)) + `"}`
	expectedRevision := int64(1)
	newRevision, err := st.UpdateUserBundleVersionWithRevision(userID, interveningBundle, 2, "", &expectedRevision, bundleGeneration)
	if err != nil || newRevision != 2 {
		t.Fatalf("concurrent bundle update revision=%d err=%v, want revision 2", newRevision, err)
	}
	if _, err := st.RegisterUserPQCKeyAndBundle(userID, pqcPublicKey, updatedBundle, 2, 1, bundleGeneration, generation2Signature); err != ErrConflict {
		t.Fatalf("stale PQC enrollment error=%v, want ErrConflict", err)
	}
	state, err = st.GetUserPQCRegistrationState(userID)
	if err != nil {
		t.Fatal(err)
	}
	if state.BundleRevision != 2 || state.EncryptedBundle != interveningBundle || len(state.PublicKey) != 0 || state.KeyGeneration != 1 {
		t.Fatalf("stale PQC enrollment overwrote a newer bundle: %+v", state)
	}

	// The client reloads/merges the newer bundle and retries against revision 2.
	mergedBundle := `{"n":"` + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{5}, 24)) + `","c":"` + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{6}, 32)) + `"}`
	expectedRevision = 2
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := st.RegisterUserPQCKeyAndBundle(userID, pqcPublicKey, mergedBundle, 2, expectedRevision, bundleGeneration, generation2Signature)
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("concurrent exact PQC registration retry failed: %v", err)
		}
	}
	state, err = st.GetUserPQCRegistrationState(userID)
	if err != nil {
		t.Fatal(err)
	}
	if state.KeyGeneration != 2 || state.BundleRevision != 3 || !bytes.Equal(state.PublicKey, pqcPublicKey) || state.EncryptedBundle != mergedBundle || !bytes.Equal(state.KeyRecordSignature, generation2Signature) {
		t.Fatalf("atomic PQC registration state mismatch: %+v", state)
	}
	if err := st.InvalidateBundleRevisionsAfterRestore(); err != nil {
		t.Fatalf("simulate post-backup restore generation rotation: %v", err)
	}
	restoredState, err := st.GetUserPQCRegistrationState(userID)
	if err != nil {
		t.Fatal(err)
	}
	if restoredState.BundleRevision != 4 || restoredState.BundleRevisionGeneration == bundleGeneration {
		t.Fatalf("restore did not advance revision and generation: %+v", restoredState)
	}
	if revision, err := st.RegisterUserPQCKeyAndBundle(userID, pqcPublicKey, mergedBundle, 2, 2, bundleGeneration, generation2Signature); !errors.Is(err, ErrConflict) || revision != restoredState.BundleRevision {
		t.Fatalf("pre-restore exact PQC retry was accepted: revision=%d err=%v", revision, err)
	}
	if revision, err := st.RegisterUserPQCKeyAndBundle(userID, pqcPublicKey, mergedBundle, 2, 3, restoredState.BundleRevisionGeneration, generation2Signature); err != nil || revision != restoredState.BundleRevision {
		t.Fatalf("current-generation exact PQC retry failed: revision=%d err=%v", revision, err)
	}
}
