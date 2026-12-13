package api

import (
	"bytes"
	"crypto/ecdh"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/fxamacker/cbor/v2"
	"github.com/google/uuid"

	"hypercord/server/internal/auth"
	"hypercord/server/internal/config"
	"hypercord/server/internal/e2ee"
	"hypercord/server/internal/store"
	"hypercord/server/internal/ws"
)

func setupV16APIServer(t *testing.T) (*Server, http.Handler, *store.Store, string, string, string, string, ed25519.PrivateKey, []byte, ed25519.PrivateKey) {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	am := auth.NewManager()
	hub := ws.NewHub(st, nil)
	cfg := config.Config{MCPEnabled: true, MaxUsers: 10, MaxBots: 10, AppVersion: "1.6.0", AllowedOrigins: []string{"https://hc.nexxrt.com"}}
	srv := NewServer(cfg, st, am, hub, nil)
	h := srv.Routes()

	adminID := "u-v16-admin"
	memberID := "u-v16-bob"
	now := time.Now().Unix()
	createUser := func(id, uname, role string, verified bool) (string, ed25519.PrivateKey, []byte) {
		authPublicKey, authPrivateKey, err := ed25519.GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		identityPrivateKey, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			t.Fatal(err)
		}
		identityPublicKey := identityPrivateKey.PublicKey().Bytes()
		keyRecordMessage, err := e2ee.AccountKeyRecordMessage(id, 1, identityPublicKey, nil)
		if err != nil {
			t.Fatal(err)
		}
		keyRecordSignature := ed25519.Sign(authPrivateKey, keyRecordMessage)
		u := store.User{
			UserID: id, Username: uname, DisplayName: uname, Role: role,
			KdfSalt: "0123456789abcdef0123456789abcdef", AuthPubkey: authPublicKey, IdentityPubkey: identityPublicKey,
			KeyGeneration: 1, KeyRecordSignature: keyRecordSignature, KeyRecordSignerUserID: id,
			EncKeyBundle: "{}", BundleVersion: 2, CreatedAt: now, TotpVerified: verified, TotpSecret: "JBSWY3DPEHPK3PXP",
		}
		d := store.Device{DeviceID: "dev-" + uname, UserID: id, DeviceName: "Web", CreatedAt: now, LastSeenAt: now}
		if err := st.CreateUserByAdmin(10, u, d, nil); err != nil {
			t.Fatal(err)
		}
		rawTok, hashTok, _ := auth.NewToken()
		if err := st.CreateSession(hashTok, id, d.DeviceID, time.Now().Add(time.Hour).Unix()); err != nil {
			t.Fatal(err)
		}
		return rawTok, authPrivateKey, identityPublicKey
	}
	adminTok, adminPrivateKey, adminIdentityPublicKey := createUser(adminID, "alice", "admin", true)
	memberTok, memberPrivateKey, _ := createUser(memberID, "bob", "member", true)
	return srv, h, st, adminID, adminTok, memberID, memberTok, adminPrivateKey, adminIdentityPublicKey, memberPrivateKey
}

func doJSONReq(h http.Handler, method, path, tok string, body any, headers map[string]string) *httptest.ResponseRecorder {
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rr := httptest.NewRecorder()
	h.ServeHTTP(rr, req)
	return rr
}

func v16PasskeyRegistrationBeginBody() map[string]any {
	return map[string]any{"registration_proof_version": 2}
}

func buildV16WebAuthnRegistrationData(t *testing.T, rpID string, credentialID []byte, coseKey map[int64]any, signCount uint32) []byte {
	t.Helper()
	encodedKey, err := cbor.Marshal(coseKey)
	if err != nil {
		t.Fatal(err)
	}
	authData := make([]byte, 55+len(credentialID)+len(encodedKey))
	rpHash := sha256.Sum256([]byte(rpID))
	copy(authData[:32], rpHash[:])
	authData[32] = 0x45 // UP|UV|AT
	binary.BigEndian.PutUint32(authData[33:37], signCount)
	binary.BigEndian.PutUint16(authData[53:55], uint16(len(credentialID)))
	copy(authData[55:55+len(credentialID)], credentialID)
	copy(authData[55+len(credentialID):], encodedKey)
	return authData
}

func v16LegacyPasskeyRegistrationPayload(pubKeySPKI string, alg int, authenticatorData string) []byte {
	return []byte("legacy\x00" + strings.TrimSpace(pubKeySPKI) + "\x00" + strconv.Itoa(alg) + "\x00" + strings.TrimSpace(authenticatorData))
}

func signV16PasskeyRegistrationProof(privateKey ed25519.PrivateKey, userID, deviceID, challenge string, credentialID, clientDataJSON, registrationPayload []byte) string {
	message := auth.WebAuthnRegistrationProofMessage(userID, deviceID, challenge, credentialID, clientDataJSON, registrationPayload)
	return base64.RawURLEncoding.EncodeToString(ed25519.Sign(privateKey, message))
}

func buildV16WebAuthnAttestationObject(t *testing.T, authData []byte) []byte {
	t.Helper()
	encoded, err := cbor.Marshal(map[string]any{
		"fmt":      "none",
		"attStmt":  map[string]any{},
		"authData": authData,
	})
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func v16ES256COSEKey(t *testing.T, publicKey *ecdsa.PublicKey) map[int64]any {
	t.Helper()
	point, err := publicKey.Bytes()
	if err != nil || len(point) != 65 || point[0] != 0x04 {
		t.Fatalf("encode ES256 COSE test key: %v", err)
	}
	return map[int64]any{1: int64(2), 3: int64(-7), -1: int64(1), -2: point[1:33], -3: point[33:65]}
}

func v16Ed25519COSEKey(publicKey ed25519.PublicKey) map[int64]any {
	return map[int64]any{1: int64(1), 3: int64(-8), -1: int64(6), -2: []byte(publicKey)}
}

func TestV16PasskeysFullHTTPLifecycleAndSecurityGuards(t *testing.T) {
	_, h, st, adminID, adminTok, memberID, memberTok, adminPrivateKey, _, memberPrivateKey := setupV16APIServer(t)
	originHdr := map[string]string{"Origin": "https://hc.nexxrt.com"}

	// 0. Disallowed Origin MUST be rejected with 403.
	if rrEvil := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, nil, map[string]string{"Origin": "https://evil.example"}); rrEvil.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for disallowed origin, got %d %s", rrEvil.Code, rrEvil.Body.String())
	}

	// 1. Register ES256 Passkey for alice.
	rrBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	if rrBegin.Code != http.StatusOK {
		t.Fatalf("register/begin failed: %d %s", rrBegin.Code, rrBegin.Body.String())
	}
	var beginResp struct {
		Challenge string `json:"challenge"`
		RP        struct {
			ID string `json:"id"`
		} `json:"rp"`
		ExcludeCredentials []struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		} `json:"excludeCredentials"`
		AuthenticatorSelection struct {
			UserVerification string `json:"userVerification"`
			ResidentKey      string `json:"residentKey"`
		} `json:"authenticatorSelection"`
		Attestation               string   `json:"attestation"`
		RegistrationProofRequired bool     `json:"registration_proof_required"`
		LegacyExcludeCredentials  []string `json:"exclude_credentials"`
	}
	if err := json.Unmarshal(rrBegin.Body.Bytes(), &beginResp); err != nil {
		t.Fatal(err)
	}
	if beginResp.RP.ID != "hc.nexxrt.com" || len(beginResp.ExcludeCredentials) != 0 || len(beginResp.LegacyExcludeCredentials) != 0 || beginResp.AuthenticatorSelection.UserVerification != "required" || beginResp.AuthenticatorSelection.ResidentKey != "discouraged" || beginResp.Attestation != "none" || !beginResp.RegistrationProofRequired {
		t.Fatalf("registration options do not follow the WebAuthn contract: %+v", beginResp)
	}

	ecPriv, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	credAliceBytes := []byte("cred-alice-1")
	credAliceID := base64.RawURLEncoding.EncodeToString(credAliceBytes)
	rpHash := sha256.Sum256([]byte("hc.nexxrt.com"))

	clientDataCreate, _ := json.Marshal(map[string]any{
		"type":      "webauthn.create",
		"challenge": beginResp.Challenge,
		"origin":    "https://hc.nexxrt.com",
	})
	regAuthData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", credAliceBytes, v16ES256COSEKey(t, &ecPriv.PublicKey), 0)

	// Malformed pubkey_spki must be rejected (400), even when the authenticator data is valid.
	badCredentialBytes := []byte("cred-bad")
	badRegAuthData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", badCredentialBytes, v16ES256COSEKey(t, &ecPriv.PublicKey), 0)
	badPubSPKI := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0xab}, 64))
	badAuthDataB64 := base64.RawURLEncoding.EncodeToString(badRegAuthData)
	rrBadPub := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":          beginResp.Challenge,
		"auth_signature":     signV16PasskeyRegistrationProof(adminPrivateKey, adminID, "dev-alice", beginResp.Challenge, badCredentialBytes, clientDataCreate, v16LegacyPasskeyRegistrationPayload(badPubSPKI, -7, badAuthDataB64)),
		"cred_id":            base64.RawURLEncoding.EncodeToString(badCredentialBytes),
		"pubkey_spki":        badPubSPKI,
		"alg":                -7,
		"client_data_json":   base64.RawURLEncoding.EncodeToString(clientDataCreate),
		"authenticator_data": badAuthDataB64,
	}, originHdr)
	if rrBadPub.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid pubkey_spki, got %d: %s", rrBadPub.Code, rrBadPub.Body.String())
	}

	// Registration without authenticator proof must fail closed; authenticator data is not optional.
	rrMissingBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	var missingBegin struct {
		Challenge string `json:"challenge"`
	}
	if rrMissingBegin.Code != http.StatusOK || json.Unmarshal(rrMissingBegin.Body.Bytes(), &missingBegin) != nil {
		t.Fatalf("register/begin for missing-data test failed: %d %s", rrMissingBegin.Code, rrMissingBegin.Body.String())
	}
	missingClientData, _ := json.Marshal(map[string]any{
		"type": "webauthn.create", "challenge": missingBegin.Challenge, "origin": "https://hc.nexxrt.com",
	})
	missingCredentialBytes := []byte("missing-authenticator")
	missingPubKeySPKIBytes, err := x509.MarshalPKIXPublicKey(&ecPriv.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	missingPubKeySPKI := base64.RawURLEncoding.EncodeToString(missingPubKeySPKIBytes)
	rrMissingData := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":          missingBegin.Challenge,
		"auth_signature":     signV16PasskeyRegistrationProof(adminPrivateKey, adminID, "dev-alice", missingBegin.Challenge, missingCredentialBytes, missingClientData, v16LegacyPasskeyRegistrationPayload(missingPubKeySPKI, -7, "")),
		"cred_id":            base64.RawURLEncoding.EncodeToString(missingCredentialBytes),
		"pubkey_spki":        missingPubKeySPKI,
		"alg":                -7,
		"authenticator_data": "",
		"client_data_json":   base64.RawURLEncoding.EncodeToString(missingClientData),
	}, originHdr)
	if rrMissingData.Code != http.StatusBadRequest {
		t.Fatalf("registration without authenticator proof must return 400, got %d: %s", rrMissingData.Code, rrMissingData.Body.String())
	}

	// Re-issue challenge (prior was single-use consumed) and register valid ES256 credential.
	rrBegin = doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	if rrBegin.Code != http.StatusOK {
		t.Fatalf("register/begin retry failed: %d %s", rrBegin.Code, rrBegin.Body.String())
	}
	if err := json.Unmarshal(rrBegin.Body.Bytes(), &beginResp); err != nil {
		t.Fatal(err)
	}
	// The unauthenticated login endpoint must not consume an enrollment challenge.
	rrWrongPurpose := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/finish", "", map[string]any{
		"challenge": beginResp.Challenge,
	}, originHdr)
	if rrWrongPurpose.Code != http.StatusUnauthorized {
		t.Fatalf("login finish must reject a registration challenge: %d %s", rrWrongPurpose.Code, rrWrongPurpose.Body.String())
	}
	clientDataCreate, _ = json.Marshal(map[string]any{
		"type":      "webauthn.create",
		"challenge": beginResp.Challenge,
		"origin":    "https://hc.nexxrt.com",
	})
	regAttestationObject := buildV16WebAuthnAttestationObject(t, regAuthData)
	rrReg := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":          beginResp.Challenge,
		"auth_signature":     signV16PasskeyRegistrationProof(adminPrivateKey, adminID, "dev-alice", beginResp.Challenge, credAliceBytes, clientDataCreate, regAttestationObject),
		"cred_id":            credAliceID,
		"name":               "YubiKey 5",
		"client_data_json":   base64.RawURLEncoding.EncodeToString(clientDataCreate),
		"attestation_object": base64.RawURLEncoding.EncodeToString(regAttestationObject),
	}, originHdr)
	if rrReg.Code != http.StatusCreated {
		t.Fatalf("register/finish failed: %d %s", rrReg.Code, rrReg.Body.String())
	}

	// CBOR null is not the empty map required by fmt=none and must never be persisted.
	rrNullBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	var nullBegin struct {
		Challenge string `json:"challenge"`
	}
	if rrNullBegin.Code != http.StatusOK || json.Unmarshal(rrNullBegin.Body.Bytes(), &nullBegin) != nil {
		t.Fatalf("null-attestation registration begin failed: %d %s", rrNullBegin.Code, rrNullBegin.Body.String())
	}
	nullCredentialID := []byte("null-attstmt-credential")
	nullClientData, _ := json.Marshal(map[string]any{
		"type": "webauthn.create", "challenge": nullBegin.Challenge, "origin": "https://hc.nexxrt.com",
	})
	nullAuthData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", nullCredentialID, v16ES256COSEKey(t, &ecPriv.PublicKey), 0)
	nullAttestation, err := cbor.Marshal(map[string]any{
		"fmt": "none", "attStmt": nil, "authData": nullAuthData,
	})
	if err != nil {
		t.Fatal(err)
	}
	rrNullFinish := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":          nullBegin.Challenge,
		"auth_signature":     signV16PasskeyRegistrationProof(adminPrivateKey, adminID, "dev-alice", nullBegin.Challenge, nullCredentialID, nullClientData, nullAttestation),
		"cred_id":            base64.RawURLEncoding.EncodeToString(nullCredentialID),
		"client_data_json":   base64.RawURLEncoding.EncodeToString(nullClientData),
		"attestation_object": base64.RawURLEncoding.EncodeToString(nullAttestation),
	}, originHdr)
	if rrNullFinish.Code != http.StatusBadRequest {
		t.Fatalf("null attStmt must be rejected at the API boundary, got %d: %s", rrNullFinish.Code, rrNullFinish.Body.String())
	}
	if _, err := st.GetWebAuthnCredentialByID(base64.RawURLEncoding.EncodeToString(nullCredentialID)); err == nil {
		t.Fatal("passkey with null attStmt was persisted")
	}

	// A stolen bearer token alone must not be sufficient to enroll an attacker-controlled key.
	rrStolenBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	var stolenBegin struct {
		Challenge string `json:"challenge"`
	}
	if rrStolenBegin.Code != http.StatusOK || json.Unmarshal(rrStolenBegin.Body.Bytes(), &stolenBegin) != nil {
		t.Fatalf("stolen-session registration begin failed: %d %s", rrStolenBegin.Code, rrStolenBegin.Body.String())
	}
	stolenCredentialID := base64.RawURLEncoding.EncodeToString([]byte("attacker-key-with-stolen-session"))
	stolenClientData, _ := json.Marshal(map[string]any{
		"type": "webauthn.create", "challenge": stolenBegin.Challenge, "origin": "https://hc.nexxrt.com",
	})
	stolenAuthData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", []byte("attacker-key-with-stolen-session"), v16ES256COSEKey(t, &ecPriv.PublicKey), 0)
	rrStolenFinish := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":          stolenBegin.Challenge,
		"cred_id":            stolenCredentialID,
		"client_data_json":   base64.RawURLEncoding.EncodeToString(stolenClientData),
		"attestation_object": base64.RawURLEncoding.EncodeToString(buildV16WebAuthnAttestationObject(t, stolenAuthData)),
	}, originHdr)
	if rrStolenFinish.Code != http.StatusUnauthorized {
		t.Fatalf("a bearer token without the account authentication-key proof must not enroll a passkey: %d %s", rrStolenFinish.Code, rrStolenFinish.Body.String())
	}
	if _, err := st.GetWebAuthnCredentialByID(stolenCredentialID); err == nil {
		t.Fatal("passkey was persisted without the account authentication-key proof")
	}

	// A valid proof from another account must not authorize enrollment on this account.
	rrWrongKeyBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	var wrongKeyBegin struct {
		Challenge string `json:"challenge"`
	}
	if rrWrongKeyBegin.Code != http.StatusOK || json.Unmarshal(rrWrongKeyBegin.Body.Bytes(), &wrongKeyBegin) != nil {
		t.Fatalf("wrong-key registration begin failed: %d %s", rrWrongKeyBegin.Code, rrWrongKeyBegin.Body.String())
	}
	wrongKeyCredential := []byte("other-account-auth-key")
	wrongKeyClientData, _ := json.Marshal(map[string]any{
		"type": "webauthn.create", "challenge": wrongKeyBegin.Challenge, "origin": "https://hc.nexxrt.com",
	})
	wrongKeyAuthData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", wrongKeyCredential, v16ES256COSEKey(t, &ecPriv.PublicKey), 0)
	wrongKeyAttestationObject := buildV16WebAuthnAttestationObject(t, wrongKeyAuthData)
	rrWrongKeyFinish := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":          wrongKeyBegin.Challenge,
		"auth_signature":     signV16PasskeyRegistrationProof(memberPrivateKey, adminID, "dev-alice", wrongKeyBegin.Challenge, wrongKeyCredential, wrongKeyClientData, wrongKeyAttestationObject),
		"cred_id":            base64.RawURLEncoding.EncodeToString(wrongKeyCredential),
		"client_data_json":   base64.RawURLEncoding.EncodeToString(wrongKeyClientData),
		"attestation_object": base64.RawURLEncoding.EncodeToString(wrongKeyAttestationObject),
	}, originHdr)
	if rrWrongKeyFinish.Code != http.StatusUnauthorized {
		t.Fatalf("another account's authentication key must not authorize enrollment: %d %s", rrWrongKeyFinish.Code, rrWrongKeyFinish.Body.String())
	}
	if _, err := st.GetWebAuthnCredentialByID(base64.RawURLEncoding.EncodeToString(wrongKeyCredential)); err == nil {
		t.Fatal("passkey was persisted with another account's authentication-key proof")
	}

	// The account-key proof must bind the exact attestation bytes, not just the challenge.
	rrSubstitutionBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	var substitutionBegin struct {
		Challenge string `json:"challenge"`
	}
	if rrSubstitutionBegin.Code != http.StatusOK || json.Unmarshal(rrSubstitutionBegin.Body.Bytes(), &substitutionBegin) != nil {
		t.Fatalf("substitution registration begin failed: %d %s", rrSubstitutionBegin.Code, rrSubstitutionBegin.Body.String())
	}
	substitutionCredential := []byte("attestation-substitution")
	substitutionClientData, _ := json.Marshal(map[string]any{
		"type": "webauthn.create", "challenge": substitutionBegin.Challenge, "origin": "https://hc.nexxrt.com",
	})
	substitutionAuthData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", substitutionCredential, v16ES256COSEKey(t, &ecPriv.PublicKey), 0)
	originalAttestation := buildV16WebAuthnAttestationObject(t, substitutionAuthData)
	proofForOriginalAttestation := signV16PasskeyRegistrationProof(adminPrivateKey, adminID, "dev-alice", substitutionBegin.Challenge, substitutionCredential, substitutionClientData, originalAttestation)
	substitutedAttestation := append([]byte(nil), originalAttestation...)
	substitutedAttestation[len(substitutedAttestation)-1] ^= 0x01
	rrSubstitutionFinish := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":          substitutionBegin.Challenge,
		"auth_signature":     proofForOriginalAttestation,
		"cred_id":            base64.RawURLEncoding.EncodeToString(substitutionCredential),
		"client_data_json":   base64.RawURLEncoding.EncodeToString(substitutionClientData),
		"attestation_object": base64.RawURLEncoding.EncodeToString(substitutedAttestation),
	}, originHdr)
	if rrSubstitutionFinish.Code != http.StatusUnauthorized {
		t.Fatalf("registration payload substitution was not rejected by the account-key proof: %d %s", rrSubstitutionFinish.Code, rrSubstitutionFinish.Body.String())
	}
	if _, err := st.GetWebAuthnCredentialByID(base64.RawURLEncoding.EncodeToString(substitutionCredential)); err == nil {
		t.Fatal("passkey was persisted after attestation payload substitution")
	}

	// 1a. A second registration challenge must exclude the already enrolled credential.
	rrExclude := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	var excludeResp struct {
		ExcludeCredentials []struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		} `json:"excludeCredentials"`
	}
	if rrExclude.Code != http.StatusOK || json.Unmarshal(rrExclude.Body.Bytes(), &excludeResp) != nil || len(excludeResp.ExcludeCredentials) != 1 || excludeResp.ExcludeCredentials[0].Type != "public-key" || excludeResp.ExcludeCredentials[0].ID != credAliceID {
		t.Fatalf("registered credential was not returned in standard excludeCredentials: status=%d body=%s parsed=%+v", rrExclude.Code, rrExclude.Body.String(), excludeResp)
	}

	// 2. Cross-user DELETE MUST fail (404).
	if rrDelCross := doJSONReq(h, http.MethodDelete, "/api/auth/passkeys/"+credAliceID, memberTok, nil, nil); rrDelCross.Code != http.StatusNotFound {
		t.Fatalf("bob deleted alice's passkey! status=%d", rrDelCross.Code)
	}

	// 3. Username/passkey enumeration guard: unknown user AND bob (no passkeys) both return 401!
	rrUnknown := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/begin", "", map[string]any{"username": "nobody"}, originHdr)
	rrNoKeys := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/begin", "", map[string]any{"username": "bob"}, originHdr)
	if rrUnknown.Code != http.StatusUnauthorized || rrNoKeys.Code != http.StatusUnauthorized {
		t.Fatalf("enumeration oracle detected: unknown=%d noKeys=%d", rrUnknown.Code, rrNoKeys.Code)
	}

	// 4. Login with valid ES256 assertion (signCount=5) succeeds and returns working session token.
	rrLoginBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/begin", "", map[string]any{"username": "alice"}, originHdr)
	if rrLoginBegin.Code != http.StatusOK {
		t.Fatalf("login/begin failed: %d %s", rrLoginBegin.Code, rrLoginBegin.Body.String())
	}
	var loginBegin struct {
		Challenge        string   `json:"challenge"`
		RPID             string   `json:"rpId"`
		LegacyRPID       string   `json:"rp_id"`
		LegacyAllowIDs   []string `json:"allow_credentials"`
		AllowCredentials []struct {
			Type string `json:"type"`
			ID   string `json:"id"`
		} `json:"allowCredentials"`
		UserVerification string `json:"userVerification"`
	}
	if err := json.Unmarshal(rrLoginBegin.Body.Bytes(), &loginBegin); err != nil {
		t.Fatal(err)
	}
	if loginBegin.RPID != "hc.nexxrt.com" || loginBegin.LegacyRPID != loginBegin.RPID || loginBegin.UserVerification != "required" || len(loginBegin.AllowCredentials) != 1 || loginBegin.AllowCredentials[0].Type != "public-key" || loginBegin.AllowCredentials[0].ID != credAliceID || len(loginBegin.LegacyAllowIDs) != 1 || loginBegin.LegacyAllowIDs[0] != credAliceID {
		t.Fatalf("login options do not follow the WebAuthn contract: %+v", loginBegin)
	}

	signLogin := func(challenge string, flags byte, signCount uint32) (adB64, cdB64, sigB64 string) {
		cd, _ := json.Marshal(map[string]any{
			"type":      "webauthn.get",
			"challenge": challenge,
			"origin":    "https://hc.nexxrt.com",
		})
		ad := make([]byte, 37)
		copy(ad[:32], rpHash[:])
		ad[32] = flags
		binary.BigEndian.PutUint32(ad[33:37], signCount)
		cHash := sha256.Sum256(cd)
		signed := append(append([]byte{}, ad...), cHash[:]...)
		digest := sha256.Sum256(signed)
		sig, _ := ecdsa.SignASN1(rand.Reader, ecPriv, digest[:])
		return base64.RawURLEncoding.EncodeToString(ad), base64.RawURLEncoding.EncodeToString(cd), base64.RawURLEncoding.EncodeToString(sig)
	}

	ad5, cd5, sig5 := signLogin(loginBegin.Challenge, 0x05, 5)
	rrLoginFin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/finish", "", map[string]any{
		"challenge":          loginBegin.Challenge,
		"cred_id":            credAliceID,
		"authenticator_data": ad5,
		"client_data_json":   cd5,
		"signature":          sig5,
		"device_id":          "dev-passkey-1",
		"device_name":        "Passkey Test",
	}, originHdr)
	var passkeyLogin struct {
		SessionToken             string `json:"session_token"`
		BundleRevision           int64  `json:"bundle_revision"`
		BundleRevisionGeneration string `json:"bundle_revision_generation"`
	}
	if rrLoginFin.Code != http.StatusOK || json.Unmarshal(rrLoginFin.Body.Bytes(), &passkeyLogin) != nil || passkeyLogin.SessionToken == "" || passkeyLogin.BundleRevision < 1 || len(passkeyLogin.BundleRevisionGeneration) != 32 {
		t.Fatalf("passkey login/finish omitted authenticated bundle CAS state: %d %s", rrLoginFin.Code, rrLoginFin.Body.String())
	}

	// 5. signCount=0 rollback attack against stored signCount=5 MUST fail (401) and keep DB sign_count == 5!
	rrLoginBegin2 := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/begin", "", map[string]any{"username": "alice"}, originHdr)
	_ = json.Unmarshal(rrLoginBegin2.Body.Bytes(), &loginBegin)
	ad0, cd0, sig0 := signLogin(loginBegin.Challenge, 0x05, 0)
	rrRollback := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/finish", "", map[string]any{
		"challenge":          loginBegin.Challenge,
		"cred_id":            credAliceID,
		"authenticator_data": ad0,
		"client_data_json":   cd0,
		"signature":          sig0,
	}, originHdr)
	if rrRollback.Code != http.StatusUnauthorized {
		t.Fatalf("signCount=0 rollback MUST return 401, got %d", rrRollback.Code)
	}
	credAfter, err := st.GetWebAuthnCredentialByID(credAliceID)
	if err != nil || credAfter.SignCount != 5 {
		t.Fatalf("expected DB sign_count to remain 5 after blocked rollback, got %+v err=%v", credAfter, err)
	}

	// 6. Register & login with Ed25519 (alg=-8) passkey as well.
	edPub, edPriv, _ := ed25519.GenerateKey(rand.Reader)
	edCredentialBytes := []byte("cred-bob-ed")
	edCredentialID := base64.RawURLEncoding.EncodeToString(edCredentialBytes)
	rrEdBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", memberTok, v16PasskeyRegistrationBeginBody(), originHdr)
	if rrEdBegin.Code != http.StatusOK {
		t.Fatalf("Ed25519 register/begin failed: %d %s", rrEdBegin.Code, rrEdBegin.Body.String())
	}
	if err := json.Unmarshal(rrEdBegin.Body.Bytes(), &beginResp); err != nil {
		t.Fatal(err)
	}
	cdEdCreate, _ := json.Marshal(map[string]any{"type": "webauthn.create", "challenge": beginResp.Challenge, "origin": "https://hc.nexxrt.com"})
	edRegAuthData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", edCredentialBytes, v16Ed25519COSEKey(edPub), 0)
	edAttestationObject := buildV16WebAuthnAttestationObject(t, edRegAuthData)
	rrEdReg := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", memberTok, map[string]any{
		"challenge":          beginResp.Challenge,
		"auth_signature":     signV16PasskeyRegistrationProof(memberPrivateKey, memberID, "dev-bob", beginResp.Challenge, edCredentialBytes, cdEdCreate, edAttestationObject),
		"cred_id":            edCredentialID,
		"name":               "Ed25519 Key",
		"client_data_json":   base64.RawURLEncoding.EncodeToString(cdEdCreate),
		"attestation_object": base64.RawURLEncoding.EncodeToString(edAttestationObject),
	}, originHdr)
	if rrEdReg.Code != http.StatusCreated {
		t.Fatalf("Ed25519 register failed: %d %s", rrEdReg.Code, rrEdReg.Body.String())
	}
	rrEdLoginBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/begin", "", map[string]any{"username": "bob"}, originHdr)
	_ = json.Unmarshal(rrEdLoginBegin.Body.Bytes(), &loginBegin)
	cdEdGet, _ := json.Marshal(map[string]any{"type": "webauthn.get", "challenge": loginBegin.Challenge, "origin": "https://hc.nexxrt.com"})
	adEd := make([]byte, 37)
	copy(adEd[:32], rpHash[:])
	adEd[32] = 0x05
	binary.BigEndian.PutUint32(adEd[33:37], 1)
	cHashEd := sha256.Sum256(cdEdGet)
	sigEd := ed25519.Sign(edPriv, append(append([]byte{}, adEd...), cHashEd[:]...))
	rrEdLoginFin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/finish", "", map[string]any{
		"challenge":          loginBegin.Challenge,
		"cred_id":            edCredentialID,
		"authenticator_data": base64.RawURLEncoding.EncodeToString(adEd),
		"client_data_json":   base64.RawURLEncoding.EncodeToString(cdEdGet),
		"signature":          base64.RawURLEncoding.EncodeToString(sigEd),
	}, originHdr)
	var edPasskeyLogin struct {
		SessionToken             string `json:"session_token"`
		BundleRevision           int64  `json:"bundle_revision"`
		BundleRevisionGeneration string `json:"bundle_revision_generation"`
	}
	if rrEdLoginFin.Code != http.StatusOK || json.Unmarshal(rrEdLoginFin.Body.Bytes(), &edPasskeyLogin) != nil || edPasskeyLogin.SessionToken == "" || edPasskeyLogin.BundleRevision < 1 || len(edPasskeyLogin.BundleRevisionGeneration) != 32 {
		t.Fatalf("Ed25519 passkey login omitted authenticated bundle CAS state: %d %s", rrEdLoginFin.Code, rrEdLoginFin.Body.String())
	}
}

func TestV16PasskeyLegacyCredentialIDEncodingCompatibility(t *testing.T) {
	_, h, st, adminID, adminTok, _, _, adminPrivateKey, _, _ := setupV16APIServer(t)
	originHdr := map[string]string{"Origin": "https://hc.nexxrt.com"}

	// The old handler accepted RawURLEncoding strings with non-zero unused trailing bits.
	// "AB" and canonical "AA" both decode to the same one-byte credential ID.
	legacyRawID, err := base64.RawURLEncoding.DecodeString("AB")
	if err != nil || !bytes.Equal(legacyRawID, []byte{0}) {
		t.Fatalf("test legacy credential ID is not a valid old-server encoding: %x err=%v", legacyRawID, err)
	}
	legacyKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	legacySPKI, err := x509.MarshalPKIXPublicKey(&legacyKey.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateWebAuthnCredential(store.WebAuthnCredential{
		CredID: "AB", UserID: adminID, Name: "Legacy non-canonical ID", PubKeySPKI: legacySPKI,
		Alg: -7, SignCount: 0, CreatedAt: time.Now().Unix(),
	}); err != nil {
		t.Fatal(err)
	}

	loginBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/begin", "", map[string]any{"username": "alice"}, originHdr)
	var loginOptions struct {
		Challenge        string `json:"challenge"`
		AllowCredentials []struct {
			ID string `json:"id"`
		} `json:"allowCredentials"`
	}
	if loginBegin.Code != http.StatusOK || json.Unmarshal(loginBegin.Body.Bytes(), &loginOptions) != nil || len(loginOptions.AllowCredentials) != 1 || loginOptions.AllowCredentials[0].ID != "AB" {
		t.Fatalf("legacy passkey was not exposed in login options: %d %s", loginBegin.Code, loginBegin.Body.String())
	}
	clientData, _ := json.Marshal(map[string]any{
		"type": "webauthn.get", "challenge": loginOptions.Challenge, "origin": "https://hc.nexxrt.com",
	})
	rpHash := sha256.Sum256([]byte("hc.nexxrt.com"))
	authData := make([]byte, 37)
	copy(authData[:32], rpHash[:])
	authData[32] = 0x05 // UP | UV
	binary.BigEndian.PutUint32(authData[33:37], 1)
	clientDataHash := sha256.Sum256(clientData)
	signedData := append(append([]byte{}, authData...), clientDataHash[:]...)
	digest := sha256.Sum256(signedData)
	signature, err := ecdsa.SignASN1(rand.Reader, legacyKey, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	loginFinish := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/login/finish", "", map[string]any{
		"challenge": loginOptions.Challenge,
		// The browser returns the canonical base64url form even though the DB row is legacy.
		"cred_id":            "AA",
		"authenticator_data": base64.RawURLEncoding.EncodeToString(authData),
		"client_data_json":   base64.RawURLEncoding.EncodeToString(clientData),
		"signature":          base64.RawURLEncoding.EncodeToString(signature),
		"device_id":          "legacy-passkey-device", "device_name": "Legacy Passkey",
	}, originHdr)
	if loginFinish.Code != http.StatusOK {
		t.Fatalf("canonical browser ID did not resolve the legacy stored credential: %d %s", loginFinish.Code, loginFinish.Body.String())
	}
	stored, err := st.GetWebAuthnCredentialByID("AB")
	if err != nil || stored.SignCount != 1 {
		t.Fatalf("legacy credential sign counter was not updated: %+v err=%v", stored, err)
	}

	// Registration must also reject a canonical alias of an existing legacy ID.
	registerBegin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	var registerOptions struct {
		Challenge string `json:"challenge"`
	}
	if registerBegin.Code != http.StatusOK || json.Unmarshal(registerBegin.Body.Bytes(), &registerOptions) != nil {
		t.Fatalf("legacy duplicate registration begin failed: %d %s", registerBegin.Code, registerBegin.Body.String())
	}
	newKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	newClientData, _ := json.Marshal(map[string]any{
		"type": "webauthn.create", "challenge": registerOptions.Challenge, "origin": "https://hc.nexxrt.com",
	})
	newAuthData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", []byte{0}, v16ES256COSEKey(t, &newKey.PublicKey), 0)
	newAttestation := buildV16WebAuthnAttestationObject(t, newAuthData)
	duplicateFinish := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":      registerOptions.Challenge,
		"auth_signature": signV16PasskeyRegistrationProof(adminPrivateKey, adminID, "dev-alice", registerOptions.Challenge, []byte{0}, newClientData, newAttestation),
		"cred_id":        "AA", "client_data_json": base64.RawURLEncoding.EncodeToString(newClientData),
		"attestation_object": base64.RawURLEncoding.EncodeToString(newAttestation),
	}, originHdr)
	if duplicateFinish.Code != http.StatusConflict {
		t.Fatalf("canonical alias of an existing legacy credential must be rejected: %d %s", duplicateFinish.Code, duplicateFinish.Body.String())
	}
	credentials, err := st.ListWebAuthnCredentials(adminID)
	if err != nil || len(credentials) != 1 {
		t.Fatalf("duplicate legacy credential was persisted: count=%d err=%v", len(credentials), err)
	}

	// Padded standard base64 is another encoding accepted by the old API; ambiguous rows fail closed.
	if found, err := findWebAuthnCredentialByRawID([]store.WebAuthnCredential{{CredID: "AA=="}}, []byte{0}); err != nil || found.CredID != "AA==" {
		t.Fatalf("padded legacy standard-base64 credential was not normalized: %+v err=%v", found, err)
	}
	if _, err := findWebAuthnCredentialByRawID([]store.WebAuthnCredential{{CredID: "AA"}, {CredID: "AB"}}, []byte{0}); err == nil {
		t.Fatal("ambiguous legacy credential-ID aliases must fail closed")
	}
}

func TestV16SecurityControlsPQCValidationCSPAndConcurrency(t *testing.T) {
	_, h, st, adminID, adminTok, _, memberTok, adminPrivateKey, adminIdentityPublicKey, _ := setupV16APIServer(t)

	// 1. Non-admin gets 403 on audit-logs and Prometheus metrics.
	if rr := doJSONReq(h, http.MethodGet, "/api/admin/audit-logs", memberTok, nil, nil); rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on audit-logs for member, got %d", rr.Code)
	}
	if rr := doJSONReq(h, http.MethodGet, "/api/admin/metrics/prometheus", memberTok, nil, nil); rr.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on prometheus for member, got %d", rr.Code)
	}
	rrProm := doJSONReq(h, http.MethodGet, "/api/admin/metrics/prometheus", adminTok, nil, nil)
	if rrProm.Code != http.StatusOK || !strings.Contains(rrProm.Body.String(), "hypercord_messages_stored") || !strings.Contains(rrProm.Body.String(), "hypercord_ssh_failed_total") {
		t.Fatalf("unexpected prometheus output: %d %s", rrProm.Code, rrProm.Body.String())
	}

	// 2. PQC ML-KEM-1024 structural pubkey check (reject 1568 bytes of 0xFF, accept real key).
	rrBadPQC := doJSONReq(h, http.MethodPut, "/api/users/me/pqc-key", adminTok, map[string]any{
		"pqc_kem_pubkey": base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{0xff}, 1568)),
	}, nil)
	if rrBadPQC.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for malformed 0xFF ML-KEM pubkey, got %d", rrBadPQC.Code)
	}
	_, validMLKEM, err := e2ee.GenerateMLKEM1024KeyPair()
	if err != nil {
		t.Fatal(err)
	}
	bundleGeneration, err := st.GetBundleRevisionGeneration()
	if err != nil {
		t.Fatal(err)
	}
	pqcRecordMessage, err := e2ee.AccountKeyRecordMessage(adminID, 2, adminIdentityPublicKey, validMLKEM)
	if err != nil {
		t.Fatal(err)
	}
	rrGoodPQC := doJSONReq(h, http.MethodPut, "/api/users/me/pqc-key", adminTok, map[string]any{
		"pqc_kem_pubkey": base64.RawURLEncoding.EncodeToString(validMLKEM),
		"enc_key_bundle": `{"n":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","c":"AAAAAAAAAAAAAAAAAAAAAA"}`,
		"bundle_version": 2, "expected_bundle_revision": 1, "expected_bundle_revision_generation": bundleGeneration, "key_generation": 2,
		"key_record_signature": base64.RawURLEncoding.EncodeToString(ed25519.Sign(adminPrivateKey, pqcRecordMessage)),
	}, nil)
	if rrGoodPQC.Code != http.StatusOK {
		t.Fatalf("expected 200 for valid ML-KEM pubkey, got %d %s", rrGoodPQC.Code, rrGoodPQC.Body.String())
	}

	// 3. CSP headers on SPA routes allow Cloudflare Turnstile & YouTube & HTTPS media while denying framing/objects; absent on /api/.
	rrHome := httptest.NewRecorder()
	h.ServeHTTP(rrHome, httptest.NewRequest(http.MethodGet, "/captcha", nil))
	csp := rrHome.Header().Get("Content-Security-Policy")
	for _, must := range []string{"https://challenges.cloudflare.com", "https://www.youtube-nocookie.com", "object-src 'none'", "frame-ancestors 'none'"} {
		if !strings.Contains(csp, must) {
			t.Fatalf("CSP missing %q: %s", must, csp)
		}
	}
	if strings.Contains(csp, "http:") {
		t.Fatalf("CSP must not allow plaintext http: in connect-src: %s", csp)
	}
	if apiCSP := rrProm.Header().Get("Content-Security-Policy"); apiCSP != "" {
		t.Fatalf("unexpected CSP header on /api/ route: %s", apiCSP)
	}

	// 4. Concurrent /healthz calls must be race-free (serverVersion sync.Once).
	var wg sync.WaitGroup
	for i := 0; i < 24; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rr := httptest.NewRecorder()
			h.ServeHTTP(rr, httptest.NewRequest(http.MethodGet, "/healthz", nil))
			if rr.Code != http.StatusOK || !strings.Contains(rr.Body.String(), `"version":"1.6.0"`) {
				t.Errorf("unexpected /healthz: %d %s", rr.Code, rr.Body.String())
			}
		}()
	}
	wg.Wait()

	// 5. Recovery codes rejected for unverified TOTP user.
	unverID := "u-unver"
	_ = st.CreateUserByAdmin(10, store.User{
		UserID: unverID, Username: "carol", DisplayName: "Carol", Role: "member",
		KdfSalt: "0123456789abcdef0123456789abcdef", AuthPubkey: make([]byte, 32), IdentityPubkey: make([]byte, 32),
		EncKeyBundle: "{}", BundleVersion: 2, CreatedAt: time.Now().Unix(), TotpVerified: false, TotpSecret: "JBSWY3DPEHPK3PXP",
	}, store.Device{DeviceID: "dev-carol", UserID: unverID, DeviceName: "Web", CreatedAt: 1, LastSeenAt: 1}, nil)
	carolTok, carolHash, _ := auth.NewToken()
	_ = st.CreateSession(carolHash, unverID, "dev-carol", time.Now().Add(time.Hour).Unix())
	if rr := doJSONReq(h, http.MethodPost, "/api/users/me/totp/recovery-codes", carolTok, nil, nil); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 generating recovery codes before TOTP verified, got %d", rr.Code)
	}

	// 6. Audit logs pruning works cleanly.
	for i := 0; i < 5; i++ {
		_ = st.RecordAuditLog(store.AuditLogEntry{ActorUserID: adminID, ActorRole: "admin", Action: "test.prune", Outcome: "ok"})
	}
	if err := st.PruneAuditLogs(0, 3); err != nil {
		t.Fatalf("PruneAuditLogs: %v", err)
	}
	entries, err := st.ListAuditLogs(100)
	if err != nil || len(entries) > 3 {
		t.Fatalf("expected <= 3 audit logs after prune, got %d err=%v", len(entries), err)
	}
}

func TestV16KanbanV2AttachmentsPollVotesAndPushInstallationIsolation(t *testing.T) {
	_, h, st, adminID, adminTok, memberID, memberTok, _, _, _ := setupV16APIServer(t)

	// 1. Kanban v2: invalid attachment blob_id rejected (400), valid E2EE attachment round-trips cleanly.
	rrBadAtt := doJSONReq(h, http.MethodPost, "/api/kanban", adminTok, map[string]any{
		"title": "Bad Att",
		"attachments": []map[string]any{
			{"blob_id": "not-a-uuid", "file_name": "a.txt", "file_size": 10},
		},
	}, nil)
	if rrBadAtt.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for non-UUID blob_id, got %d", rrBadAtt.Code)
	}

	blobID := uuid.NewString()
	due := time.Now().Add(24 * time.Hour).Unix()
	rrCreate := doJSONReq(h, http.MethodPost, "/api/kanban", adminTok, map[string]any{
		"title":     "Kanban V2 Full",
		"due_at":    due,
		"tags":      []string{"backend", "backend", "pqc"},
		"checklist": []map[string]any{{"text": "Write tests", "done": false}, {"text": "   ", "done": true}},
		"attachments": []map[string]any{
			{
				"blob_id":                 blobID,
				"file_name":               "spec.pdf",
				"file_size":               4096,
				"sealed_file_key":         "sealed-v2-key-cipher",
				"key_epoch":               2,
				"file_id":                 "f-1",
				"file_chunk_size":         262144,
				"file_chunk_count":        1,
				"file_encryption_version": 2,
			},
		},
	}, nil)
	if rrCreate.Code != http.StatusCreated {
		t.Fatalf("kanban create failed: %d %s", rrCreate.Code, rrCreate.Body.String())
	}
	var created struct {
		TaskID      string                      `json:"task_id"`
		DueAt       *int64                      `json:"due_at"`
		Tags        []string                    `json:"tags"`
		Checklist   []store.KanbanChecklistItem `json:"checklist"`
		Attachments []store.KanbanAttachmentRef `json:"attachments"`
	}
	_ = json.Unmarshal(rrCreate.Body.Bytes(), &created)
	if len(created.Tags) != 2 || len(created.Checklist) != 1 || len(created.Attachments) != 1 || created.Attachments[0].FileName != "spec.pdf" || created.Attachments[0].SealedFileKey != "sealed-v2-key-cipher" {
		t.Fatalf("unexpected enriched task: %+v", created)
	}

	// PATCH rejects invalid column_id and priority (400) instead of silently coercing!
	if rr := doJSONReq(h, http.MethodPatch, "/api/kanban/"+created.TaskID, adminTok, map[string]any{"column_id": "bogus"}, nil); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid column_id, got %d", rr.Code)
	}
	if rr := doJSONReq(h, http.MethodPatch, "/api/kanban/"+created.TaskID, adminTok, map[string]any{"priority": "extreme"}, nil); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid priority, got %d", rr.Code)
	}
	// Clear due_at via clear_due_at=true.
	rrPatch := doJSONReq(h, http.MethodPatch, "/api/kanban/"+created.TaskID, adminTok, map[string]any{"clear_due_at": true}, nil)
	if rrPatch.Code != http.StatusOK || strings.Contains(rrPatch.Body.String(), `"due_at":`) {
		t.Fatalf("expected due_at cleared, got %d %s", rrPatch.Code, rrPatch.Body.String())
	}

	// 2. Poll votes: private channel oracle masked as 404, deleted message rejected as 404.
	if err := st.CreateChannel(store.Channel{
		ChannelID: "priv-poll", Name: "Secret Poll", CreatedBy: adminID, CreatedAt: time.Now().Unix(),
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateChannel("priv-poll", "Secret Poll", []string{adminID}); err != nil {
		t.Fatal(err)
	}
	privMsgID := uuid.NewString()
	_, _, _ = st.InsertMessageForUser(store.Message{
		MessageID: privMsgID, ChannelID: "priv-poll", SenderUserID: adminID, SenderDeviceID: "dev-alice",
		KeyEpoch: 1, Ciphertext: "ct", Nonce: "n", CreatedAt: time.Now().Unix(),
	}, "admin")
	// Bob (not in priv-poll) gets 404 (not 403!) on both GET and POST poll-votes.
	if rr := doJSONReq(h, http.MethodGet, "/api/messages/"+privMsgID+"/poll-votes", memberTok, nil, nil); rr.Code != http.StatusNotFound {
		t.Fatalf("expected 404 masking private channel on GET poll-votes, got %d", rr.Code)
	}
	if rr := doJSONReq(h, http.MethodPost, "/api/messages/"+privMsgID+"/poll-votes", memberTok, map[string]any{"option_idx": 0}, nil); rr.Code != http.StatusNotFound {
		t.Fatalf("expected 404 masking private channel on POST poll-votes, got %d", rr.Code)
	}
	// Admin votes, then soft-deletes message -> further votes return 404!
	if rr := doJSONReq(h, http.MethodPost, "/api/messages/"+privMsgID+"/poll-votes", adminTok, map[string]any{"option_idx": 1, "multi": false}, nil); rr.Code != http.StatusOK {
		t.Fatalf("expected admin vote 200, got %d %s", rr.Code, rr.Body.String())
	}
	_ = st.DeleteMessageForUser(privMsgID, adminID, "admin")
	if rr := doJSONReq(h, http.MethodPost, "/api/messages/"+privMsgID+"/poll-votes", adminTok, map[string]any{"option_idx": 2}, nil); rr.Code != http.StatusNotFound {
		t.Fatalf("expected 404 voting on deleted message, got %d", rr.Code)
	}

	// 3. Push Installation ID: cross-user isolation + platform validation!
	if rr := doJSONReq(h, http.MethodPost, "/api/push/register", adminTok, map[string]any{
		"fcm_token": "tok-alice-1", "platform": "invalid-os", "installation_id": "inst-shared",
	}, nil); rr.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unsupported push platform, got %d", rr.Code)
	}
	if rr := doJSONReq(h, http.MethodPost, "/api/push/register", adminTok, map[string]any{
		"fcm_token": "tok-alice-1", "platform": "android", "installation_id": "inst-alice",
	}, nil); rr.Code != http.StatusOK {
		t.Fatalf("alice push register failed: %d", rr.Code)
	}
	// Bob maliciously registers with Alice's installation_id -> Alice's token MUST survive!
	if rr := doJSONReq(h, http.MethodPost, "/api/push/register", memberTok, map[string]any{
		"fcm_token": "tok-bob-evil", "platform": "android", "installation_id": "inst-alice",
	}, nil); rr.Code != http.StatusOK {
		t.Fatalf("bob push register failed: %d", rr.Code)
	}
	toks, err := st.ListPushTokens()
	if err != nil {
		t.Fatal(err)
	}
	foundAlice, foundBob := false, false
	for _, pt := range toks {
		if pt.UserID == adminID && pt.FCMToken == "tok-alice-1" {
			foundAlice = true
		}
		if pt.UserID == memberID && pt.FCMToken == "tok-bob-evil" {
			foundBob = true
		}
	}
	if !foundAlice || !foundBob {
		t.Fatalf("cross-user installation_id hijack! alice=%v bob=%v toks=%+v", foundAlice, foundBob, toks)
	}
}

func TestV16PasskeyRegistrationBeginRequiresProofCapableClient(t *testing.T) {
	_, h, _, _, adminTok, _, _, _, _, _ := setupV16APIServer(t)
	originHdr := map[string]string{"Origin": "https://hc.nexxrt.com"}

	// A cached client that does not understand the account-key proof protocol must be
	// rejected before it receives a challenge or calls navigator.credentials.create.
	legacyClient := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, nil, originHdr)
	if legacyClient.Code != http.StatusUpgradeRequired {
		t.Fatalf("legacy client without proof capability must receive 426 before registration: %d %s", legacyClient.Code, legacyClient.Body.String())
	}
	unsupportedVersion := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, map[string]any{"registration_proof_version": 1}, originHdr)
	if unsupportedVersion.Code != http.StatusUpgradeRequired {
		t.Fatalf("unsupported proof version must receive 426 before registration: %d %s", unsupportedVersion.Code, unsupportedVersion.Body.String())
	}

	currentClient := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	if currentClient.Code != http.StatusOK {
		t.Fatalf("proof-capable client registration begin failed: %d %s", currentClient.Code, currentClient.Body.String())
	}
	var response struct {
		RegistrationProofRequired bool `json:"registration_proof_required"`
	}
	if err := json.Unmarshal(currentClient.Body.Bytes(), &response); err != nil || !response.RegistrationProofRequired {
		t.Fatalf("proof-capable client must receive proof-required options: %+v err=%v", response, err)
	}
}

func TestV16PasswordLoginChallengeBudgetDoesNotConsumePasskeyRegistrationBudget(t *testing.T) {
	_, h, _, _, adminTok, _, _, _, _, _ := setupV16APIServer(t)
	originHdr := map[string]string{"Origin": "https://hc.nexxrt.com"}
	const loginPerIPLimit = 10
	for i := 0; i < loginPerIPLimit; i++ {
		response := doJSONReq(h, http.MethodPost, "/api/auth/challenge", "", map[string]any{
			"username": "alice", "device_id": "dev-alice",
		}, nil)
		if response.Code != http.StatusOK {
			t.Fatalf("password-login challenge %d unexpectedly failed: %d %s", i+1, response.Code, response.Body.String())
		}
	}
	registration := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	if registration.Code != http.StatusOK {
		t.Fatalf("password-login challenge traffic must not exhaust the independent passkey-registration budget: %d %s", registration.Code, registration.Body.String())
	}
}

func TestV16PasskeyRegistrationBudgetDoesNotConsumePasswordLoginChallengeBudget(t *testing.T) {
	_, h, _, _, adminTok, _, _, _, _, _ := setupV16APIServer(t)
	originHdr := map[string]string{"Origin": "https://hc.nexxrt.com"}
	const registrationPerIPLimit = 10
	for i := 0; i < registrationPerIPLimit; i++ {
		response := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
		if response.Code != http.StatusOK {
			t.Fatalf("passkey registration challenge %d unexpectedly failed: %d %s", i+1, response.Code, response.Body.String())
		}
	}
	blocked := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	if blocked.Code != http.StatusTooManyRequests {
		t.Fatalf("registration budget must reject request over per-IP limit: %d %s", blocked.Code, blocked.Body.String())
	}

	// Registration traffic must not consume AllowChallenge's independent login budget.
	loginChallenge := doJSONReq(h, http.MethodPost, "/api/auth/challenge", "", map[string]any{
		"username": "alice", "device_id": "dev-alice",
	}, nil)
	if loginChallenge.Code != http.StatusOK {
		t.Fatalf("successful passkey registrations must not exhaust the password-login challenge budget: %d %s", loginChallenge.Code, loginChallenge.Body.String())
	}
}

func TestV16PasskeyRegistrationChallengeIsBoundToExactSession(t *testing.T) {
	_, h, st, adminID, adminTok, _, _, adminPrivateKey, _, _ := setupV16APIServer(t)
	secondSessionToken, secondSessionHash, err := auth.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	if err := st.CreateSession(secondSessionHash, adminID, "dev-alice", time.Now().Add(time.Hour).Unix()); err != nil {
		t.Fatal(err)
	}
	originHdr := map[string]string{"Origin": "https://hc.nexxrt.com"}
	begin := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/begin", adminTok, v16PasskeyRegistrationBeginBody(), originHdr)
	var options struct {
		Challenge string `json:"challenge"`
	}
	if begin.Code != http.StatusOK || json.Unmarshal(begin.Body.Bytes(), &options) != nil {
		t.Fatalf("registration begin failed: %d %s", begin.Code, begin.Body.String())
	}

	credentialID := []byte("same-device-different-session")
	clientData, err := json.Marshal(map[string]string{
		"type": "webauthn.create", "challenge": options.Challenge, "origin": "https://hc.nexxrt.com",
	})
	if err != nil {
		t.Fatal(err)
	}
	credentialKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	authData := buildV16WebAuthnRegistrationData(t, "hc.nexxrt.com", credentialID, v16ES256COSEKey(t, &credentialKey.PublicKey), 0)
	attestation := buildV16WebAuthnAttestationObject(t, authData)
	proof := signV16PasskeyRegistrationProof(
		adminPrivateKey, adminID, "dev-alice", options.Challenge, credentialID, clientData, attestation,
	)
	finish := doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", secondSessionToken, map[string]any{
		"challenge":          options.Challenge,
		"auth_signature":     proof,
		"cred_id":            base64.RawURLEncoding.EncodeToString(credentialID),
		"client_data_json":   base64.RawURLEncoding.EncodeToString(clientData),
		"attestation_object": base64.RawURLEncoding.EncodeToString(attestation),
	}, originHdr)
	if finish.Code != http.StatusUnauthorized {
		t.Fatalf("a different session on the same account/device must not complete this registration challenge: %d %s", finish.Code, finish.Body.String())
	}
	if _, err := st.GetWebAuthnCredentialByID(base64.RawURLEncoding.EncodeToString(credentialID)); err == nil {
		t.Fatal("passkey was persisted from a different session than the one that began registration")
	}

	// A rejected cross-session attempt must not consume the legitimate session's challenge.
	finish = doJSONReq(h, http.MethodPost, "/api/auth/passkeys/register/finish", adminTok, map[string]any{
		"challenge":          options.Challenge,
		"auth_signature":     proof,
		"cred_id":            base64.RawURLEncoding.EncodeToString(credentialID),
		"client_data_json":   base64.RawURLEncoding.EncodeToString(clientData),
		"attestation_object": base64.RawURLEncoding.EncodeToString(attestation),
	}, originHdr)
	if finish.Code != http.StatusCreated {
		t.Fatalf("the originating session must still be able to complete its unconsumed challenge: %d %s", finish.Code, finish.Body.String())
	}
	if _, err := st.GetWebAuthnCredentialByID(base64.RawURLEncoding.EncodeToString(credentialID)); err != nil {
		t.Fatalf("the originating session could not persist its passkey: %v", err)
	}
}
