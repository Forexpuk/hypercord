package auth

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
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
	x := make([]byte, 32)
	y := make([]byte, 32)
	publicKey.X.FillBytes(x)
	publicKey.Y.FillBytes(y)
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
	if err := VerifyWebAuthnRegistrationAuthData(buildWebAuthnAuthData("hc.nexxrt.com", webAuthnFlagUserPresent|webAuthnFlagUserVerified, 0), "hc.nexxrt.com"); err == nil {
		t.Fatal("registration without AT must fail closed")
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

	// 4. Challenge purpose mismatch & pruning in pruneLocked.
	am := NewManager()
	ch, err := am.NewWebAuthnChallenge("u-1", "register", "https://hc.nexxrt.com", "hc.nexxrt.com")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := am.ConsumeWebAuthnChallenge(ch.Challenge, "login"); err == nil {
		t.Fatal("challenge purpose mismatch must fail")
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
