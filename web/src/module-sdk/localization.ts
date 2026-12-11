// Standalone Plugin SDK localization contract (LOC-06).
// Zero Core or feature-module imports: modules own their own catalogs,
// must provide a complete English ("en") baseline, and cannot override
// Core or another module's namespace.

export const MODULE_ENGLISH_LOCALE = "en";
export const MAX_MODULE_CATALOG_KEYS = 1000;
export const MAX_MODULE_VALUE_LENGTH = 2048;

const BCP47_SHAPE = /^(?:[A-Za-z]{2,3}|[A-Za-z]{5,8})(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|[0-9]{3}))?$/;
const KEY_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PLACEHOLDER_RE = /\{([A-Za-z][A-Za-z0-9]*)\}/gu;
const UNSAFE_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

export interface ModuleCatalogBundle {
  readonly en: Readonly<Record<string, string>>;
  readonly locales?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface ValidatedModuleCatalog<K extends string = string> {
  readonly moduleId: string;
  readonly en: Readonly<Record<K, string>>;
  readonly locales: Readonly<Record<string, Readonly<Partial<Record<K, string>>>>>;
}

export type ScopedModuleTranslator<K extends string = string> = {
  readonly moduleId: string;
  readonly locale: string;
  t(key: K): string;
  format(key: K, params: Readonly<Record<string, string | number>>): string;
};

export function canonicalModuleLocale(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 32 || !BCP47_SHAPE.test(raw)) {
    return null;
  }
  try {
    // Match Core's Intl-based canonicalization, including deprecated BCP 47
    // aliases (for example, "iw" -> "he") before catalog keys are stored.
    const [canonical] = Intl.getCanonicalLocales(raw);
    return canonical && BCP47_SHAPE.test(canonical) ? canonical : null;
  } catch {
    return null;
  }
}

function extractPlaceholders(pattern: string): string[] | null {
  const stripped = pattern.replace(PLACEHOLDER_RE, "");
  if (/[{}]/u.test(stripped)) return null;
  return [...pattern.matchAll(PLACEHOLDER_RE)].map((m) => m[1]).sort();
}

function samePlaceholders(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// Keep this list aligned with the top-level namespaces in Core's message catalog.
// Module translators are scoped, but rejecting Core-owned namespaces makes the
// package contract explicit and prevents accidental namespace shadowing.
const RESERVED_CORE_NAMESPACES = new Set([
  "app", "auth", "call", "chat", "core", "dialogs", "emojiPicker", "layout",
  "markdown", "mediaPlayer", "monitor", "p2p", "palette", "preview", "registry",
  "settings", "transfer", "units", "widget", "workspace", "ws",
]);

function isForbiddenCrossNamespaceKey(key: string): boolean {
  const separator = key.indexOf(".");
  return separator > 0 && RESERVED_CORE_NAMESPACES.has(key.slice(0, separator));
}

function validateMessageValue(key: string, value: unknown): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Module catalog message "${key}" must be a non-empty string`);
  }
  // Match Go's utf8.RuneCountInString limit: count Unicode code points,
  // not UTF-16 code units, so astral characters have the same size cross-runtime.
  if ([...value].length > MAX_MODULE_VALUE_LENGTH) {
    throw new Error(`Module catalog message "${key}" exceeds maximum length`);
  }
  if (UNSAFE_CHAR_RE.test(value)) {
    throw new Error(`Module catalog message "${key}" contains disallowed control or bidi character`);
  }
  return value;
}

/**
 * Validates a module-owned localization catalog bundle:
 * - Mandatory non-empty complete English ("en") catalog.
 * - Rejects Core/cross-namespace keys, duplicate canonical locales, unknown optional keys,
 *   placeholder mismatches, empty values, and control/bidi injection.
 */
export function validateModuleCatalogBundle<K extends string = string>(
  moduleId: string,
  bundle: unknown,
): ValidatedModuleCatalog<K> {
  if (!moduleId || typeof moduleId !== "string" || moduleId.trim() === "") {
    throw new Error("moduleId is required");
  }
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new Error("Module catalog bundle must be an object");
  }
  const rawBundle = bundle as { en?: unknown; locales?: unknown };
  if (!rawBundle.en || typeof rawBundle.en !== "object" || Array.isArray(rawBundle.en)) {
    throw new Error(`Module "${moduleId}" is missing mandatory English ("en") catalog`);
  }

  const enEntries = Object.entries(rawBundle.en as Record<string, unknown>);
  if (enEntries.length === 0) {
    throw new Error(`Module "${moduleId}" English ("en") catalog must not be empty`);
  }
  if (enEntries.length > MAX_MODULE_CATALOG_KEYS) {
    throw new Error(`Module "${moduleId}" catalog exceeds maximum of ${MAX_MODULE_CATALOG_KEYS} keys`);
  }

  const cleanEn: Record<string, string> = Object.create(null) as Record<string, string>;
  const enPlaceholders = new Map<string, string[]>();

  for (const [k, v] of enEntries) {
    if (!KEY_SHAPE.test(k)) {
      throw new Error(`Module "${moduleId}" has invalid catalog key "${k}"`);
    }
    if (isForbiddenCrossNamespaceKey(k)) {
      throw new Error(`Module "${moduleId}" cannot declare reserved Core namespace key "${k}"`);
    }
    const val = validateMessageValue(k, v);
    const ph = extractPlaceholders(val);
    if (ph === null) {
      throw new Error(`Module "${moduleId}" has invalid placeholder syntax in en["${k}"]`);
    }
    cleanEn[k] = val;
    enPlaceholders.set(k, ph);
  }

  const cleanLocales: Record<string, Readonly<Record<string, string>>> = Object.create(null) as Record<string, Readonly<Record<string, string>>>;
  if (rawBundle.locales !== undefined) {
    if (!rawBundle.locales || typeof rawBundle.locales !== "object" || Array.isArray(rawBundle.locales)) {
      throw new Error(`Module "${moduleId}" locales field must be an object`);
    }
    for (const [rawLoc, rawCatalog] of Object.entries(rawBundle.locales as Record<string, unknown>)) {
      const canonical = canonicalModuleLocale(rawLoc);
      if (!canonical || canonical === MODULE_ENGLISH_LOCALE) {
        throw new Error(`Module "${moduleId}" has invalid optional locale "${rawLoc}"`);
      }
      if (Object.prototype.hasOwnProperty.call(cleanLocales, canonical)) {
        throw new Error(`Module "${moduleId}" has duplicate canonical locale "${canonical}"`);
      }
      if (!rawCatalog || typeof rawCatalog !== "object" || Array.isArray(rawCatalog)) {
        throw new Error(`Module "${moduleId}" locale "${canonical}" catalog must be an object`);
      }
      const cleanLocMap: Record<string, string> = Object.create(null) as Record<string, string>;
      for (const [k, v] of Object.entries(rawCatalog as Record<string, unknown>)) {
        if (!Object.prototype.hasOwnProperty.call(cleanEn, k)) {
          throw new Error(`Module "${moduleId}" locale "${canonical}" contains unknown key "${k}"`);
        }
        const val = validateMessageValue(k, v);
        const ph = extractPlaceholders(val);
        const expectedPh = enPlaceholders.get(k);
        if (ph === null || !expectedPh || !samePlaceholders(expectedPh, ph)) {
          throw new Error(`Module "${moduleId}" locale "${canonical}" has placeholder mismatch for "${k}"`);
        }
        cleanLocMap[k] = val;
      }
      cleanLocales[canonical] = Object.freeze(cleanLocMap);
    }
  }

  return Object.freeze({
    moduleId,
    en: Object.freeze(cleanEn) as Readonly<Record<K, string>>,
    locales: Object.freeze(cleanLocales) as Readonly<Record<string, Readonly<Partial<Record<K, string>>>>>,
  });
}

/**
 * Creates a strictly scoped per-module translator.
 * Resolves exact canonical locale per key, falling back only to that same
 * module's mandatory embedded English catalog.
 */
export function createScopedModuleTranslator<K extends string = string>(
  catalog: ValidatedModuleCatalog<K>,
  effectiveLocale: string,
): ScopedModuleTranslator<K> {
  const canonical = canonicalModuleLocale(effectiveLocale) ?? MODULE_ENGLISH_LOCALE;
  const activeMap =
    canonical !== MODULE_ENGLISH_LOCALE && Object.prototype.hasOwnProperty.call(catalog.locales, canonical)
      ? catalog.locales[canonical]
      : undefined;

  const t = (key: K): string => {
    const translated = activeMap && Object.prototype.hasOwnProperty.call(activeMap, key)
      ? activeMap[key]
      : undefined;
    if (typeof translated === "string" && translated.trim() !== "") {
      return translated;
    }
    if (!Object.prototype.hasOwnProperty.call(catalog.en, key)) {
      throw new Error(`Unknown key "${key}" for module "${catalog.moduleId}"`);
    }
    return catalog.en[key];
  };

  const format = (key: K, params: Readonly<Record<string, string | number>>): string => {
    const template = t(key);
    return template.replace(PLACEHOLDER_RE, (_, name: string) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : `{${name}}`,
    );
  };

  return Object.freeze({
    moduleId: catalog.moduleId,
    locale: activeMap ? canonical : MODULE_ENGLISH_LOCALE,
    t,
    format,
  });
}
