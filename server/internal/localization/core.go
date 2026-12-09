package localization

import (
	_ "embed"
	"encoding/json"
	"fmt"
)

// Generated from the canonical Web Core catalog. CI tests check exact parity.
//
//go:embed core-english.json
var coreEnglishJSON []byte

// Internal immutable reference; callers never receive the backing map.
var coreEnglish = loadCoreEnglish()

func loadCoreEnglish() map[string]string {
	var reference map[string]string
	if err := json.Unmarshal(coreEnglishJSON, &reference); err != nil {
		panic(fmt.Sprintf("invalid embedded Core catalog: %v", err))
	}
	verified, err := ValidateCatalog(coreEnglishJSON, reference, true)
	if err != nil {
		panic(fmt.Sprintf("invalid embedded Core catalog: %v", err))
	}
	return verified
}

// ValidateCoreCatalog validates an optional translation against the exact
// embedded English keys. It does not install or activate a language pack.
func ValidateCoreCatalog(data []byte) (map[string]string, error) {
	return ValidateCatalog(data, coreEnglish, false)
}
