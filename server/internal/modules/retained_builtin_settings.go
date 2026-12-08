package modules

import (
	"encoding/json"
	"fmt"
	"io"
	"strings"
)

// Retain historical monitor settings at rest while projecting only current,
// validated fields. This is transitional compatibility for the existing
// monitor record, not settings supplied to the external pet.
func mergeRetainedMonitorSettings(raw string, normalized, incoming map[string]any, schema []SettingField) (string, error) {
	// The input may contain historic fields or JSON integers that cannot be
	// represented in float64. Do not decode those values through map[string]any.
	decoder := json.NewDecoder(strings.NewReader(raw))
	token, err := decoder.Token()
	if err != nil || token != json.Delim('{') {
		return "", fmt.Errorf("%w: retained monitor settings are not an object", ErrInvalidSettings)
	}
	fields := make(map[string]json.RawMessage)
	for decoder.More() {
		token, err := decoder.Token()
		if err != nil {
			return "", ErrInvalidSettings
		}
		key, ok := token.(string)
		if !ok {
			return "", ErrInvalidSettings
		}
		if _, exists := fields[key]; exists {
			return "", fmt.Errorf("%w: duplicate retained monitor setting", ErrInvalidSettings)
		}
		var value json.RawMessage
		if err := decoder.Decode(&value); err != nil {
			return "", ErrInvalidSettings
		}
		fields[key] = value
	}
	if token, err := decoder.Token(); err != nil || token != json.Delim('}') {
		return "", ErrInvalidSettings
	}
	if _, err := decoder.Token(); err != io.EOF {
		return "", ErrInvalidSettings
	}
	// A future schema may declare a previously stored key secret. Never
	// rewrite such a legacy value through the normal public-settings path.
	for key := range secretFieldSet(schema) {
		if _, exists := fields[key]; exists {
			return "", fmt.Errorf("%w: retained secret setting requires migration", ErrInvalidSettings)
		}
	}
	changed := false
	for key := range incoming {
		value, ok := normalized[key]
		if !ok {
			continue // secret updates use the existing separate secret path
		}
		bytes, err := json.Marshal(value)
		if err != nil {
			return "", err
		}
		fields[key] = bytes
		changed = true
	}
	// An empty or secret-only edit must not rewrite the historical document.
	if !changed {
		return raw, nil
	}
	result, err := json.Marshal(fields)
	return string(result), err
}
