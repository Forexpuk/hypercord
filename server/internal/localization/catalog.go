// Package localization contains candidate data-only message catalog primitives.
// Validation is not package provenance verification, authorization or activation.
package localization

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Candidate v1 resource limits. Keep these synchronized with the web validator.
const (
	MaxCatalogBytes   = 256 * 1024
	MaxCatalogEntries = 4096
	MaxMessageBytes   = 4096
	MaxKeyBytes       = 128
)

var (
	keyPattern         = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9]*(\.[A-Za-z0-9][A-Za-z0-9_-]*)+$`)
	placeholderPattern = regexp.MustCompile(`\{([A-Za-z][A-Za-z0-9]*)\}`)
)

// ValidateCatalog checks a bounded, flat JSON object against one owner's trusted
// English catalog. The caller must establish the owner/schema and verify package
// provenance and exact resource digest separately. It never interprets values as
// markup or code. Failed validation returns no partially accepted catalog.
func ValidateCatalog(data []byte, english map[string]string, requireComplete bool) (map[string]string, error) {
	if len(data) == 0 || len(data) > MaxCatalogBytes || !utf8.Valid(data) {
		return nil, errors.New("invalid catalog encoding or size")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	first, err := decoder.Token()
	if err != nil || first != json.Delim('{') {
		return nil, errors.New("catalog must be a JSON object")
	}
	result := make(map[string]string)
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return nil, errors.New("invalid catalog key")
		}
		key, ok := token.(string)
		if !ok || len(key) > MaxKeyBytes || !keyPattern.MatchString(key) {
			return nil, errors.New("invalid catalog key")
		}
		if _, exists := result[key]; exists {
			return nil, errors.New("duplicate catalog key")
		}
		if len(result) >= MaxCatalogEntries {
			return nil, errors.New("too many catalog entries")
		}
		reference, known := english[key]
		if !known {
			return nil, errors.New("unknown catalog key")
		}
		token, err = decoder.Token()
		value, ok := token.(string)
		if err != nil || !ok || !validMessage(value) {
			return nil, errors.New("invalid catalog message")
		}
		expected, valid := placeholders(reference)
		actual, validActual := placeholders(value)
		if !valid || !validActual || !slices.Equal(expected, actual) {
			return nil, errors.New("invalid catalog placeholders")
		}
		result[key] = value
	}
	last, err := decoder.Token()
	if err != nil || last != json.Delim('}') {
		return nil, errors.New("invalid catalog object")
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, errors.New("trailing catalog data")
	}
	if len(result) == 0 || (requireComplete && len(result) != len(english)) {
		return nil, errors.New("empty or incomplete catalog")
	}
	return result, nil
}

func validMessage(value string) bool {
	if len(value) > MaxMessageBytes || strings.TrimSpace(value) == "" {
		return false
	}
	for _, r := range value {
		// encoding/json replaces malformed escaped surrogate pairs with U+FFFD.
		// Reject the replacement rune (including literal occurrences) consistently
		// with the web validator. Reject markup delimiters and unsafe bidi controls.
		if r == utf8.RuneError || r == '\uFEFF' || r == '<' || r == '>' || unicode.IsControl(r) ||
			r == '\u061C' || r == '\u200E' || r == '\u200F' || (r >= '\u202A' && r <= '\u202E') || (r >= '\u2066' && r <= '\u2069') {
			return false
		}
	}
	return true
}

func placeholders(value string) ([]string, bool) {
	matches := placeholderPattern.FindAllStringSubmatch(value, -1)
	if strings.ContainsAny(placeholderPattern.ReplaceAllString(value, ""), "{}") {
		return nil, false
	}
	names := make([]string, 0, len(matches))
	for _, match := range matches {
		names = append(names, match[1])
	}
	slices.Sort(names)
	return names, true
}
