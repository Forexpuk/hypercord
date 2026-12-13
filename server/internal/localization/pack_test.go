package localization

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCanonicalLocaleAppliesBCP47Aliases(t *testing.T) {
	tests := map[string]string{
		"iw":    "he",
		"sh":    "sr-Latn",
		"en-UK": "en-GB",
	}
	for input, want := range tests {
		got, ok := CanonicalLocale(input)
		if !ok {
			t.Fatalf("CanonicalLocale(%q) rejected a valid BCP 47 alias", input)
		}
		if got != want {
			t.Errorf("CanonicalLocale(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestCanonicalLocale(t *testing.T) {
	valid := map[string]string{
		"en":           "en",
		"EN":           "en",
		"ja":           "ja",
		"ru":           "ru",
		"pt-br":        "pt-BR",
		"zh-hant-tw":   "zh-Hant-TW",
		"es-419":       "es-419",
		"sr-latn-rs":   "sr-Latn-RS",
		"ast":          "ast",
		"ast-es":       "ast-ES",
		"qaa-latn-001": "qaa-Latn-001",
	}
	for input, want := range valid {
		got, ok := CanonicalLocale(input)
		if !ok || got != want {
			t.Errorf("CanonicalLocale(%q) = (%q, %v), want (%q, true)", input, got, ok, want)
		}
	}

	invalid := []string{
		"",
		"e",
		"123",
		"en_US",
		"en-US-u-ca-gregory",
		"en-x-private",
		"../en",
		"en/us",
		"en-1234",
		"abcd",
		"zh-Hans-CN-variant",
		strings.Repeat("a", 33),
	}
	for _, input := range invalid {
		if got, ok := CanonicalLocale(input); ok {
			t.Errorf("CanonicalLocale(%q) = (%q, true), want (_, false)", input, got)
		}
	}
}

func TestResolveLocaleMatrix(t *testing.T) {
	tests := []struct {
		name         string
		installed    []string
		serverDef    string
		userPref     string
		wantEff      string
		wantDef      string
		wantSelector bool
		wantUnavail  bool
	}{
		{
			name:         "zero packs defaults to en without selector",
			installed:    nil,
			serverDef:    "en",
			userPref:     "",
			wantEff:      "en",
			wantDef:      "en",
			wantSelector: false,
			wantUnavail:  false,
		},
		{
			name:         "follower uses installed server default",
			installed:    []string{"ja"},
			serverDef:    "ja",
			userPref:     "",
			wantEff:      "ja",
			wantDef:      "ja",
			wantSelector: true,
			wantUnavail:  false,
		},
		{
			name:         "explicit en overrides non-English server default",
			installed:    []string{"ja"},
			serverDef:    "ja",
			userPref:     "en",
			wantEff:      "en",
			wantDef:      "ja",
			wantSelector: true,
			wantUnavail:  false,
		},
		{
			name:         "explicit installed locale overrides en server default",
			installed:    []string{"JA"},
			serverDef:    "en",
			userPref:     "ja",
			wantEff:      "ja",
			wantDef:      "en",
			wantSelector: true,
			wantUnavail:  false,
		},
		{
			name:         "unavailable preference preserves dormant intent and falls back to server default",
			installed:    []string{"fr"},
			serverDef:    "fr",
			userPref:     "ja",
			wantEff:      "fr",
			wantDef:      "fr",
			wantSelector: true,
			wantUnavail:  true,
		},
		{
			name:         "unavailable server default falls back to en",
			installed:    nil,
			serverDef:    "ja",
			userPref:     "ja",
			wantEff:      "en",
			wantDef:      "en",
			wantSelector: false,
			wantUnavail:  true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			res := ResolveLocale(tc.installed, tc.serverDef, tc.userPref)
			if res.EffectiveLocale != tc.wantEff {
				t.Errorf("EffectiveLocale = %q, want %q", res.EffectiveLocale, tc.wantEff)
			}
			if res.ServerDefault != tc.wantDef {
				t.Errorf("ServerDefault = %q, want %q", res.ServerDefault, tc.wantDef)
			}
			if res.ShowSelector != tc.wantSelector {
				t.Errorf("ShowSelector = %v, want %v", res.ShowSelector, tc.wantSelector)
			}
			if res.PreferenceUnavailable != tc.wantUnavail {
				t.Errorf("PreferenceUnavailable = %v, want %v", res.PreferenceUnavailable, tc.wantUnavail)
			}
		})
	}
}

func TestParseAndValidatePackSuccessAndDigestDeterminism(t *testing.T) {
	ref := map[string]string{
		"settings.title":   "Settings",
		"dialogs.greeting": "Hello, {name} ({count})",
		"emoji.title":      "Emoji",
	}
	rawA := []byte(`{
		"schema_version": 1,
		"package_id": "community.ja-core",
		"version": "1.0.0",
		"locale": "JA",
		"display_name": "日本語",
		"direction": "ltr",
		"core_schema_version": 1,
		"local_origin": true,
		"messages": {
			"dialogs.greeting": "{count}件: こんにちは、{name}",
			"settings.title": "設定",
			"emoji.title": "\uD83D\uDE00"
		}
	}`)
	rawB := []byte(`{
		"messages": {
			"settings.title": "設定",
			"dialogs.greeting": "{count}件: こんにちは、{name}",
			"emoji.title": "\uD83D\uDE00"
		},
		"local_origin": true,
		"core_schema_version": 1,
		"direction": "ltr",
		"display_name": "日本語",
		"locale": "ja",
		"version": "1.0.0",
		"package_id": "community.ja-core",
		"schema_version": 1
	}`)

	packA, err := ParseAndValidatePack(rawA, ref, 1)
	if err != nil {
		t.Fatalf("ParseAndValidatePack(rawA) failed: %v", err)
	}
	packB, err := ParseAndValidatePack(rawB, ref, 1)
	if err != nil {
		t.Fatalf("ParseAndValidatePack(rawB) failed: %v", err)
	}
	if packA.Metadata().Locale != "ja" {
		t.Fatalf("expected canonical locale ja, got %q", packA.Metadata().Locale)
	}
	if packA.ContentDigest() != packB.ContentDigest() {
		t.Fatalf("expected deterministic canonical digest, got %s vs %s", packA.ContentDigest(), packB.ContentDigest())
	}
	if packA.TranslatedKeys() != 3 || packA.ReferenceKeys() != 3 {
		t.Fatalf("unexpected coverage: %d/%d", packA.TranslatedKeys(), packA.ReferenceKeys())
	}
	// Mutating accessor results must never change the validated representation
	// or make the stored digest disagree with the canonical bytes.
	originalCanonical := packA.CanonicalJSON()
	originalDigest := packA.ContentDigest()
	messageCopy := packA.Messages()
	messageCopy["settings.title"] = "tampered"
	canonicalCopy := packA.CanonicalJSON()
	canonicalCopy[0] ^= 0xff
	metadataCopy := packA.Metadata()
	metadataCopy.Locale = "fr"
	if got := packA.Messages()["settings.title"]; got != "設定" {
		t.Fatalf("message accessor exposed mutable backing map: %q", got)
	}
	if got := packA.Metadata().Locale; got != "ja" {
		t.Fatalf("metadata accessor exposed internal state: %q", got)
	}
	if got := packA.CanonicalJSON(); !bytes.Equal(got, originalCanonical) {
		t.Fatal("canonical JSON accessor exposed mutable backing bytes")
	}
	if got := sha256.Sum256(packA.CanonicalJSON()); hex.EncodeToString(got[:]) != originalDigest {
		t.Fatal("canonical JSON no longer matches the validated content digest")
	}
}

// Exercise byte-size parity using ordinary catalog data and an existing BCP 47 alias.
func TestCanonicalPackByteLimit(t *testing.T) {
	doc := PackDocument{SchemaVersion: 1, PackageID: "community.example", Version: "1.0.0", Locale: "sr-Latn", DisplayName: "Srpski", Direction: "ltr", CoreSchemaVersion: 1, LocalOrigin: true, Messages: map[string]string{}}
	for i := 0; i < 512; i++ {
		doc.Messages[fmt.Sprintf("example.entry.%03d", i)] = "Primer prevoda."
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	remaining := MaxPackBytes - len(raw)
	for i := 0; i < 512 && remaining > 0; i++ {
		key := fmt.Sprintf("example.entry.%03d", i)
		n := min(remaining, 1000)
		doc.Messages[key] += strings.Repeat("a", n)
		remaining -= n
	}
	if remaining != 0 {
		t.Fatal("could not construct exact-size fixture")
	}
	for _, extra := range []int{0, 1} {
		t.Run(fmt.Sprintf("extra_%d", extra), func(t *testing.T) {
			doc.Locale = "sr-Latn"
			if extra == 1 {
				doc.Messages["example.entry.511"] += "a"
			}
			canonical, err := json.Marshal(doc)
			if err != nil || len(canonical) != MaxPackBytes+extra {
				t.Fatalf("fixture canonical length %d: %v", len(canonical), err)
			}
			doc.Locale = "sh"
			raw, err := json.Marshal(doc)
			if err != nil || len(raw) > MaxPackBytes {
				t.Fatalf("fixture raw length %d: %v", len(raw), err)
			}
			pack, err := ParseAndValidatePack(raw, nil, PackSchemaVersion)
			if extra == 0 {
				if err != nil || !bytes.Equal(pack.CanonicalJSON(), canonical) {
					t.Fatalf("exact-limit catalog rejected or changed: %v", err)
				}
			} else if err == nil || !strings.Contains(err.Error(), "canonical") {
				t.Fatalf("expected canonical-size rejection, got %v", err)
			}
		})
	}
}

func TestParseAndValidatePackRejections(t *testing.T) {
	ref := map[string]string{
		"settings.title":   "Settings",
		"dialogs.greeting": "Hello, {name}",
	}

	cases := []struct {
		name string
		raw  []byte
	}{
		{
			name: "empty payload",
			raw:  nil,
		},
		{
			name: "oversize payload",
			raw:  bytes.Repeat([]byte(" "), MaxPackBytes+1),
		},
		{
			name: "UTF-8 BOM rejected",
			raw:  append([]byte{0xEF, 0xBB, 0xBF}, []byte(`{"schema_version":1}`)...),
		},
		{
			name: "invalid UTF-8 rejected",
			raw:  []byte{0x7B, 0xFF, 0x7D},
		},
		{
			name: "unpaired high UTF-16 surrogate rejected",
			raw:  []byte(`{"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja","display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,"messages":{"settings.title":"\uD800"}}`),
		},
		{
			name: "unpaired low UTF-16 surrogate rejected",
			raw:  []byte(`{"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja","display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,"messages":{"settings.title":"\uDC00"}}`),
		},
		{
			name: "duplicate top-level key",
			raw:  []byte(`{"schema_version":1,"schema_version":1}`),
		},
		{
			name: "duplicate message key",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja",
				"display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,
				"messages":{"settings.title":"A","settings.title":"B"}
			}`),
		},
		{
			name: "unknown top-level field",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja",
				"display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,
				"extra":true,"messages":{"settings.title":"設定"}
			}`),
		},
		{
			name: "cannot override embedded English",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.en","version":"1.0.0","locale":"en",
				"display_name":"English","direction":"ltr","core_schema_version":1,"local_origin":true,
				"messages":{"settings.title":"Settings"}
			}`),
		},
		{
			name: "unknown message key rejected against reference",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja",
				"display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,
				"messages":{"unknown.key":"X"}
			}`),
		},
		{
			name: "placeholder mismatch rejected",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja",
				"display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,
				"messages":{"dialogs.greeting":"こんにちは、{other}"}
			}`),
		},
		{
			name: "stray brace rejected",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja",
				"display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,
				"messages":{"settings.title":"設定 {broken"}
			}`),
		},
		{
			name: "whitespace-only message rejected",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja",
				"display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,
				"messages":{"settings.title":"   \t\n  "}
			}`),
		},
		{
			name: "bidi override injection rejected",
			raw:  []byte("{\"schema_version\":1,\"package_id\":\"community.ja\",\"version\":\"1.0.0\",\"locale\":\"ja\",\"display_name\":\"\u202Eevil\",\"direction\":\"ltr\",\"core_schema_version\":1,\"local_origin\":true,\"messages\":{\"settings.title\":\"設定\"}}"),
		},
		{
			name: "invalid direction rejected",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ar","version":"1.0.0","locale":"ar",
				"display_name":"العربية","direction":"auto","core_schema_version":1,"local_origin":true,
				"messages":{"settings.title":"الإعدادات"}
			}`),
		},
		{
			name: "local_origin with external publisher rejected",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja",
				"display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,
				"publisher":"ext.org","messages":{"settings.title":"設定"}
			}`),
		},
		{
			name: "incompatible core_schema_version rejected",
			raw: []byte(`{
				"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja",
				"display_name":"日本語","direction":"ltr","core_schema_version":2,"local_origin":true,
				"messages":{"settings.title":"設定"}
			}`),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ParseAndValidatePack(tc.raw, ref, 1); err == nil {
				t.Fatalf("expected ParseAndValidatePack to reject %s, but it succeeded", tc.name)
			}
		})
	}
}

func TestSharedCrossRuntimeCanonicalPackVectors(t *testing.T) {
	const localizationRoot = "../../../web/scripts/localization"
	manifestPath := filepath.Join(localizationRoot, "testdata", "cross-runtime-vectors.json")
	manifestBytes, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatalf("read shared vector manifest: %v", err)
	}
	var manifest struct {
		Vectors []struct {
			Name   string `json:"name"`
			File   string `json:"file"`
			Locale string `json:"locale"`
			Digest string `json:"digest"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(manifestBytes, &manifest); err != nil {
		t.Fatalf("decode shared vector manifest: %v", err)
	}
	if len(manifest.Vectors) < 2 {
		t.Fatalf("expected at least two shared cross-runtime vectors, got %d", len(manifest.Vectors))
	}
	for _, vector := range manifest.Vectors {
		t.Run(vector.Name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join(localizationRoot, vector.File))
			if err != nil {
				t.Fatalf("read pack vector %q: %v", vector.File, err)
			}
			pack, err := ParseAndValidatePack(raw, nil, PackSchemaVersion)
			if err != nil {
				t.Fatalf("ParseAndValidatePack: %v", err)
			}
			if pack.Metadata().Locale != vector.Locale {
				t.Fatalf("canonical locale = %q, want %q", pack.Metadata().Locale, vector.Locale)
			}
			if pack.ContentDigest() != vector.Digest {
				t.Fatalf("canonical digest = %q, want %q", pack.ContentDigest(), vector.Digest)
			}
		})
	}
}
func TestRejectsNonASCIIMetadataEdgeWhitespace(t *testing.T) {
	cases := []struct {
		name string
		raw  string
	}{
		{
			name: "display name with leading BOM",
			raw:  `{"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja","display_name":"\uFEFF日本語","direction":"ltr","core_schema_version":1,"local_origin":true,"messages":{"settings.title":"設定"}}`,
		},
		{
			name: "publisher with leading BOM",
			raw:  `{"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja","display_name":"日本語","direction":"ltr","core_schema_version":1,"publisher":"\uFEFFExample","messages":{"settings.title":"設定"}}`,
		},
		{
			name: "publisher with leading NEL",
			raw:  `{"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja","display_name":"日本語","direction":"ltr","core_schema_version":1,"publisher":"\u0085Example","messages":{"settings.title":"設定"}}`,
		},
		{
			name: "message containing only BOM whitespace",
			raw:  `{"schema_version":1,"package_id":"community.ja","version":"1.0.0","locale":"ja","display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,"messages":{"settings.title":"\uFEFF"}}`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ParseAndValidatePack([]byte(tc.raw), nil, PackSchemaVersion); err == nil {
				t.Fatalf("expected non-ASCII edge whitespace to be rejected")
			}
		})
	}
}
