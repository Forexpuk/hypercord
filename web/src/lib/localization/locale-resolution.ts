// Core policy over a verified locale inventory. Shared lookup lives in the SDK.
import { canonicalLocale, ENGLISH_LOCALE } from "@/module-sdk/localization";
export { canonicalLocale, ENGLISH_LOCALE, resolveMessage, type MessageCatalog } from "@/module-sdk/localization";

export interface LocaleResolution {
  readonly availableLocales: readonly string[];
  readonly serverDefault: string;
  // Null means follow the server default. A valid but unavailable explicit
  // preference remains present as dormant intent.
  readonly preference: string | null;
  readonly effectiveLocale: string;
  readonly showSelector: boolean;
  readonly preferenceUnavailable: boolean;
}

export function resolveLocale(
  verifiedCoreLocales: readonly string[],
  configuredDefault: unknown,
  savedPreference: unknown,
): LocaleResolution {
  // Admission rejects conflicting active packs; the resolver is defensive
  // when reading a stale list. It never makes a locale available from a
  // plugin catalog or a saved preference alone.
  const available = new Set<string>([ENGLISH_LOCALE]);
  for (const locale of verifiedCoreLocales) {
    const canonical = canonicalLocale(locale);
    if (canonical) available.add(canonical);
  }
  const defaultTag = canonicalLocale(configuredDefault);
  const preference = canonicalLocale(savedPreference);
  const serverDefault = defaultTag && available.has(defaultTag) ? defaultTag : ENGLISH_LOCALE;
  const preferenceUnavailable = preference !== null && !available.has(preference);
  return Object.freeze({
    availableLocales: Object.freeze([...available].sort()),
    serverDefault,
    preference,
    effectiveLocale: preference && available.has(preference) ? preference : serverDefault,
    showSelector: available.size > 1,
    preferenceUnavailable,
  });
}
