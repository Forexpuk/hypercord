package localization

import (
	"regexp"
	"sort"
	"strings"

	"golang.org/x/text/language"
)

// EnglishLocale is the embedded, immutable fallback locale for Core and modules.
const EnglishLocale = "en"

// supportedLocaleShape matches the restricted v1 BCP 47 grammar shared with the Web client:
// language (2-3 or 5-8 ASCII letters), optional 4-letter script, optional 2-letter or 3-digit region.
// Variants, extensions and private-use subtags are rejected in v1.
var supportedLocaleShape = regexp.MustCompile(`^(?:[A-Za-z]{2,3}|[A-Za-z]{5,8})(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|[0-9]{3}))?$`)

// CanonicalLocale validates and canonicalizes a restricted v1 BCP 47 locale tag.
// It returns ("", false) for empty, overlong, malformed or unsupported tags.
func CanonicalLocale(raw string) (string, bool) {
	if len(raw) == 0 || len(raw) > 32 || !supportedLocaleShape.MatchString(raw) {
		return "", false
	}
	tag, err := language.Parse(raw)
	if err == nil {
		canonical := tag.String()
		if supportedLocaleShape.MatchString(canonical) {
			return canonical, true
		}
	}

	// x/text reports ValueError for well-formed but unregistered subtags.
	// Intl.getCanonicalLocales accepts those tags, so preserve the previous
	// casing-only normalization in that case to keep both runtimes aligned.
	parts := strings.Split(raw, "-")
	parts[0] = strings.ToLower(parts[0])
	for i := 1; i < len(parts); i++ {
		if len(parts[i]) == 4 {
			parts[i] = strings.ToUpper(parts[i][:1]) + strings.ToLower(parts[i][1:])
		} else {
			parts[i] = strings.ToUpper(parts[i])
		}
	}
	return strings.Join(parts, "-"), true
}

// LocaleResolution describes the effective Core locale resolved from a verified
// Core inventory, server default and user preference.
type LocaleResolution struct {
	AvailableLocales      []string `json:"available_locales"`
	ServerDefault         string   `json:"server_default"`
	Preference            string   `json:"preference,omitempty"`
	EffectiveLocale       string   `json:"effective_locale"`
	ShowSelector          bool     `json:"show_selector"`
	PreferenceUnavailable bool     `json:"preference_unavailable"`
}

// ResolveLocale resolves the effective Core locale using exact canonical matching.
// An empty savedPreference means "follow server default".
func ResolveLocale(verifiedCoreLocales []string, configuredDefault, savedPreference string) LocaleResolution {
	availableSet := map[string]struct{}{
		EnglishLocale: {},
	}
	for _, loc := range verifiedCoreLocales {
		if canonical, ok := CanonicalLocale(loc); ok {
			availableSet[canonical] = struct{}{}
		}
	}

	available := make([]string, 0, len(availableSet))
	for loc := range availableSet {
		available = append(available, loc)
	}
	sort.Strings(available)

	serverDefault := EnglishLocale
	if def, ok := CanonicalLocale(configuredDefault); ok {
		if _, exists := availableSet[def]; exists {
			serverDefault = def
		}
	}

	pref, hasPref := CanonicalLocale(savedPreference)
	prefUnavailable := false
	effective := serverDefault
	if hasPref {
		if _, exists := availableSet[pref]; exists {
			effective = pref
		} else {
			prefUnavailable = true
		}
	}

	return LocaleResolution{
		AvailableLocales:      available,
		ServerDefault:         serverDefault,
		Preference:            pref,
		EffectiveLocale:       effective,
		ShowSelector:          len(available) > 1,
		PreferenceUnavailable: prefUnavailable,
	}
}
