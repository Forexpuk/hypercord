package localization

import (
	_ "embed"
	"encoding/json"
	"fmt"
)

//go:embed core_reference_en.json
var embeddedCoreReferenceJSON []byte

var (
	coreEnglishReferenceMap   map[string]string
	coreEnglishReferenceCount int
)

func init() {
	var payload struct {
		CoreSchemaVersion int               `json:"core_schema_version"`
		Messages          map[string]string `json:"messages"`
	}
	if err := json.Unmarshal(embeddedCoreReferenceJSON, &payload); err != nil {
		panic(fmt.Sprintf("localization: invalid embedded core_reference_en.json: %v", err))
	}
	if payload.CoreSchemaVersion != PackSchemaVersion {
		panic(fmt.Sprintf("localization: embedded core_reference_en.json schema version %d != %d", payload.CoreSchemaVersion, PackSchemaVersion))
	}
	if len(payload.Messages) == 0 {
		panic("localization: embedded core_reference_en.json has empty messages")
	}
	for k, v := range payload.Messages {
		if k == "" || !messageKeyShape.MatchString(k) || v == "" {
			panic(fmt.Sprintf("localization: invalid embedded Core reference entry %q", k))
		}
	}
	coreEnglishReferenceMap = payload.Messages
	coreEnglishReferenceCount = len(payload.Messages)
}

// CoreEnglishReference returns a defensive copy of the authoritative embedded
// Core English message catalog used to reject unknown keys and verify
// placeholder parity when admitting language packs.
func CoreEnglishReference() map[string]string {
	out := make(map[string]string, len(coreEnglishReferenceMap))
	for k, v := range coreEnglishReferenceMap {
		out[k] = v
	}
	return out
}

// CoreEnglishReferenceCount returns the total number of keys in the
// authoritative Core English reference catalog.
func CoreEnglishReferenceCount() int {
	return coreEnglishReferenceCount
}
