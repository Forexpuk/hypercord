package localization

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"
)

const (
	// PackSchemaVersion is the v1 data-only language-pack schema version.
	PackSchemaVersion = 1
	// MaxPackBytes caps both raw and canonical language-pack JSON at 512 KiB.
	MaxPackBytes = 512 * 1024
	// MaxMessageCount caps the number of message entries in a single catalog.
	MaxMessageCount = 5000
	// MaxMessageKeyLen caps message key byte length.
	MaxMessageKeyLen = 128
	// MaxMessageValueRunes caps translated string length in Unicode code points.
	MaxMessageValueRunes = 2048
	// MaxDisplayNameRunes caps the autonym display name length.
	MaxDisplayNameRunes = 64
	// MaxPackageIDLen caps the package identifier length.
	MaxPackageIDLen = 96
	// MaxPublisherRunes caps the publisher string length.
	MaxPublisherRunes = 128
)

var (
	packageIDShape   = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{1,95}$`)
	semverShape      = regexp.MustCompile(`^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$`)
	messageKeyShape  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	placeholderShape = regexp.MustCompile(`\{([A-Za-z][A-Za-z0-9]*)\}`)
	utf8BOM          = []byte{0xEF, 0xBB, 0xBF}
)

// PackMetadata holds the validated non-executable metadata of a language pack.
type PackMetadata struct {
	SchemaVersion     int    `json:"schema_version"`
	PackageID         string `json:"package_id"`
	Version           string `json:"version"`
	Locale            string `json:"locale"`
	DisplayName       string `json:"display_name"`
	Direction         string `json:"direction"`
	CoreSchemaVersion int    `json:"core_schema_version"`
	Publisher         string `json:"publisher,omitempty"`
	LocalOrigin       bool   `json:"local_origin,omitempty"`
}

// PackDocument is the canonical JSON wire shape for a data-only language pack.
type PackDocument struct {
	SchemaVersion     int               `json:"schema_version"`
	PackageID         string            `json:"package_id"`
	Version           string            `json:"version"`
	Locale            string            `json:"locale"`
	DisplayName       string            `json:"display_name"`
	Direction         string            `json:"direction"`
	CoreSchemaVersion int               `json:"core_schema_version"`
	Publisher         string            `json:"publisher,omitempty"`
	LocalOrigin       bool              `json:"local_origin,omitempty"`
	Messages          map[string]string `json:"messages"`
}

// ValidatedPack is the immutable, verified result of ParseAndValidatePack.
// Its mutable backing data is private; accessors return defensive copies so a
// caller cannot detach the validated content from its digest.
type ValidatedPack struct {
	metadata       PackMetadata
	messages       map[string]string
	canonicalJSON  []byte
	contentDigest  string
	translatedKeys int
	referenceKeys  int
}

// Metadata returns the validated metadata by value.
func (p *ValidatedPack) Metadata() PackMetadata {
	if p == nil {
		return PackMetadata{}
	}
	return p.metadata
}

// Messages returns a defensive copy of the validated message catalog.
func (p *ValidatedPack) Messages() map[string]string {
	if p == nil {
		return nil
	}
	copy := make(map[string]string, len(p.messages))
	for key, value := range p.messages {
		copy[key] = value
	}
	return copy
}

// CanonicalJSON returns a defensive copy of the canonical serialized pack.
func (p *ValidatedPack) CanonicalJSON() []byte {
	if p == nil {
		return nil
	}
	return append([]byte(nil), p.canonicalJSON...)
}

// ContentDigest returns the SHA-256 digest of CanonicalJSON.
func (p *ValidatedPack) ContentDigest() string {
	if p == nil {
		return ""
	}
	return p.contentDigest
}

// TranslatedKeys returns the number of validated translated messages.
func (p *ValidatedPack) TranslatedKeys() int {
	if p == nil {
		return 0
	}
	return p.translatedKeys
}

// ReferenceKeys returns the number of keys in the supplied reference catalog.
func (p *ValidatedPack) ReferenceKeys() int {
	if p == nil {
		return 0
	}
	return p.referenceKeys
}

// ParseAndValidatePack validates a bounded UTF-8 JSON data-only language pack.
// If reference is non-nil, every message key must exist in reference and its
// placeholder multiset must match reference[key].
// If requiredCoreSchemaVersion > 0, core_schema_version must match it.
func ParseAndValidatePack(raw []byte, reference map[string]string, requiredCoreSchemaVersion int) (*ValidatedPack, error) {
	if len(raw) == 0 {
		return nil, errors.New("language pack payload is empty")
	}
	if len(raw) > MaxPackBytes {
		return nil, fmt.Errorf("language pack exceeds maximum size of %d bytes", MaxPackBytes)
	}
	if bytes.HasPrefix(raw, utf8BOM) {
		return nil, errors.New("language pack must not contain a UTF-8 BOM")
	}
	if !utf8.Valid(raw) {
		return nil, errors.New("language pack must be valid UTF-8")
	}

	doc, err := decodeStrictPackDocument(raw)
	if err != nil {
		return nil, err
	}

	if doc.SchemaVersion != PackSchemaVersion {
		return nil, fmt.Errorf("unsupported language pack schema_version %d", doc.SchemaVersion)
	}
	if len(doc.PackageID) == 0 || len(doc.PackageID) > MaxPackageIDLen || !packageIDShape.MatchString(doc.PackageID) {
		return nil, errors.New("invalid package_id")
	}
	if !semverShape.MatchString(doc.Version) {
		return nil, errors.New("invalid version (expected MAJOR.MINOR.PATCH)")
	}
	canonicalLoc, ok := CanonicalLocale(doc.Locale)
	if !ok {
		return nil, errors.New("invalid BCP 47 locale tag")
	}
	if canonicalLoc == EnglishLocale {
		return nil, errors.New("embedded English (en) locale cannot be overridden by a language pack")
	}
	displayName := trimASCIIWhitespace(doc.DisplayName)
	if hasNonASCIIEdgeWhitespace(displayName) {
		return nil, errors.New("display_name must not have non-ASCII whitespace at its edges")
	}
	if err := validateSafeText("display_name", displayName, MaxDisplayNameRunes, false); err != nil {
		return nil, err
	}
	if doc.Direction != "ltr" && doc.Direction != "rtl" {
		return nil, errors.New("direction must be \"ltr\" or \"rtl\"")
	}
	if doc.CoreSchemaVersion <= 0 {
		return nil, errors.New("core_schema_version must be positive")
	}
	if requiredCoreSchemaVersion > 0 && doc.CoreSchemaVersion != requiredCoreSchemaVersion {
		return nil, fmt.Errorf("incompatible core_schema_version %d (expected %d)", doc.CoreSchemaVersion, requiredCoreSchemaVersion)
	}

	publisher := trimASCIIWhitespace(doc.Publisher)
	if hasNonASCIIEdgeWhitespace(publisher) {
		return nil, errors.New("publisher must not have non-ASCII whitespace at its edges")
	}
	if doc.LocalOrigin {
		if publisher != "" {
			return nil, errors.New("local_origin packs must not claim an external publisher")
		}
	} else {
		if publisher == "" {
			return nil, errors.New("publisher is required unless local_origin is true")
		}
		if err := validateSafeText("publisher", publisher, MaxPublisherRunes, false); err != nil {
			return nil, err
		}
	}

	if len(doc.Messages) == 0 {
		return nil, errors.New("messages catalog must not be empty")
	}
	if len(doc.Messages) > MaxMessageCount {
		return nil, fmt.Errorf("messages catalog exceeds maximum of %d keys", MaxMessageCount)
	}

	cleanMessages := make(map[string]string, len(doc.Messages))
	for k, v := range doc.Messages {
		if len(k) == 0 || len(k) > MaxMessageKeyLen || !messageKeyShape.MatchString(k) {
			return nil, fmt.Errorf("invalid message key %q", k)
		}
		if err := validateSafeText("message "+k, v, MaxMessageValueRunes, true); err != nil {
			return nil, err
		}
		actualPlaceholders, ok := ExtractPlaceholderNames(v)
		if !ok {
			return nil, fmt.Errorf("invalid placeholder syntax in message %q", k)
		}
		if reference != nil {
			refVal, exists := reference[k]
			if !exists {
				return nil, fmt.Errorf("unknown message key %q", k)
			}
			expectedPlaceholders, refOK := ExtractPlaceholderNames(refVal)
			if !refOK || !equalStringSlices(expectedPlaceholders, actualPlaceholders) {
				return nil, fmt.Errorf("placeholder mismatch for message %q", k)
			}
		}
		cleanMessages[k] = v
	}

	canonicalDoc := PackDocument{
		SchemaVersion:     doc.SchemaVersion,
		PackageID:         doc.PackageID,
		Version:           doc.Version,
		Locale:            canonicalLoc,
		DisplayName:       displayName,
		Direction:         doc.Direction,
		CoreSchemaVersion: doc.CoreSchemaVersion,
		Publisher:         publisher,
		LocalOrigin:       doc.LocalOrigin,
		Messages:          cleanMessages,
	}

	canonicalJSON, err := json.Marshal(canonicalDoc)
	if err != nil {
		return nil, fmt.Errorf("marshal canonical pack: %w", err)
	}
	if len(canonicalJSON) > MaxPackBytes {
		return nil, fmt.Errorf("canonical language pack exceeds maximum size of %d bytes", MaxPackBytes)
	}
	sum := sha256.Sum256(canonicalJSON)

	return &ValidatedPack{
		metadata: PackMetadata{
			SchemaVersion:     canonicalDoc.SchemaVersion,
			PackageID:         canonicalDoc.PackageID,
			Version:           canonicalDoc.Version,
			Locale:            canonicalDoc.Locale,
			DisplayName:       canonicalDoc.DisplayName,
			Direction:         canonicalDoc.Direction,
			CoreSchemaVersion: canonicalDoc.CoreSchemaVersion,
			Publisher:         canonicalDoc.Publisher,
			LocalOrigin:       canonicalDoc.LocalOrigin,
		},
		messages:       cleanMessages,
		canonicalJSON:  append([]byte(nil), canonicalJSON...),
		contentDigest:  hex.EncodeToString(sum[:]),
		translatedKeys: len(cleanMessages),
		referenceKeys:  len(reference),
	}, nil
}

// ExtractPlaceholderNames returns the sorted placeholder names for the restricted
// {name} grammar. It returns (nil, false) if any stray '{' or '}' remains.
func ExtractPlaceholderNames(pattern string) ([]string, bool) {
	stripped := placeholderShape.ReplaceAllString(pattern, "")
	if strings.ContainsAny(stripped, "{}") {
		return nil, false
	}
	matches := placeholderShape.FindAllStringSubmatch(pattern, -1)
	if len(matches) == 0 {
		return nil, true
	}
	names := make([]string, 0, len(matches))
	for _, m := range matches {
		names = append(names, m[1])
	}
	sort.Strings(names)
	return names, true
}

func equalStringSlices(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func trimASCIIWhitespace(value string) string {
	return strings.Trim(value, "\t\n\v\f\r ")
}

func isCrossRuntimeWhitespace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ',
		'\u0085', '\u00A0', '\u1680', '\u2028', '\u2029',
		'\u202F', '\u205F', '\u3000', '\uFEFF':
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

func isWhitespaceOnly(value string) bool {
	for _, r := range value {
		if !isCrossRuntimeWhitespace(r) {
			return false
		}
	}
	return true
}

func hasNonASCIIEdgeWhitespace(value string) bool {
	if value == "" {
		return false
	}
	first, _ := utf8.DecodeRuneInString(value)
	last, _ := utf8.DecodeLastRuneInString(value)
	return (first > 0x7F && isCrossRuntimeWhitespace(first)) ||
		(last > 0x7F && isCrossRuntimeWhitespace(last))
}

func validateSafeText(field, value string, maxRunes int, allowNewlineTab bool) error {
	if isWhitespaceOnly(value) {
		return fmt.Errorf("%s must not be empty or whitespace-only", field)
	}
	if utf8.RuneCountInString(value) > maxRunes {
		return fmt.Errorf("%s exceeds maximum length of %d characters", field, maxRunes)
	}
	for _, r := range value {
		if isUnsafeRune(r, allowNewlineTab) {
			return fmt.Errorf("%s contains disallowed control or bidi character U+%04X", field, r)
		}
	}
	return nil
}

func isUnsafeRune(r rune, allowNewlineTab bool) bool {
	if r == '\n' || r == '\t' {
		return !allowNewlineTab
	}
	// Disallow C0 controls, DEL, C1 controls.
	if r < 0x20 || r == 0x7F || (r >= 0x80 && r <= 0x9F) {
		return true
	}
	// Disallow Unicode bidirectional override, embedding, isolate, and mark controls.
	switch {
	case r >= 0x202A && r <= 0x202E:
		return true
	case r >= 0x2066 && r <= 0x2069:
		return true
	case r == 0x061C || r == 0x200E || r == 0x200F:
		return true
	}
	return false
}

// validateJSONSurrogateEscapes rejects lone UTF-16 surrogate escapes before
// encoding/json can replace them with U+FFFD. This keeps Go and JavaScript
// validation/canonical digests consistent while allowing valid surrogate pairs.
func validateJSONSurrogateEscapes(raw []byte) error {
	inString := false
	for i := 0; i < len(raw); {
		if !inString {
			if raw[i] == '"' {
				inString = true
			}
			i++
			continue
		}

		switch raw[i] {
		case '"':
			inString = false
			i++
		case '\\':
			if i+1 >= len(raw) {
				i++
				continue
			}
			if raw[i+1] != 'u' {
				i += 2
				continue
			}
			unit, ok := readJSONUnicodeEscape(raw, i)
			if !ok {
				i += 2 // The JSON decoder reports malformed escape syntax.
				continue
			}
			switch {
			case unit >= 0xD800 && unit <= 0xDBFF:
				next, valid := readJSONUnicodeEscape(raw, i+6)
				if !valid || next < 0xDC00 || next > 0xDFFF {
					return errors.New("JSON contains an unpaired UTF-16 surrogate escape")
				}
				i += 12
			case unit >= 0xDC00 && unit <= 0xDFFF:
				return errors.New("JSON contains an unpaired UTF-16 surrogate escape")
			default:
				i += 6
			}
		default:
			i++
		}
	}
	return nil
}

func readJSONUnicodeEscape(raw []byte, start int) (uint16, bool) {
	if start < 0 || start+6 > len(raw) || raw[start] != '\\' || raw[start+1] != 'u' {
		return 0, false
	}
	var value uint16
	for _, b := range raw[start+2 : start+6] {
		value <<= 4
		switch {
		case b >= '0' && b <= '9':
			value |= uint16(b - '0')
		case b >= 'a' && b <= 'f':
			value |= uint16(b-'a') + 10
		case b >= 'A' && b <= 'F':
			value |= uint16(b-'A') + 10
		default:
			return 0, false
		}
	}
	return value, true
}

// decodeStrictPackDocument parses a JSON object while rejecting duplicate keys
// at both top level and inside "messages", unknown top-level fields, trailing tokens,
// and non-string message values.
func decodeStrictPackDocument(raw []byte) (*PackDocument, error) {
	if err := validateJSONSurrogateEscapes(raw); err != nil {
		return nil, err
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()

	tok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("invalid JSON: %w", err)
	}
	delim, ok := tok.(json.Delim)
	if !ok || delim != '{' {
		return nil, errors.New("language pack must be a JSON object")
	}

	doc := &PackDocument{}
	seenTop := make(map[string]struct{}, 12)

	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, fmt.Errorf("invalid JSON key: %w", err)
		}
		key, ok := keyTok.(string)
		if !ok {
			return nil, errors.New("expected string key in language pack object")
		}
		if _, dup := seenTop[key]; dup {
			return nil, fmt.Errorf("duplicate top-level key %q", key)
		}
		seenTop[key] = struct{}{}

		switch key {
		case "schema_version":
			v, err := decodeStrictInt(dec, key)
			if err != nil {
				return nil, err
			}
			doc.SchemaVersion = v
		case "core_schema_version":
			v, err := decodeStrictInt(dec, key)
			if err != nil {
				return nil, err
			}
			doc.CoreSchemaVersion = v
		case "package_id":
			v, err := decodeStrictString(dec, key)
			if err != nil {
				return nil, err
			}
			doc.PackageID = v
		case "version":
			v, err := decodeStrictString(dec, key)
			if err != nil {
				return nil, err
			}
			doc.Version = v
		case "locale":
			v, err := decodeStrictString(dec, key)
			if err != nil {
				return nil, err
			}
			doc.Locale = v
		case "display_name":
			v, err := decodeStrictString(dec, key)
			if err != nil {
				return nil, err
			}
			doc.DisplayName = v
		case "direction":
			v, err := decodeStrictString(dec, key)
			if err != nil {
				return nil, err
			}
			doc.Direction = v
		case "publisher":
			v, err := decodeStrictString(dec, key)
			if err != nil {
				return nil, err
			}
			doc.Publisher = v
		case "local_origin":
			v, err := decodeStrictBool(dec, key)
			if err != nil {
				return nil, err
			}
			doc.LocalOrigin = v
		case "messages":
			msgs, err := decodeStrictStringMap(dec)
			if err != nil {
				return nil, err
			}
			doc.Messages = msgs
		default:
			return nil, fmt.Errorf("unknown field %q", key)
		}
	}

	endTok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("invalid JSON object terminator: %w", err)
	}
	if d, ok := endTok.(json.Delim); !ok || d != '}' {
		return nil, errors.New("expected closing brace for language pack object")
	}
	if _, err := dec.Token(); err != io.EOF {
		return nil, errors.New("unexpected trailing data after language pack JSON")
	}
	return doc, nil
}

func decodeStrictString(dec *json.Decoder, field string) (string, error) {
	tok, err := dec.Token()
	if err != nil {
		return "", fmt.Errorf("invalid %s: %w", field, err)
	}
	s, ok := tok.(string)
	if !ok {
		return "", fmt.Errorf("%s must be a string", field)
	}
	return s, nil
}

func decodeStrictBool(dec *json.Decoder, field string) (bool, error) {
	tok, err := dec.Token()
	if err != nil {
		return false, fmt.Errorf("invalid %s: %w", field, err)
	}
	b, ok := tok.(bool)
	if !ok {
		return false, fmt.Errorf("%s must be a boolean", field)
	}
	return b, nil
}

func decodeStrictInt(dec *json.Decoder, field string) (int, error) {
	tok, err := dec.Token()
	if err != nil {
		return 0, fmt.Errorf("invalid %s: %w", field, err)
	}
	num, ok := tok.(json.Number)
	if !ok {
		return 0, fmt.Errorf("%s must be an integer", field)
	}
	n, err := num.Int64()
	if err != nil {
		return 0, fmt.Errorf("%s must be an integer", field)
	}
	return int(n), nil
}

func decodeStrictStringMap(dec *json.Decoder) (map[string]string, error) {
	tok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("invalid messages: %w", err)
	}
	delim, ok := tok.(json.Delim)
	if !ok || delim != '{' {
		return nil, errors.New("messages must be a JSON object")
	}
	out := make(map[string]string)
	for dec.More() {
		keyTok, err := dec.Token()
		if err != nil {
			return nil, fmt.Errorf("invalid message key token: %w", err)
		}
		k, ok := keyTok.(string)
		if !ok {
			return nil, errors.New("message key must be a string")
		}
		if _, dup := out[k]; dup {
			return nil, fmt.Errorf("duplicate message key %q", k)
		}
		if len(out) >= MaxMessageCount {
			return nil, fmt.Errorf("messages catalog exceeds maximum of %d keys", MaxMessageCount)
		}
		valTok, err := dec.Token()
		if err != nil {
			return nil, fmt.Errorf("invalid message value for %q: %w", k, err)
		}
		v, ok := valTok.(string)
		if !ok {
			return nil, fmt.Errorf("message value for %q must be a string", k)
		}
		out[k] = v
	}
	endTok, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("invalid messages terminator: %w", err)
	}
	if d, ok := endTok.(json.Delim); !ok || d != '}' {
		return nil, errors.New("expected closing brace for messages object")
	}
	return out, nil
}
