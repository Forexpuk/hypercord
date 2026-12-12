package auth

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"math/big"
	"net/url"
	"strings"
	"time"

	"github.com/fxamacker/cbor/v2"
)

const (
	WebAuthnChallengeTTL                    = 2 * time.Minute
	maxOutstandingWebAuthnChal              = 1024
	webAuthnFlagUserPresent            byte = 0x01
	webAuthnFlagUserVerified           byte = 0x04
	webAuthnFlagBackupEligible         byte = 0x08
	webAuthnFlagBackupState            byte = 0x10
	webAuthnFlagAttestedCredentialData byte = 0x40
	webAuthnFlagExtensions             byte = 0x80
	webAuthnFlagReserved1              byte = 0x02
	webAuthnFlagReserved2              byte = 0x20
	maxWebAuthnCredentialIDBytes            = 1023
)

var webAuthnCOSEDecMode, webAuthnCOSEDecModeErr = (cbor.DecOptions{
	DupMapKey:        cbor.DupMapKeyEnforcedAPF,
	IndefLength:      cbor.IndefLengthForbidden,
	TagsMd:           cbor.TagsForbidden,
	MaxNestedLevels:  4,
	MaxArrayElements: 16,
	MaxMapPairs:      16,
}).DecMode()

// WebAuthnChallenge tracks an in-flight registration or authentication ceremony.
type WebAuthnChallenge struct {
	Challenge   string
	UserID      string
	DeviceID    string // Bound for registration step-up; empty for unauthenticated login ceremonies.
	SessionHash string // Bound to the exact authenticated session for registration ceremonies.
	Purpose     string // "register" or "login"
	Origin      string
	RPID        string
	ExpiresAt   time.Time
}

// WebAuthnRegistrationProofMessage binds passkey enrollment to the account's existing
// Ed25519 authentication key, the active device session, the single-use ceremony and the
// exact credential response. Hashing the binary inputs keeps the signed transcript compact
// while preventing a captured proof from being substituted onto another credential.
func WebAuthnRegistrationProofMessage(userID, deviceID, challenge string, credentialID, clientDataJSON, registrationPayload []byte) []byte {
	credentialHash := sha256.Sum256(credentialID)
	clientDataHash := sha256.Sum256(clientDataJSON)
	payloadHash := sha256.Sum256(registrationPayload)
	return []byte("hypercord:passkey-registration-step-up:v2\x00" + userID + "\x00" + deviceID + "\x00" + challenge + "\x00" +
		base64.RawURLEncoding.EncodeToString(credentialHash[:]) + "\x00" +
		base64.RawURLEncoding.EncodeToString(clientDataHash[:]) + "\x00" +
		base64.RawURLEncoding.EncodeToString(payloadHash[:]))
}

// NewWebAuthnChallenge issues a single-use random 32-byte base64url WebAuthn challenge.
func (m *Manager) NewWebAuthnChallenge(userID, purpose, origin, rpID string) (WebAuthnChallenge, error) {
	if purpose != "login" {
		return WebAuthnChallenge{}, errors.New("registration challenges must be bound to an authenticated device")
	}
	return m.newWebAuthnChallenge(userID, "", "", purpose, origin, rpID)
}

// NewWebAuthnRegistrationChallenge issues a registration challenge bound to the exact
// authenticated device and session. The client must additionally sign WebAuthnRegistrationProofMessage
// with the account authentication key before the credential can be stored.
func (m *Manager) NewWebAuthnRegistrationChallenge(userID, deviceID, sessionHash, origin, rpID string) (WebAuthnChallenge, error) {
	if strings.TrimSpace(userID) == "" || strings.TrimSpace(deviceID) == "" || strings.TrimSpace(sessionHash) == "" {
		return WebAuthnChallenge{}, errors.New("registration challenge requires user, device, and session")
	}
	return m.newWebAuthnChallenge(userID, deviceID, sessionHash, "register", origin, rpID)
}

func (m *Manager) newWebAuthnChallenge(userID, deviceID, sessionHash, purpose, origin, rpID string) (WebAuthnChallenge, error) {
	if strings.TrimSpace(userID) == "" || (purpose != "register" && purpose != "login") ||
		(purpose == "register" && (strings.TrimSpace(deviceID) == "" || strings.TrimSpace(sessionHash) == "")) ||
		(purpose == "login" && (deviceID != "" || sessionHash != "")) {
		return WebAuthnChallenge{}, errors.New("invalid WebAuthn challenge context")
	}
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return WebAuthnChallenge{}, err
	}
	ch := WebAuthnChallenge{
		Challenge:   base64.RawURLEncoding.EncodeToString(b),
		UserID:      userID,
		DeviceID:    deviceID,
		SessionHash: sessionHash,
		Purpose:     purpose,
		Origin:      strings.TrimRight(strings.TrimSpace(origin), "/"),
		RPID:        strings.ToLower(strings.TrimSpace(rpID)),
		ExpiresAt:   time.Now().Add(WebAuthnChallengeTTL),
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now()
	if m.webAuthnChallenges == nil {
		m.webAuthnChallenges = make(map[string]WebAuthnChallenge)
	}
	for k, v := range m.webAuthnChallenges {
		if !v.ExpiresAt.After(now) {
			delete(m.webAuthnChallenges, k)
		}
	}
	if len(m.webAuthnChallenges) >= maxOutstandingWebAuthnChal {
		return WebAuthnChallenge{}, ErrChallengeCapacity
	}
	m.webAuthnChallenges[ch.Challenge] = ch
	return ch, nil
}

// ConsumeWebAuthnRegistrationChallenge atomically validates and consumes a registration
// challenge only for the exact account, device, and authenticated session that created it.
// A mismatched session cannot burn another session's pending ceremony.
func (m *Manager) ConsumeWebAuthnRegistrationChallenge(challenge, userID, deviceID, sessionHash string) (WebAuthnChallenge, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.webAuthnChallenges == nil {
		return WebAuthnChallenge{}, errors.New("unknown webauthn challenge")
	}
	ch, ok := m.webAuthnChallenges[challenge]
	if !ok {
		return WebAuthnChallenge{}, errors.New("unknown webauthn challenge")
	}
	if !ch.ExpiresAt.After(time.Now()) {
		delete(m.webAuthnChallenges, challenge)
		return WebAuthnChallenge{}, errors.New("webauthn challenge expired")
	}
	if ch.Purpose != "register" || ch.UserID != userID || ch.DeviceID != deviceID ||
		ch.SessionHash == "" || ch.SessionHash != sessionHash {
		return WebAuthnChallenge{}, errors.New("webauthn registration challenge authority mismatch")
	}
	delete(m.webAuthnChallenges, challenge)
	return ch, nil
}

// ConsumeWebAuthnChallenge consumes an unexpired WebAuthn challenge only when its purpose
// matches. A request on another ceremony endpoint must not burn a live challenge.
func (m *Manager) ConsumeWebAuthnChallenge(challenge, expectedPurpose string) (WebAuthnChallenge, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.webAuthnChallenges == nil {
		return WebAuthnChallenge{}, errors.New("unknown webauthn challenge")
	}
	ch, ok := m.webAuthnChallenges[challenge]
	if !ok {
		return WebAuthnChallenge{}, errors.New("unknown webauthn challenge")
	}
	if !ch.ExpiresAt.After(time.Now()) {
		delete(m.webAuthnChallenges, challenge)
		return WebAuthnChallenge{}, errors.New("webauthn challenge expired")
	}
	if ch.Purpose != expectedPurpose {
		return WebAuthnChallenge{}, errors.New("webauthn challenge purpose mismatch")
	}
	delete(m.webAuthnChallenges, challenge)
	return ch, nil
}

type webAuthnClientData struct {
	Type        string `json:"type"`
	Challenge   string `json:"challenge"`
	Origin      string `json:"origin"`
	CrossOrigin bool   `json:"crossOrigin"`
}

// VerifyWebAuthnClientData validates W3C WebAuthn clientDataJSON type, challenge, origin, and rejects crossOrigin ceremonies.
func VerifyWebAuthnClientData(clientDataBytes []byte, expectedType, expectedChallenge, expectedOrigin string) error {
	var cd webAuthnClientData
	if err := json.Unmarshal(clientDataBytes, &cd); err != nil {
		return errors.New("invalid clientDataJSON")
	}
	if cd.CrossOrigin {
		return errors.New("cross-origin webauthn ceremony not allowed")
	}
	if cd.Type != expectedType {
		return errors.New("unexpected webauthn ceremony type")
	}
	if subtle.ConstantTimeCompare([]byte(cd.Challenge), []byte(expectedChallenge)) != 1 {
		return errors.New("webauthn challenge mismatch")
	}
	gotOrigin := strings.TrimRight(strings.TrimSpace(cd.Origin), "/")
	wantOrigin := strings.TrimRight(strings.TrimSpace(expectedOrigin), "/")
	if gotOrigin == "" || !strings.EqualFold(gotOrigin, wantOrigin) {
		return errors.New("webauthn origin mismatch")
	}
	u, err := url.Parse(gotOrigin)
	if err != nil || (u.Scheme != "https" && !(u.Scheme == "http" && (u.Hostname() == "localhost" || u.Hostname() == "127.0.0.1"))) {
		return errors.New("webauthn origin scheme not allowed")
	}
	return nil
}

// ValidateWebAuthnPublicKey verifies that pubKeySPKI parses cleanly as an ES256 (P-256) or EdDSA (Ed25519) key.
func ValidateWebAuthnPublicKey(pubKeySPKI []byte, alg int) error {
	switch alg {
	case -7:
		_, err := parseP256PublicKey(pubKeySPKI)
		return err
	case -8:
		_, err := parseEd25519PublicKey(pubKeySPKI)
		return err
	default:
		return errors.New("unsupported COSE algorithm (expected ES256=-7 or EdDSA=-8)")
	}
}

// verifyWebAuthnAuthenticatorFlags validates the security-relevant WebAuthn flags.
// Backup state is only meaningful for backup-eligible (multi-device) credentials.
func verifyWebAuthnAuthenticatorFlags(flags byte) error {
	if flags&(webAuthnFlagReserved1|webAuthnFlagReserved2) != 0 {
		return errors.New("reserved authenticator flags must be zero")
	}
	if flags&webAuthnFlagBackupState != 0 && flags&webAuthnFlagBackupEligible == 0 {
		return errors.New("backup state set for a non-backup-eligible credential")
	}
	if flags&webAuthnFlagUserPresent == 0 {
		return errors.New("user presence flag not set")
	}
	if flags&webAuthnFlagUserVerified == 0 {
		return errors.New("user verification flag not set")
	}
	return nil
}

// VerifyWebAuthnRegistrationAuthData validates the required registration authenticator data.
// Registration requires UP, UV and AT; a client cannot omit authenticator data and still enroll a key.
func VerifyWebAuthnRegistrationAuthData(authData []byte, expectedRPID string) error {
	if len(authData) < 55 {
		return errors.New("registration authenticatorData too short")
	}
	rpHash := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(expectedRPID))))
	if subtle.ConstantTimeCompare(authData[:32], rpHash[:]) != 1 {
		return errors.New("rpIdHash mismatch")
	}
	if err := verifyWebAuthnAuthenticatorFlags(authData[32]); err != nil {
		return err
	}
	if authData[32]&webAuthnFlagAttestedCredentialData == 0 {
		return errors.New("attested credential data flag not set")
	}
	return nil
}

func verifyWebAuthnExtensionData(extensionData []byte) error {
	if len(extensionData) == 0 || webAuthnCOSEDecModeErr != nil {
		return errors.New("missing or invalid authenticator extension data")
	}
	var extensions map[string]cbor.RawMessage
	if err := webAuthnCOSEDecMode.Unmarshal(extensionData, &extensions); err != nil || extensions == nil {
		return errors.New("authenticator extension data must be a CBOR map")
	}
	return nil
}

// decodeWebAuthnAttestationObject strictly decodes the top-level WebAuthn CBOR map.
func decodeWebAuthnAttestationObject(attestationObject []byte) (string, map[string]cbor.RawMessage, []byte, error) {
	if len(attestationObject) == 0 || len(attestationObject) > 16*1024 {
		return "", nil, nil, errors.New("invalid attestation object size")
	}
	if webAuthnCOSEDecModeErr != nil {
		return "", nil, nil, errors.New("CBOR decoder unavailable")
	}
	var object map[string]cbor.RawMessage
	if err := webAuthnCOSEDecMode.Unmarshal(attestationObject, &object); err != nil || len(object) != 3 {
		return "", nil, nil, errors.New("invalid WebAuthn attestation object")
	}
	var format string
	if raw, ok := object["fmt"]; !ok || webAuthnCOSEDecMode.Unmarshal(raw, &format) != nil || format == "" {
		return "", nil, nil, errors.New("invalid WebAuthn attestation format")
	}
	var statement map[string]cbor.RawMessage
	if raw, ok := object["attStmt"]; !ok || webAuthnCOSEDecMode.Unmarshal(raw, &statement) != nil || statement == nil {
		return "", nil, nil, errors.New("attestation statement must be a CBOR map")
	}
	var authData []byte
	if raw, ok := object["authData"]; !ok || webAuthnCOSEDecMode.Unmarshal(raw, &authData) != nil || len(authData) == 0 {
		return "", nil, nil, errors.New("attestation object is missing authenticator data")
	}
	return format, statement, authData, nil
}

// ParseWebAuthnAttestationObject extracts authenticator data only from a privacy-preserving
// "none" attestation object. Other formats require VerifyWebAuthnAttestationObject so that
// their statement is cryptographically validated before a credential can be persisted.
func ParseWebAuthnAttestationObject(attestationObject []byte) ([]byte, error) {
	format, statement, authData, err := decodeWebAuthnAttestationObject(attestationObject)
	if err != nil {
		return nil, err
	}
	if format != "none" {
		return nil, errors.New("unsupported WebAuthn attestation format")
	}
	if len(statement) != 0 {
		return nil, errors.New("none attestation statement must be an empty CBOR map")
	}
	return authData, nil
}

// VerifyWebAuthnAttestationObject validates "none" attestation and packed self-attestation.
// Packed attestation with x5c/device certificates is intentionally rejected: HyperCord does not
// collect or trust device attestation. The stored key is always derived from authenticatorData.
func VerifyWebAuthnAttestationObject(
	attestationObject, clientDataJSON []byte,
	expectedRPID string,
	expectedCredentialID []byte,
) ([]byte, int, uint32, error) {
	if len(clientDataJSON) == 0 || len(clientDataJSON) > 8*1024 {
		return nil, 0, 0, errors.New("invalid WebAuthn client data size")
	}
	format, statement, authData, err := decodeWebAuthnAttestationObject(attestationObject)
	if err != nil {
		return nil, 0, 0, err
	}
	publicKeySPKI, credentialAlg, signCount, err := ParseWebAuthnRegistrationCredential(authData, expectedRPID, expectedCredentialID)
	if err != nil {
		return nil, 0, 0, err
	}

	switch format {
	case "none":
		if len(statement) != 0 {
			return nil, 0, 0, errors.New("none attestation statement must be an empty CBOR map")
		}
	case "packed":
		// Self-attestation has exactly alg and sig. x5c and every unknown field are rejected.
		if len(statement) != 2 {
			return nil, 0, 0, errors.New("packed device attestation is not accepted; self-attestation required")
		}
		var attestationAlg int64
		if raw, ok := statement["alg"]; !ok || webAuthnCOSEDecMode.Unmarshal(raw, &attestationAlg) != nil || attestationAlg != int64(credentialAlg) {
			return nil, 0, 0, errors.New("packed self-attestation algorithm does not match credential key")
		}
		var signature []byte
		if raw, ok := statement["sig"]; !ok || webAuthnCOSEDecMode.Unmarshal(raw, &signature) != nil || len(signature) == 0 || len(signature) > 1024 {
			return nil, 0, 0, errors.New("invalid packed self-attestation signature")
		}
		clientDataHash := sha256.Sum256(clientDataJSON)
		signedData := make([]byte, 0, len(authData)+len(clientDataHash))
		signedData = append(signedData, authData...)
		signedData = append(signedData, clientDataHash[:]...)
		switch credentialAlg {
		case -7:
			publicKey, keyErr := parseP256PublicKey(publicKeySPKI)
			if keyErr != nil {
				return nil, 0, 0, errors.New("invalid packed self-attestation credential key")
			}
			digest := sha256.Sum256(signedData)
			if !ecdsa.VerifyASN1(publicKey, digest[:], signature) {
				return nil, 0, 0, errors.New("invalid packed ES256 self-attestation signature")
			}
		case -8:
			publicKey, keyErr := parseEd25519PublicKey(publicKeySPKI)
			if keyErr != nil || !ed25519.Verify(publicKey, signedData, signature) {
				return nil, 0, 0, errors.New("invalid packed Ed25519 self-attestation signature")
			}
		default:
			return nil, 0, 0, errors.New("unsupported packed self-attestation algorithm")
		}
	default:
		return nil, 0, 0, errors.New("unsupported WebAuthn attestation format")
	}
	return publicKeySPKI, credentialAlg, signCount, nil
}

// ParseWebAuthnRegistrationCredential validates the registration ceremony data and derives the
// credential public key from the COSE key embedded by the authenticator. It returns SPKI, COSE
// algorithm and the authenticator's initial signature counter; no client-supplied public key is
// trusted. Attestation conveyance is intentionally "none" for privacy.
func ParseWebAuthnRegistrationCredential(
	authData []byte,
	expectedRPID string,
	expectedCredentialID []byte,
) ([]byte, int, uint32, error) {
	if err := VerifyWebAuthnRegistrationAuthData(authData, expectedRPID); err != nil {
		return nil, 0, 0, err
	}
	if len(expectedCredentialID) == 0 || len(expectedCredentialID) > maxWebAuthnCredentialIDBytes {
		return nil, 0, 0, errors.New("invalid credential ID length")
	}
	credentialIDLength := int(binary.BigEndian.Uint16(authData[53:55]))
	if credentialIDLength == 0 || credentialIDLength > maxWebAuthnCredentialIDBytes {
		return nil, 0, 0, errors.New("invalid attested credential ID length")
	}
	credentialIDEnd := 55 + credentialIDLength
	if credentialIDEnd >= len(authData) {
		return nil, 0, 0, errors.New("attested credential data is truncated")
	}
	if subtle.ConstantTimeCompare(authData[55:credentialIDEnd], expectedCredentialID) != 1 {
		return nil, 0, 0, errors.New("credential ID does not match authenticatorData")
	}
	if webAuthnCOSEDecModeErr != nil {
		return nil, 0, 0, errors.New("COSE decoder unavailable")
	}

	var coseKey map[int64]cbor.RawMessage
	rest, err := webAuthnCOSEDecMode.UnmarshalFirst(authData[credentialIDEnd:], &coseKey)
	if err != nil || len(coseKey) == 0 {
		return nil, 0, 0, errors.New("invalid COSE credential public key")
	}
	if _, hasPrivateKey := coseKey[-4]; hasPrivateKey {
		return nil, 0, 0, errors.New("COSE credential public key contains private key material")
	}
	if authData[32]&webAuthnFlagExtensions == 0 {
		if len(rest) != 0 {
			return nil, 0, 0, errors.New("unexpected trailing registration authenticator data")
		}
	} else if err := verifyWebAuthnExtensionData(rest); err != nil {
		return nil, 0, 0, err
	}

	readInt := func(label int64) (int64, error) {
		raw, ok := coseKey[label]
		if !ok {
			return 0, errors.New("COSE credential public key is missing a required integer")
		}
		var value int64
		if err := webAuthnCOSEDecMode.Unmarshal(raw, &value); err != nil {
			return 0, errors.New("invalid COSE credential public key integer")
		}
		return value, nil
	}
	readBytes := func(label int64) ([]byte, error) {
		raw, ok := coseKey[label]
		if !ok {
			return nil, errors.New("COSE credential public key is missing a required byte string")
		}
		var value []byte
		if err := webAuthnCOSEDecMode.Unmarshal(raw, &value); err != nil {
			return nil, errors.New("invalid COSE credential public key byte string")
		}
		return value, nil
	}

	kty, err := readInt(1)
	if err != nil {
		return nil, 0, 0, err
	}
	alg64, err := readInt(3)
	if err != nil {
		return nil, 0, 0, errors.New("COSE credential algorithm is missing or invalid")
	}
	curve, err := readInt(-1)
	if err != nil {
		return nil, 0, 0, err
	}
	x, err := readBytes(-2)
	if err != nil {
		return nil, 0, 0, err
	}

	var publicKey any
	var alg int
	switch alg64 {
	case -7: // COSE EC2 / P-256 / ES256.
		if kty != 2 || curve != 1 || len(x) != 32 {
			return nil, 0, 0, errors.New("COSE key is not an ES256 P-256 public key")
		}
		y, err := readBytes(-3)
		if err != nil || len(y) != 32 {
			return nil, 0, 0, errors.New("invalid ES256 COSE y coordinate")
		}
		pointX, pointY := new(big.Int).SetBytes(x), new(big.Int).SetBytes(y)
		if !elliptic.P256().IsOnCurve(pointX, pointY) {
			return nil, 0, 0, errors.New("ES256 COSE point is not on P-256")
		}
		publicKey = &ecdsa.PublicKey{Curve: elliptic.P256(), X: pointX, Y: pointY}
		alg = -7
	case -8: // COSE OKP / Ed25519 / EdDSA.
		if kty != 1 || curve != 6 || len(x) != ed25519.PublicKeySize {
			return nil, 0, 0, errors.New("COSE key is not an Ed25519 public key")
		}
		publicKey = ed25519.PublicKey(append([]byte(nil), x...))
		alg = -8
	default:
		return nil, 0, 0, errors.New("unsupported COSE algorithm (expected ES256=-7 or EdDSA=-8)")
	}

	publicKeySPKI, err := x509.MarshalPKIXPublicKey(publicKey)
	if err != nil || ValidateWebAuthnPublicKey(publicKeySPKI, alg) != nil {
		return nil, 0, 0, errors.New("unable to encode authenticator credential public key")
	}
	return publicKeySPKI, alg, binary.BigEndian.Uint32(authData[33:37]), nil
}

// VerifyWebAuthnRegistrationCredential is retained for compatibility with callers that still
// send getPublicKey()/getPublicKeyAlgorithm() alongside authenticatorData. New clients send the
// attestation object and let the server derive the public key directly from its COSE key.
func VerifyWebAuthnRegistrationCredential(
	authData []byte,
	expectedRPID string,
	expectedCredentialID []byte,
	publicKeySPKI []byte,
	alg int,
) (uint32, error) {
	parsedSPKI, parsedAlg, signCount, err := ParseWebAuthnRegistrationCredential(authData, expectedRPID, expectedCredentialID)
	if err != nil {
		return 0, err
	}
	if parsedAlg != alg || !bytes.Equal(parsedSPKI, publicKeySPKI) {
		return 0, errors.New("client public key does not match authenticator COSE key")
	}
	return signCount, nil
}

// VerifyWebAuthnAssertion verifies an ES256 (SPKI/DER P-256) or Ed25519 (raw/SPKI) WebAuthn assertion
// against authenticatorData, clientDataJSON, rpID, previous signCount, and signature.
func VerifyWebAuthnAssertion(
	pubKeySPKI []byte,
	alg int,
	authData []byte,
	clientDataJSON []byte,
	signature []byte,
	expectedRPID string,
	prevSignCount uint32,
) (uint32, error) {
	if len(authData) < 37 {
		return 0, errors.New("authenticatorData too short")
	}
	rpHash := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(expectedRPID))))
	if subtle.ConstantTimeCompare(authData[:32], rpHash[:]) != 1 {
		return 0, errors.New("rpIdHash mismatch")
	}
	flags := authData[32]
	if err := verifyWebAuthnAuthenticatorFlags(flags); err != nil {
		return 0, err
	}
	if flags&webAuthnFlagAttestedCredentialData != 0 {
		return 0, errors.New("attested credential data flag must be clear during authentication")
	}
	if flags&webAuthnFlagExtensions == 0 {
		if len(authData) != 37 {
			return 0, errors.New("unexpected trailing authentication authenticator data")
		}
	} else if err := verifyWebAuthnExtensionData(authData[37:]); err != nil {
		return 0, err
	}
	signCount := binary.BigEndian.Uint32(authData[33:37])
	// W3C WebAuthn §7.2 step 21: if either counter is non-zero, signCount must strictly increase.
	if (prevSignCount > 0 || signCount > 0) && signCount <= prevSignCount {
		return 0, errors.New("authenticator signCount regression detected")
	}

	clientHash := sha256.Sum256(clientDataJSON)
	signedData := make([]byte, 0, len(authData)+len(clientHash))
	signedData = append(signedData, authData...)
	signedData = append(signedData, clientHash[:]...)

	switch alg {
	case -7: // COSE ES256 (ECDSA P-256 + SHA-256)
		pub, err := parseP256PublicKey(pubKeySPKI)
		if err != nil {
			return 0, err
		}
		digest := sha256.Sum256(signedData)
		if !ecdsa.VerifyASN1(pub, digest[:], signature) {
			return 0, errors.New("invalid ES256 assertion signature")
		}
		return signCount, nil
	case -8: // COSE EdDSA (Ed25519)
		pub, err := parseEd25519PublicKey(pubKeySPKI)
		if err != nil {
			return 0, err
		}
		if !ed25519.Verify(pub, signedData, signature) {
			return 0, errors.New("invalid Ed25519 assertion signature")
		}
		return signCount, nil
	default:
		return 0, errors.New("unsupported COSE algorithm (expected ES256=-7 or EdDSA=-8)")
	}
}

func parseP256PublicKey(raw []byte) (*ecdsa.PublicKey, error) {
	if anyPub, err := x509.ParsePKIXPublicKey(raw); err == nil {
		if ecPub, ok := anyPub.(*ecdsa.PublicKey); ok && ecPub.Curve == elliptic.P256() {
			return ecPub, nil
		}
	}
	// Fallback: uncompressed SEC1 point 0x04 || X(32) || Y(32).
	// The standard parser validates the point without using deprecated Curve.IsOnCurve APIs.
	if len(raw) == 65 && raw[0] == 0x04 {
		if publicKey, err := ecdsa.ParseUncompressedPublicKey(elliptic.P256(), raw); err == nil {
			return publicKey, nil
		}
	}
	return nil, errors.New("invalid P-256 public key")
}

func parseEd25519PublicKey(raw []byte) (ed25519.PublicKey, error) {
	if len(raw) == ed25519.PublicKeySize {
		return ed25519.PublicKey(raw), nil
	}
	if anyPub, err := x509.ParsePKIXPublicKey(raw); err == nil {
		if edPub, ok := anyPub.(ed25519.PublicKey); ok {
			return edPub, nil
		}
	}
	return nil, errors.New("invalid Ed25519 public key")
}
