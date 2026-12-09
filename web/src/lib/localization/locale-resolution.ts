// Initial pure localization contract. Only verified, compatible Core locale
// inventories may be supplied by the future catalog admission/delivery layer.
// No language-pack loading, persistence or UI activation occurs here.
export const ENGLISH_LOCALE = "en";

// Initial candidate grammar: language, optional script and region. No
// variants, extensions, private-use tags, paths or locale negotiation.
const supportedShape = /^(?:[A-Za-z]{2,3}|[A-Za-z]{5,8})(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|[0-9]{3}))?$/;

export function canonicalLocale(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 32 || !supportedShape.test(value)) return null;
  try {
    const [canonical] = Intl.getCanonicalLocales(value);
    return canonical && supportedShape.test(canonical) ? canonical : null;
  } catch {
    return null;
  }
}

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

export type MessageCatalog = Readonly<Record<string, string>>;

// Callers supply only one owner's already validated catalogs. This helper
// does not parse a pack, verify provenance, validate placeholders or perform
// formatting; it must not be used as a package admission check.
export function resolveMessage(
  key: string,
  english: MessageCatalog,
  optionalCatalogs: Readonly<Record<string, MessageCatalog>>,
  effectiveLocale: string,
): string {
  const has = (obj: object, field: string) => Object.prototype.hasOwnProperty.call(obj, field);
  const englishValue = has(english, key) ? english[key] : undefined;
  if (typeof englishValue !== "string" || englishValue.trim() === "") {
    throw new Error("Missing required English message");
  }
  const locale = canonicalLocale(effectiveLocale);
  const catalog = locale && locale !== ENGLISH_LOCALE && has(optionalCatalogs, locale)
    ? optionalCatalogs[locale] : undefined;
  const translated = catalog && has(catalog, key) ? catalog[key] : undefined;
  return typeof translated === "string" && translated.trim() !== "" ? translated : englishValue;
}
