package auth

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"testing"

	"github.com/fxamacker/cbor/v2"
	"time"
)

func buildWebAuthnAuthData(rpID string, flags byte, signCount uint32) []byte {
	authData := make([]byte, 37)
	rpHash := sha256.Sum256([]byte(rpID))
	copy(authData[:32], rpHash[:])
	authData[32] = flags
	binary.BigEndian.PutUint32(authData[33:37], signCount)
	return authData
}

func buildWebAuthnRegistrationAuthData(rpID string, flags byte, signCount uint32, credentialID, coseKey []byte) []byte {
	if len(credentialID) > maxWebAuthnCredentialIDBytes {
		panic("test credential ID exceeds the WebAuthn limit")
	}
	authData := make([]byte, 55+len(credentialID)+len(coseKey))
	rpHash := sha256.Sum256([]byte(rpID))
	copy(authData[:32], rpHash[:])
	authData[32] = flags | webAuthnFlagAttestedCredentialData
	binary.BigEndian.PutUint32(authData[33:37], signCount)
	binary.BigEndian.PutUint16(authData[53:55], uint16(len(credentialID)))
	copy(authData[55:55+len(credentialID)], credentialID)
	copy(authData[55+len(credentialID):], coseKey)
	return authData
}

func mustMarshalSPKI(t *testing.T, publicKey any) []byte {
	t.Helper()
	encoded, err := x509.MarshalPKIXPublicKey(publicKey)
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func buildWebAuthnEd25519COSEKey(t *testing.T, publicKey ed25519.PublicKey) []byte {
	t.Helper()
	encoded, err := cbor.Marshal(map[int64]any{
		1: int64(1), 3: int64(-8), -1: int64(6), -2: []byte(publicKey),
	})
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func buildWebAuthnES256COSEKey(t *testing.T, publicKey *ecdsa.PublicKey) []byte {
	t.Helper()
	point, err := publicKey.Bytes()
	if err != nil || len(point) != 65 || point[0] != 0x04 {
		t.Fatalf("encode ES256 public key: %v", err)
	}
	x := point[1:33]
	y := point[33:65]
	encoded, err := cbor.Marshal(map[int64]any{
		1: int64(2), 3: int64(-7), -1: int64(1), -2: x, -3: y,
	})
	if err != nil {
		t.Fatal(err)
	}
	return encoded
}

func TestWebAuthnComprehensiveSecurityGuards(t *testing.T) {
	// 1. Ed25519 (COSE alg -8) raw & SPKI verification.
	edPub, edPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	edSPKI, err := x509.MarshalPKIXPublicKey(edPub)
	if err != nil {
		t.Fatal(err)
	}
	if err := ValidateWebAuthnPublicKey(edPub, -8); err != nil {
		t.Fatalf("raw Ed25519 pubkey should validate: %v", err)
	}
	if err := ValidateWebAuthnPublicKey(edSPKI, -8); err != nil {
		t.Fatalf("SPKI Ed25519 pubkey should validate: %v", err)
	}
	if err := ValidateWebAuthnPublicKey([]byte("not-a-key"), -7); err == nil {
		t.Fatal("malformed P-256 key must be rejected")
	}
	if err := ValidateWebAuthnPublicKey(edSPKI, -999); err == nil {
		t.Fatal("unsupported algorithm must be rejected")
	}

	// Uncompressed SEC1 P-256 point (65B: 0x04 || X || Y) support.
	ecPriv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sec1 := make([]byte, 65)
	sec1[0] = 0x04
	ecPriv.PublicKey.X.FillBytes(sec1[1:33])
	ecPriv.PublicKey.Y.FillBytes(sec1[33:65])
	if err := ValidateWebAuthnPublicKey(sec1, -7); err != nil {
		t.Fatalf("SEC1 uncompressed P-256 key should validate: %v", err)
	}

	// 2. ClientDataJSON guards: crossOrigin=true, http://evil.com vs http://localhost, wrong type/challenge.
	cdCross, _ := json.Marshal(map[string]any{
		"type":        "webauthn.get",
		"challenge":   "chal-1",
		"origin":      "https://hc.nexxrt.com",
		"crossOrigin": true,
	})
	if err := VerifyWebAuthnClientData(cdCross, "webauthn.get", "chal-1", "https://hc.nexxrt.com"); err == nil {
		t.Fatal("crossOrigin=true must be rejected")
	}
	cdHttpEvil, _ := json.Marshal(map[string]any{
		"type":      "webauthn.get",
		"challenge": "chal-1",
		"origin":    "http://evil.example",
	})
	if err := VerifyWebAuthnClientData(cdHttpEvil, "webauthn.get", "chal-1", "http://evil.example"); err == nil {
		t.Fatal("non-localhost http origin must be rejected")
	}
	cdLocal, _ := json.Marshal(map[string]any{
		"type":      "webauthn.get",
		"challenge": "chal-1",
		"origin":    "http://localhost:8080",
	})
	if err := VerifyWebAuthnClientData(cdLocal, "webauthn.get", "chal-1", "http://localhost:8080"); err != nil {
		t.Fatalf("http://localhost origin should be allowed: %v", err)
	}

	// 3. Ed25519 assertion verification + UV flag enforcement + signCount==0 rollback guard!
	clientData, _ := json.Marshal(map[string]any{
		"type":      "webauthn.get",
		"challenge": "chal-ed",
		"origin":    "https://hc.nexxrt.com",
	})
	cHash := sha256.Sum256(clientData)

	signEd := func(ad []byte) []byte {
		msg := append(append([]byte{}, ad...), cHash[:]...)
		return ed25519.Sign(edPriv, msg)
	}

	// Valid UV+UP assertion with signCount=0 when prev=0 (software authenticator without counter).
	ad0 := buildWebAuthnAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified, 0)
	if sc, err := VerifyWebAuthnAssertion(edSPKI, -8, ad0, clientData, signEd(ad0), "hc.nexxrt.com", 0); err != nil || sc != 0 {
		t.Fatalf("expected valid Ed25519 signCount=0/prev=0 assertion, got sc=%d err=%v", sc, err)
	}

	// CRITICAL REGRESSION: signCount=0 against prevSignCount=5 MUST FAIL (W3C WebAuthn §7.2 step 21)!
	if _, err := VerifyWebAuthnAssertion(edSPKI, -8, ad0, clientData, signEd(ad0), "hc.nexxrt.com", 5); err == nil {
		t.Fatal("signCount=0 rollback against prevSignCount=5 MUST fail closed")
	}

	// CRITICAL REGRESSION: UV=0 (only UP set) MUST FAIL for passwordless passkey login!
	adNoUV := buildWebAuthnAuthData("hc.nexxrt.com", webAuthnFlagUserPresent, 6)
	if _, err := VerifyWebAuthnAssertion(edSPKI, -8, adNoUV, clientData, signEd(adNoUV), "hc.nexxrt.com", 5); err == nil {
		t.Fatal("assertion without User Verified (UV) flag MUST fail closed")
	}

	// UP=0 MUST FAIL.
	adNoUP := buildWebAuthnAuthData("hc.nexxrt.com", webAuthnFlagUserVerified, 6)
	if _, err := VerifyWebAuthnAssertion(edSPKI, -8, adNoUP, clientData, signEd(adNoUP), "hc.nexxrt.com", 5); err == nil {
		t.Fatal("assertion without User Present (UP) flag MUST fail closed")
	}

	// AT is registration-only and must never be accepted in an authentication assertion.
	adWithAT := buildWebAuthnAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified|webAuthnFlagAttestedCredentialData, 6)
	if _, err := VerifyWebAuthnAssertion(edSPKI, -8, adWithAT, clientData, signEd(adWithAT), "hc.nexxrt.com", 5); err == nil {
		t.Fatal("assertion with AT flag set MUST fail closed")
	}

	assertionExtension, err := cbor.Marshal(map[string]any{"credProps": map[string]any{"rk": true}})
	if err != nil {
		t.Fatal(err)
	}
	adWithExtension := append(buildWebAuthnAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified|webAuthnFlagExtensions, 6), assertionExtension...)
	if _, err := VerifyWebAuthnAssertion(edSPKI, -8, adWithExtension, clientData, signEd(adWithExtension), "hc.nexxrt.com", 5); err != nil {
		t.Fatalf("valid assertion extension data rejected: %v", err)
	}
	adMissingExtension := buildWebAuthnAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified|webAuthnFlagExtensions, 6)
	if _, err := VerifyWebAuthnAssertion(edSPKI, -8, adMissingExtension, clientData, signEd(adMissingExtension), "hc.nexxrt.com", 5); err == nil {
		t.Fatal("assertion with ED flag but no extension map MUST fail closed")
	}
	adUnexpectedTrailing := append(buildWebAuthnAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified, 6), 0x00)
	if _, err := VerifyWebAuthnAssertion(edSPKI, -8, adUnexpectedTrailing, clientData, signEd(adUnexpectedTrailing), "hc.nexxrt.com", 5); err == nil {
		t.Fatal("assertion with unflagged trailing data MUST fail closed")
	}

	// Registration requires UP+UV+AT and binds the credential ID and COSE key to the SPKI key.
	edCredentialID := []byte("credential-ed25519")
	edRegistrationData := buildWebAuthnRegistrationAuthData(
		"hc.nexxrt.com",
		webAuthnFlagUserPresent|webAuthnFlagUserVerified,
		7,
		edCredentialID,
		buildWebAuthnEd25519COSEKey(t, edPub),
	)
	if err := VerifyWebAuthnRegistrationAuthData(edRegistrationData, "hc.nexxrt.com"); err != nil {
		t.Fatalf("valid registration authData rejected: %v", err)
	}
	if err := VerifyWebAuthnRegistrationAuthData(edRegistrationData, "other.example"); err == nil {
		t.Fatal("registration authData rpIdHash mismatch must fail")
	}
	if count, err := VerifyWebAuthnRegistrationCredential(edRegistrationData, "hc.nexxrt.com", edCredentialID, edSPKI, -8); err != nil || count != 7 {
		t.Fatalf("valid Ed25519 registration failed or lost initial signCount: count=%d err=%v", count, err)
	}
	if _, err := VerifyWebAuthnRegistrationCredential(edRegistrationData, "hc.nexxrt.com", []byte("different-credential"), edSPKI, -8); err == nil {
		t.Fatal("credential ID not matching attested credential data must fail")
	}
	otherEdPub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	otherEdSPKI, err := x509.MarshalPKIXPublicKey(otherEdPub)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := VerifyWebAuthnRegistrationCredential(edRegistrationData, "hc.nexxrt.com", edCredentialID, otherEdSPKI, -8); err == nil {
		t.Fatal("SPKI key not matching the authenticator COSE key must fail")
	}
	if err := VerifyWebAuthnRegistrationAuthData(buildWebAuthnRegistrationAuthData("hc.nexxrt.com", webAuthnFlagUserPresent, 0, edCredentialID, buildWebAuthnEd25519COSEKey(t, edPub)), "hc.nexxrt.com"); err == nil {
		t.Fatal("registration without UV must fail closed")
	}
	registrationWithoutAT := append([]byte(nil), edRegistrationData...)
	registrationWithoutAT[32] &^= webAuthnFlagAttestedCredentialData
	if err := VerifyWebAuthnRegistrationAuthData(registrationWithoutAT, "hc.nexxrt.com"); err == nil {
		t.Fatal("full-size registration data without AT must fail closed")
	}
	if err := VerifyWebAuthnRegistrationAuthData(edRegistrationData, "hc.nexxrt.com"); err != nil {
		t.Fatalf("full-size registration data with AT must pass: %v", err)
	}
	if _, err := VerifyWebAuthnRegistrationCredential(buildWebAuthnRegistrationAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified, 0, edCredentialID, []byte{0xff}), "hc.nexxrt.com", edCredentialID, edSPKI, -8); err == nil {
		t.Fatal("malformed COSE key must fail closed")
	}
	extensionData, err := cbor.Marshal(map[string]any{"credProps": map[string]any{"rk": true}})
	if err != nil {
		t.Fatal(err)
	}
	registrationWithExtension := append(buildWebAuthnRegistrationAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified|webAuthnFlagExtensions, 2, edCredentialID, buildWebAuthnEd25519COSEKey(t, edPub)), extensionData...)
	if _, _, count, err := ParseWebAuthnRegistrationCredential(registrationWithExtension, "hc.nexxrt.com", edCredentialID); err != nil || count != 2 {
		t.Fatalf("valid registration extension data rejected: count=%d err=%v", count, err)
	}
	registrationMissingExtension := buildWebAuthnRegistrationAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified|webAuthnFlagExtensions, 2, edCredentialID, buildWebAuthnEd25519COSEKey(t, edPub))
	if _, _, _, err := ParseWebAuthnRegistrationCredential(registrationMissingExtension, "hc.nexxrt.com", edCredentialID); err == nil {
		t.Fatal("registration with ED flag but no extension map must fail")
	}
	if err := verifyWebAuthnAuthenticatorFlags(webAuthnFlagUserPresent | webAuthnFlagUserVerified | webAuthnFlagReserved1); err == nil {
		t.Fatal("reserved authenticator flags must fail closed")
	}
	if err := verifyWebAuthnAuthenticatorFlags(webAuthnFlagUserPresent | webAuthnFlagUserVerified | webAuthnFlagBackupState); err == nil {
		t.Fatal("backup state without backup eligibility must fail closed")
	}

	// The standard none-attestation object is parsed server-side; malformed or non-none
	// attestation statements are rejected rather than trusting client-supplied SPKI fields.
	validAttestation, err := cbor.Marshal(map[string]any{
		"fmt": "none", "attStmt": map[string]any{}, "authData": edRegistrationData,
	})
	if err != nil {
		t.Fatal(err)
	}
	parsedAuthData, err := ParseWebAuthnAttestationObject(validAttestation)
	if err != nil || !bytes.Equal(parsedAuthData, edRegistrationData) {
		t.Fatalf("valid none attestation object failed: err=%v", err)
	}
	packedAttestation, _ := cbor.Marshal(map[string]any{
		"fmt": "packed", "attStmt": map[string]any{}, "authData": edRegistrationData,
	})
	if _, err := ParseWebAuthnAttestationObject(packedAttestation); err == nil {
		t.Fatal("unexpected packed attestation format must fail closed")
	}
	nonEmptyAttestation, _ := cbor.Marshal(map[string]any{
		"fmt": "none", "attStmt": map[string]any{"unexpected": []byte{1}}, "authData": edRegistrationData,
	})
	if _, err := ParseWebAuthnAttestationObject(nonEmptyAttestation); err == nil {
		t.Fatal("none attestation with a non-empty statement must fail closed")
	}
	nullStatementAttestation, err := cbor.Marshal(map[string]any{
		"fmt": "none", "attStmt": nil, "authData": edRegistrationData,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseWebAuthnAttestationObject(nullStatementAttestation); err == nil {
		t.Fatal("none attestation with a null statement must fail closed")
	}
	undefinedStatementAttestation, err := cbor.Marshal(map[string]any{
		"fmt": "none", "attStmt": cbor.SimpleValue(23), "authData": edRegistrationData,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ParseWebAuthnAttestationObject(undefinedStatementAttestation); err == nil {
		t.Fatal("none attestation with an undefined statement must fail closed")
	}

	// Packed self-attestation is accepted only when its signature verifies with the
	// credential key embedded in authenticatorData. Device certificate chains are not trusted.
	packedClientData := []byte(`{"type":"webauthn.create","challenge":"packed-self-test","origin":"https://hc.nexxrt.com"}`)
	packedClientHash := sha256.Sum256(packedClientData)
	packedSignedData := append(append([]byte{}, edRegistrationData...), packedClientHash[:]...)
	packedEdSignature := ed25519.Sign(edPriv, packedSignedData)
	packedEdObject, err := cbor.Marshal(map[string]any{
		"fmt":      "packed",
		"attStmt":  map[string]any{"alg": int64(-8), "sig": packedEdSignature},
		"authData": edRegistrationData,
	})
	if err != nil {
		t.Fatal(err)
	}
	packedSPKI, packedAlg, packedCount, err := VerifyWebAuthnAttestationObject(packedEdObject, packedClientData, "hc.nexxrt.com", edCredentialID)
	if err != nil || packedAlg != -8 || packedCount != 7 || !bytes.Equal(packedSPKI, edSPKI) {
		t.Fatalf("valid packed Ed25519 self-attestation failed: alg=%d count=%d err=%v", packedAlg, packedCount, err)
	}
	badPackedEdSignature := append([]byte(nil), packedEdSignature...)
	badPackedEdSignature[0] ^= 0x80
	badPackedEdObject, _ := cbor.Marshal(map[string]any{
		"fmt": "packed", "attStmt": map[string]any{"alg": int64(-8), "sig": badPackedEdSignature}, "authData": edRegistrationData,
	})
	if _, _, _, err := VerifyWebAuthnAttestationObject(badPackedEdObject, packedClientData, "hc.nexxrt.com", edCredentialID); err == nil {
		t.Fatal("invalid packed self-attestation signature must fail closed")
	}
	wrongPackedAlgorithm, _ := cbor.Marshal(map[string]any{
		"fmt": "packed", "attStmt": map[string]any{"alg": int64(-7), "sig": packedEdSignature}, "authData": edRegistrationData,
	})
	if _, _, _, err := VerifyWebAuthnAttestationObject(wrongPackedAlgorithm, packedClientData, "hc.nexxrt.com", edCredentialID); err == nil {
		t.Fatal("packed self-attestation algorithm mismatch must fail closed")
	}
	if _, _, _, err := VerifyWebAuthnAttestationObject(packedEdObject, nil, "hc.nexxrt.com", edCredentialID); err == nil {
		t.Fatal("packed self-attestation without clientDataJSON must fail closed")
	}
	packedWithCertificate, _ := cbor.Marshal(map[string]any{
		"fmt":      "packed",
		"attStmt":  map[string]any{"alg": int64(-8), "sig": packedEdSignature, "x5c": []any{[]byte("untrusted-device-certificate")}},
		"authData": edRegistrationData,
	})
	if _, _, _, err := VerifyWebAuthnAttestationObject(packedWithCertificate, packedClientData, "hc.nexxrt.com", edCredentialID); err == nil {
		t.Fatal("packed attestation with an x5c device certificate chain must fail closed")
	}
	if _, _, _, err := VerifyWebAuthnAttestationObject(packedEdObject, packedClientData, "hc.nexxrt.com", []byte("wrong-credential")); err == nil {
		t.Fatal("packed attestation with a mismatched credential ID must fail closed")
	}
	if _, err := ParseWebAuthnAttestationObject(make([]byte, 16*1024+1)); err == nil {
		t.Fatal("oversized attestation object must fail closed")
	}

	// ES256 COSE key and SPKI must also match exactly.
	ecCredentialID := []byte("credential-es256")
	ecRegistrationData := buildWebAuthnRegistrationAuthData(
		"hc.nexxrt.com",
		webAuthnFlagUserPresent|webAuthnFlagUserVerified,
		3,
		ecCredentialID,
		buildWebAuthnES256COSEKey(t, &ecPriv.PublicKey),
	)
	if count, err := VerifyWebAuthnRegistrationCredential(ecRegistrationData, "hc.nexxrt.com", ecCredentialID, mustMarshalSPKI(t, &ecPriv.PublicKey), -7); err != nil || count != 3 {
		t.Fatalf("valid ES256 registration failed: count=%d err=%v", count, err)
	}
	ecPackedSignedData := append(append([]byte{}, ecRegistrationData...), packedClientHash[:]...)
	ecPackedDigest := sha256.Sum256(ecPackedSignedData)
	ecPackedSignature, err := ecdsa.SignASN1(rand.Reader, ecPriv, ecPackedDigest[:])
	if err != nil {
		t.Fatal(err)
	}
	ecPackedObject, err := cbor.Marshal(map[string]any{
		"fmt": "packed", "attStmt": map[string]any{"alg": int64(-7), "sig": ecPackedSignature}, "authData": ecRegistrationData,
	})
	if err != nil {
		t.Fatal(err)
	}
	ecPackedSPKI, ecPackedAlg, ecPackedCount, err := VerifyWebAuthnAttestationObject(ecPackedObject, packedClientData, "hc.nexxrt.com", ecCredentialID)
	if err != nil || ecPackedAlg != -7 || ecPackedCount != 3 || !bytes.Equal(ecPackedSPKI, mustMarshalSPKI(t, &ecPriv.PublicKey)) {
		t.Fatalf("valid packed ES256 self-attestation failed: alg=%d count=%d err=%v", ecPackedAlg, ecPackedCount, err)
	}

	// Account-key step-up is bound to the exact device and one-time WebAuthn challenge.
	stepUpManager := NewManager()
	stepUpChallenge, err := stepUpManager.NewWebAuthnRegistrationChallenge("u-step-up", "device-a", "session-hash-a", "https://hc.nexxrt.com", "hc.nexxrt.com")
	if err != nil || stepUpChallenge.DeviceID != "device-a" || stepUpChallenge.SessionHash != "session-hash-a" {
		t.Fatalf("registration challenge was not bound to its device and session: %+v err=%v", stepUpChallenge, err)
	}
	stepUpPub, stepUpPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	stepUpCredentialID := []byte("credential-id")
	stepUpClientData := []byte("client-data-json")
	stepUpRegistrationPayload := []byte("attestation-object")
	stepUpMessage := WebAuthnRegistrationProofMessage("u-step-up", "device-a", stepUpChallenge.Challenge, stepUpCredentialID, stepUpClientData, stepUpRegistrationPayload)
	stepUpCredentialHash := sha256.Sum256(stepUpCredentialID)
	stepUpClientHash := sha256.Sum256(stepUpClientData)
	stepUpPayloadHash := sha256.Sum256(stepUpRegistrationPayload)
	wantStepUpMessage := "hypercord:passkey-registration-step-up:v2\x00u-step-up\x00device-a\x00" + stepUpChallenge.Challenge + "\x00" +
		base64.RawURLEncoding.EncodeToString(stepUpCredentialHash[:]) + "\x00" +
		base64.RawURLEncoding.EncodeToString(stepUpClientHash[:]) + "\x00" +
		base64.RawURLEncoding.EncodeToString(stepUpPayloadHash[:])
	if string(stepUpMessage) != wantStepUpMessage {
		t.Fatalf("registration proof transcript mismatch: got %q want %q", stepUpMessage, wantStepUpMessage)
	}
	stepUpSignature := base64.RawURLEncoding.EncodeToString(ed25519.Sign(stepUpPriv, stepUpMessage))
	if !VerifyEd25519(stepUpPub, stepUpMessage, stepUpSignature) {
		t.Fatal("valid account authentication-key proof was rejected")
	}
	wrongDeviceMessage := WebAuthnRegistrationProofMessage("u-step-up", "device-b", stepUpChallenge.Challenge, stepUpCredentialID, stepUpClientData, stepUpRegistrationPayload)
	if VerifyEd25519(stepUpPub, wrongDeviceMessage, stepUpSignature) {
		t.Fatal("account authentication-key proof must be bound to the originating device")
	}
	wrongCredentialMessage := WebAuthnRegistrationProofMessage("u-step-up", "device-a", stepUpChallenge.Challenge, []byte("attacker-credential"), stepUpClientData, stepUpRegistrationPayload)
	if VerifyEd25519(stepUpPub, wrongCredentialMessage, stepUpSignature) {
		t.Fatal("account authentication-key proof must be bound to the exact credential ID")
	}
	wrongPayloadMessage := WebAuthnRegistrationProofMessage("u-step-up", "device-a", stepUpChallenge.Challenge, stepUpCredentialID, stepUpClientData, []byte("substituted-attestation"))
	if VerifyEd25519(stepUpPub, wrongPayloadMessage, stepUpSignature) {
		t.Fatal("account authentication-key proof must be bound to the exact registration payload")
	}
	if _, err := stepUpManager.ConsumeWebAuthnRegistrationChallenge(stepUpChallenge.Challenge, "u-step-up", "device-a", "session-hash-b"); err == nil {
		t.Fatal("registration challenge must reject a different authenticated session")
	}
	consumedStepUp, err := stepUpManager.ConsumeWebAuthnRegistrationChallenge(stepUpChallenge.Challenge, "u-step-up", "device-a", "session-hash-a")
	if err != nil || consumedStepUp.DeviceID != "device-a" || consumedStepUp.SessionHash != "session-hash-a" {
		t.Fatalf("step-up challenge could not be consumed with its device/session binding: %+v err=%v", consumedStepUp, err)
	}
	if _, err := stepUpManager.ConsumeWebAuthnRegistrationChallenge(stepUpChallenge.Challenge, "u-step-up", "device-a", "session-hash-a"); err == nil {
		t.Fatal("registration step-up challenge replay must fail")
	}

	// 4. Challenge purpose mismatch & pruning in pruneLocked.
	am := NewManager()
	ch, err := am.NewWebAuthnRegistrationChallenge("u-1", "device-a", "session-hash-a", "https://hc.nexxrt.com", "hc.nexxrt.com")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := am.NewWebAuthnChallenge("u-1", "register", "https://hc.nexxrt.com", "hc.nexxrt.com"); err == nil {
		t.Fatal("generic challenge constructor must not issue an unbound registration challenge")
	}
	if _, err := am.ConsumeWebAuthnChallenge(ch.Challenge, "login"); err == nil {
		t.Fatal("challenge purpose mismatch must fail")
	}
	if retained, err := am.ConsumeWebAuthnRegistrationChallenge(ch.Challenge, "u-1", "device-a", "session-hash-a"); err != nil || retained.Challenge != ch.Challenge {
		t.Fatalf("login endpoint attempt must not consume a pending registration challenge: %+v err=%v", retained, err)
	}

	ch2, _ := am.NewWebAuthnChallenge("u-1", "login", "https://hc.nexxrt.com", "hc.nexxrt.com")
	am.mu.Lock()
	expired := am.webAuthnChallenges[ch2.Challenge]
	expired.ExpiresAt = time.Now().Add(-time.Minute)
	am.webAuthnChallenges[ch2.Challenge] = expired
	am.pruneLocked(time.Now())
	_, stillPresent := am.webAuthnChallenges[ch2.Challenge]
	am.mu.Unlock()
	if stillPresent {
		t.Fatal("pruneLocked failed to evict expired WebAuthn challenges")
	}
}

// FuzzParseWebAuthnAttestationObject exercises the bounded CBOR parser with arbitrary input.
// Malformed or oversized objects must return an error rather than panic or allocate without bound.
func FuzzParseWebAuthnAttestationObject(f *testing.F) {
	edPub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		f.Fatal(err)
	}
	encodedCOSEKey, err := cbor.Marshal(map[int64]any{
		1: int64(1), 3: int64(-8), -1: int64(6), -2: []byte(edPub),
	})
	if err != nil {
		f.Fatal(err)
	}
	credentialID := []byte("fuzz-credential")
	validAuthData := buildWebAuthnRegistrationAuthData(
		"hc.nexxrt.com",
		webAuthnFlagUserPresent|webAuthnFlagUserVerified,
		1,
		credentialID,
		encodedCOSEKey,
	)
	validNone, err := cbor.Marshal(map[string]any{
		"fmt": "none", "attStmt": map[string]any{}, "authData": validAuthData,
	})
	if err != nil {
		f.Fatal(err)
	}
	clientData, err := json.Marshal(map[string]string{
		"type": "webauthn.create", "challenge": "fuzz", "origin": "https://hc.nexxrt.com",
	})
	if err != nil {
		f.Fatal(err)
	}
	if _, alg, signCount, err := VerifyWebAuthnAttestationObject(validNone, clientData, "hc.nexxrt.com", credentialID); err != nil || alg != -8 || signCount != 1 {
		f.Fatalf("positive fuzz seed must pass the complete attestation verifier: alg=%d signCount=%d err=%v", alg, signCount, err)
	}
	f.Add(validNone)
	f.Add([]byte{})
	f.Add([]byte{0xa3, 0x63, 'f', 'm', 't', 0x64, 'n', 'o', 'n', 'e'})
	f.Add(bytes.Repeat([]byte{0xff}, 16*1024+1))
	f.Fuzz(func(t *testing.T, data []byte) {
		if len(data) > 16*1024 {
			if _, _, _, err := VerifyWebAuthnAttestationObject(data, clientData, "hc.nexxrt.com", credentialID); err == nil {
				t.Fatal("attestation object larger than 16 KiB must be rejected")
			}
			return
		}
		_, _, _, _ = VerifyWebAuthnAttestationObject(data, clientData, "hc.nexxrt.com", credentialID)
	})
}
