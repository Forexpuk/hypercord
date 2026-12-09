package localization

import (
	"encoding/json"
	"os"
	"strconv"
	"strings"
	"testing"
)

func TestSharedCatalogValidation(t *testing.T) {
	data, err := os.ReadFile("testdata/catalog_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		English map[string]string `json:"english"`
		Cases   []struct {
			Name, Body      string
			Valid, Complete bool
		} `json:"cases"`
	}
	if err := json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, tc := range fixture.Cases {
		t.Run(tc.Name, func(t *testing.T) {
			catalog, err := ValidateCatalog([]byte(tc.Body), fixture.English, tc.Complete)
			if (err == nil) != tc.Valid || (!tc.Valid && catalog != nil) {
				t.Fatalf("valid=%v, error=%v", tc.Valid, err)
			}
			if tc.Valid {
				var want map[string]string
				if err := json.Unmarshal([]byte(tc.Body), &want); err != nil {
					t.Fatal(err)
				}
				for k, v := range want {
					if catalog[k] != v {
						t.Fatal("literal translation changed")
					}
				}
			}
		})
	}
}
func TestCatalogBounds(t *testing.T) {
	english := map[string]string{"demo.label": "Open"}
	for _, tc := range []struct {
		name  string
		body  []byte
		valid bool
	}{
		{"invalid UTF8", []byte{0xff}, false},
		{"too many bytes", []byte(strings.Repeat(" ", MaxCatalogBytes+1)), false},
		{"message at byte limit", []byte(`{"demo.label":"` + strings.Repeat("a", MaxMessageBytes) + `"}`), true},
		{"message over byte limit", []byte(`{"demo.label":"` + strings.Repeat("a", MaxMessageBytes+1) + `"}`), false},
		{"multibyte over limit", []byte(`{"demo.label":"` + strings.Repeat("界", MaxMessageBytes/3+1) + `"}`), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ValidateCatalog(tc.body, english, false)
			if (err == nil) != tc.valid || (!tc.valid && got != nil) {
				t.Fatalf("valid=%v error=%v", tc.valid, err)
			}
		})
	}
}

func TestCoreReference(t *testing.T) {
	if len(coreEnglish) == 0 {
		t.Fatal("empty embedded reference")
	}
	if _, err := ValidateCatalog(coreEnglishJSON, coreEnglish, true); err != nil {
		t.Fatal(err)
	}
	out, err := ValidateCoreCatalog([]byte(`{"workspace.rail.home":"ホーム"}`))
	if err != nil || out["workspace.rail.home"] != "ホーム" {
		t.Fatalf("partial Core catalog: %v", err)
	}
	if _, err := ValidateCoreCatalog([]byte(`{"unknown.key":"x"}`)); err == nil {
		t.Fatal("accepted unknown Core key")
	}
}

func TestExactLimits(t *testing.T) {
	input := `{"demo.label":"Open"}`
	schema := map[string]string{"demo.label": "Open"}
	if _, err := ValidateCatalog([]byte(input+strings.Repeat(" ", MaxCatalogBytes-len(input))), schema, true); err != nil {
		t.Fatal(err)
	}
	for _, n := range []int{MaxKeyBytes, MaxKeyBytes + 1} {
		key := "demo." + strings.Repeat("a", n-5)
		data, _ := json.Marshal(map[string]string{key: "x"})
		if _, err := ValidateCatalog(data, map[string]string{key: "x"}, true); (err == nil) != (n == MaxKeyBytes) {
			t.Fatalf("key length %d: %v", n, err)
		}
	}
	entries := make(map[string]string)
	for i := 0; i < MaxCatalogEntries; i++ {
		entries["demo.k"+strconv.Itoa(i)] = "x"
	}
	data, _ := json.Marshal(entries)
	if _, err := ValidateCatalog(data, entries, true); err != nil {
		t.Fatal(err)
	}
	entries["demo.extra"] = "x"
	data, _ = json.Marshal(entries)
	if _, err := ValidateCatalog(data, entries, false); err == nil {
		t.Fatal("accepted too many entries")
	}
}
