// Pure, owner-local presentation helpers. Inputs are already trusted catalogs.
// This SDK does not parse, install, authorize or activate language resources.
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

export function messagePlaceholderNames(pattern: string): string[] | null {
  const tokens = [...pattern.matchAll(/\{([A-Za-z][A-Za-z0-9]*)\}/gu)].map(match => match[1]).sort();
  return /[{}]/u.test(pattern.replace(/\{[A-Za-z][A-Za-z0-9]*\}/gu, "")) ? null : tokens;
}

export function matchingMessagePlaceholders(reference: string, candidate: string): boolean {
  const expected = messagePlaceholderNames(reference);
  const actual = messagePlaceholderNames(candidate);
  return expected !== null && actual !== null && actual.length === expected.length && actual.every((name, i) => name === expected[i]);
}

// Substitute each placeholder once; user-provided values remain literal text.
export function formatMessagePattern(reference: string, candidate: string, values: Readonly<Record<string, string | number>>): string {
  const valid = matchingMessagePlaceholders(reference, candidate);
  return (valid ? candidate : reference).replace(/\{([A-Za-z][A-Za-z0-9]*)\}/gu, (_, name: string) => String(values[name]));
}
