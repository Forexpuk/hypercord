#!/usr/bin/env node
/**
 * Standalone validator CLI and library for HyperCord v1 data-only language packs.
 * Matches server/internal/localization/pack.go admission rules.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACK_SCHEMA_VERSION = 1;
export const CORE_SCHEMA_VERSION = 1;
export const MAX_PACK_BYTES = 512 * 1024;
export const MAX_MESSAGE_COUNT = 5000;
export const MAX_MESSAGE_KEY_LEN = 128;
export const MAX_MESSAGE_VALUE_RUNES = 2048;
export const MAX_DISPLAY_NAME_RUNES = 64;
export const MAX_PACKAGE_ID_LEN = 96;
export const MAX_PUBLISHER_RUNES = 128;

const SUPPORTED_LOCALE_SHAPE =
  /^(?:[A-Za-z]{2,3}|[A-Za-z]{5,8})(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|[0-9]{3}))?$/;
const PACKAGE_ID_SHAPE = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const SEMVER_SHAPE = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
const MESSAGE_KEY_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PLACEHOLDER_SHAPE = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

const ALLOWED_TOP_LEVEL_KEYS = new Set([
  "schema_version",
  "package_id",
  "version",
  "locale",
  "display_name",
  "direction",
  "core_schema_version",
  "publisher",
  "local_origin",
  "messages",
]);

export function canonicalLocale(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 32 || !SUPPORTED_LOCALE_SHAPE.test(raw)) {
    return null;
  }
  try {
    const [canonical] = Intl.getCanonicalLocales(raw);
    return canonical && SUPPORTED_LOCALE_SHAPE.test(canonical) ? canonical : null;
  } catch {
    return null;
  }
}

function isBidiOrControlCodePoint(cp, allowNewlineTab) {
  if (allowNewlineTab && (cp === 0x0a || cp === 0x09)) return false;
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return true;
  if (
    (cp >= 0x202a && cp <= 0x202e) ||
    (cp >= 0x2066 && cp <= 0x2069) ||
    cp === 0x061c ||
    cp === 0x200e ||
    cp === 0x200f
  ) {
    return true;
  }
  return false;
}

function hasUnpairedSurrogate(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}
function trimASCIIWhitespace(value) {
  return value.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/gu, "");
}
function isCrossRuntimeWhitespace(codePoint) {
  return (codePoint >= 0x09 && codePoint <= 0x0d) || codePoint === 0x20 ||
    codePoint === 0x85 || codePoint === 0xa0 || codePoint === 0x1680 ||
    (codePoint >= 0x2000 && codePoint <= 0x200a) ||
    codePoint === 0x2028 || codePoint === 0x2029 || codePoint === 0x202f ||
    codePoint === 0x205f || codePoint === 0x3000 || codePoint === 0xfeff;
}
function isWhitespaceOnly(value) {
  return Array.from(value).every((character) => isCrossRuntimeWhitespace(character.codePointAt(0)));
}
function hasNonASCIIEdgeWhitespace(value) {
  const characters = Array.from(value);
  if (characters.length === 0) return false;
  const first = characters[0].codePointAt(0);
  const last = characters[characters.length - 1].codePointAt(0);
  return (first > 0x7f && isCrossRuntimeWhitespace(first)) ||
    (last > 0x7f && isCrossRuntimeWhitespace(last));
}
function validateSafeText(fieldName, value, maxRunes, allowNewlineTab) {
  if (typeof value !== "string") {
    return `${fieldName} must be a string`;
  }
  if (hasUnpairedSurrogate(value)) {
    return fieldName + " contains an unpaired UTF-16 surrogate";
  }
  if (isWhitespaceOnly(value)) {
    return `${fieldName} must not be empty`;
  }
  const codePoints = Array.from(value);
  if (codePoints.length > maxRunes) {
    return `${fieldName} exceeds maximum length of ${maxRunes} characters`;
  }
  for (const ch of codePoints) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && isBidiOrControlCodePoint(cp, allowNewlineTab)) {
      return `${fieldName} contains disallowed control or bidi character U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
    }
  }
  return null;
}

function extractPlaceholders(str) {
  PLACEHOLDER_SHAPE.lastIndex = 0;
  const stripped = str.replace(PLACEHOLDER_SHAPE, "");
  if (/[{}]/u.test(stripped)) return null;

  const counts = new Map();
  let match;
  PLACEHOLDER_SHAPE.lastIndex = 0;
  while ((match = PLACEHOLDER_SHAPE.exec(str)) !== null) {
    const name = match[1];
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function placeholdersMatch(a, b) {
  const ca = extractPlaceholders(a);
  const cb = extractPlaceholders(b);
  if (!ca || !cb || ca.size !== cb.size) return false;
  for (const [k, v] of ca.entries()) {
    if (cb.get(k) !== v) return false;
  }
  return true;
}

function marshalCanonicalJSON(value) {
  // Go encoding/json sorts map keys lexicographically. JavaScript JSON.stringify
  // enumerates integer-index object keys numerically, even after insertion in
  // lexical order, so serialize the messages map explicitly to keep both
  // runtimes byte-for-byte compatible for every accepted message key.
  const safeString = (input) => JSON.stringify(input).replace(/[<>&\u2028\u2029]/gu, (ch) => ({
    "<": "\\u003c",
    ">": "\\u003e",
    "&": "\\u0026",
    "\u2028": "\\u2028",
    "\u2029": "\\u2029",
  })[ch]);

  const fields = [
    `"schema_version":${JSON.stringify(value.schema_version)}`,
    `"package_id":${safeString(value.package_id)}`,
    `"version":${safeString(value.version)}`,
    `"locale":${safeString(value.locale)}`,
    `"display_name":${safeString(value.display_name)}`,
    `"direction":${safeString(value.direction)}`,
    `"core_schema_version":${JSON.stringify(value.core_schema_version)}`,
  ];
  if (value.publisher) fields.push(`"publisher":${safeString(value.publisher)}`);
  if (value.local_origin) fields.push('"local_origin":true');

  const messages = Object.keys(value.messages)
    .sort()
    .map((key) => `${safeString(key)}:${safeString(value.messages[key])}`)
    .join(",");
  fields.push(`"messages":{${messages}}`);
  return `{${fields.join(",")}}`;
}

/**
 * Returns the raw JSON token for a top-level field without losing its lexical form.
 * This keeps integer validation consistent with Go's json.Number.Int64 parser.
 */
function readTopLevelRawValue(text, targetKey) {
  let i = 0;
  const n = text.length;

  function skipWs() {
    while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\r" || text[i] === "\n")) i++;
  }

  function readString() {
    if (text[i] !== '"') throw new Error("Expected JSON string");
    const start = i++;
    while (i < n) {
      if (text[i] === "\\") {
        i += 2;
      } else if (text[i] === '"') {
        i++;
        return JSON.parse(text.slice(start, i));
      } else {
        i++;
      }
    }
    throw new Error("Unterminated JSON string");
  }

  function skipValue() {
    skipWs();
    if (text[i] === '"') {
      readString();
      return;
    }
    if (text[i] === "{") {
      i++;
      skipWs();
      if (text[i] === "}") {
        i++;
        return;
      }
      while (i < n) {
        skipWs();
        readString();
        skipWs();
        if (text[i++] !== ":") throw new Error("Expected colon");
        skipValue();
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          return;
        }
        throw new Error("Expected ',' or '}'");
      }
      throw new Error("Unterminated object");
    }
    if (text[i] === "[") {
      i++;
      skipWs();
      if (text[i] === "]") {
        i++;
        return;
      }
      while (i < n) {
        skipValue();
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          return;
        }
        throw new Error("Expected ',' or ']'");
      }
      throw new Error("Unterminated array");
    }
    while (i < n && !",}] \t\r\n".includes(text[i])) i++;
  }

  skipWs();
  if (text[i++] !== "{") return null;
  while (i < n) {
    skipWs();
    if (text[i] === "}") return null;
    const key = readString();
    skipWs();
    if (text[i++] !== ":") throw new Error("Expected colon");
    skipWs();
    const start = i;
    skipValue();
    if (key === targetKey) return text.slice(start, i).trim();
    skipWs();
    if (text[i] === ",") {
      i++;
      continue;
    }
    if (text[i] === "}") return null;
    throw new Error("Expected ',' or '}'");
  }
  return null;
}

/**
 * Lightweight strict JSON duplicate-key scanner for objects.
 * Returns the first duplicate key path found, or null if all object keys are unique.
 */
function findDuplicateJsonKey(text) {
  let i = 0;
  const n = text.length;

  function skipWs() {
    while (i < n && (text[i] === " " || text[i] === "\t" || text[i] === "\r" || text[i] === "\n")) {
      i++;
    }
  }

  function readString() {
    if (text[i] !== '"') throw new Error("Expected string");
    const start = i;
    i++;
    while (i < n) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') {
        i++;
        return JSON.parse(text.slice(start, i));
      }
      i++;
    }
    throw new Error("Unterminated string");
  }

  function scanValue(pathPrefix) {
    skipWs();
    if (i >= n) return null;
    const ch = text[i];
    if (ch === "{") {
      i++;
      skipWs();
      const seen = new Set();
      if (text[i] === "}") {
        i++;
        return null;
      }
      while (i < n) {
        skipWs();
        const key = readString();
        if (seen.has(key)) {
          return pathPrefix ? `${pathPrefix}.${key}` : key;
        }
        seen.add(key);
        skipWs();
        if (text[i] !== ":") throw new Error("Expected colon");
        i++;
        const dup = scanValue(pathPrefix ? `${pathPrefix}.${key}` : key);
        if (dup) return dup;
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "}") {
          i++;
          return null;
        }
        throw new Error("Expected ',' or '}'");
      }
    } else if (ch === "[") {
      i++;
      skipWs();
      if (text[i] === "]") {
        i++;
        return null;
      }
      while (i < n) {
        const dup = scanValue(pathPrefix);
        if (dup) return dup;
        skipWs();
        if (text[i] === ",") {
          i++;
          continue;
        }
        if (text[i] === "]") {
          i++;
          return null;
        }
        throw new Error("Expected ',' or ']'");
      }
    } else if (ch === '"') {
      readString();
      return null;
    } else {
      while (i < n && !",}] \t\r\n".includes(text[i])) i++;
      return null;
    }
    return null;
  }

  return scanValue("");
}

/**
 * Validate a raw UTF-8 Buffer containing a v1 HyperCord language pack.
 *
 * @param {Buffer|Uint8Array} rawBytes
 * @param {{ reference?: Record<string, string> | null, requiredCoreSchemaVersion?: number }} [opts]
 */
export function validateLanguagePackBuffer(rawBytes, opts = {}) {
  const buf = Buffer.isBuffer(rawBytes) ? rawBytes : Buffer.from(rawBytes);
  const errors = [];
  const requiredCoreSchemaVersion = opts.requiredCoreSchemaVersion ?? CORE_SCHEMA_VERSION;
  const reference = opts.reference ?? null;

  if (buf.byteLength === 0) {
    return { ok: false, errors: ["language pack payload is empty"] };
  }
  if (buf.byteLength > MAX_PACK_BYTES) {
    return { ok: false, errors: [`language pack exceeds maximum size of ${MAX_PACK_BYTES} bytes`] };
  }
  if (buf.byteLength >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { ok: false, errors: ["language pack must not contain a UTF-8 BOM"] };
  }

  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return { ok: false, errors: ["language pack must be valid UTF-8"] };
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return { ok: false, errors: [`invalid JSON: ${err instanceof Error ? err.message : String(err)}`] };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, errors: ["language pack root must be a JSON object"] };
  }

  for (const field of ["schema_version", "core_schema_version"]) {
    const rawNumber = readTopLevelRawValue(text, field);
    if (rawNumber !== null && !/^-?(?:0|[1-9][0-9]*)$/u.test(rawNumber)) {
      errors.push(`${field} must be an integer`);
    }
  }

  try {
    const dupKey = findDuplicateJsonKey(text);
    if (dupKey) {
      errors.push(`duplicate JSON key: ${dupKey}`);
    }
  } catch (err) {
    errors.push(`JSON scan error: ${err instanceof Error ? err.message : String(err)}`);
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
      errors.push(`unknown top-level field "${key}"`);
    }
  }

  if (parsed.schema_version !== PACK_SCHEMA_VERSION) {
    errors.push(`unsupported language pack schema_version ${String(parsed.schema_version)} (expected ${PACK_SCHEMA_VERSION})`);
  }
  if (
    typeof parsed.package_id !== "string" ||
    parsed.package_id.length === 0 ||
    parsed.package_id.length > MAX_PACKAGE_ID_LEN ||
    !PACKAGE_ID_SHAPE.test(parsed.package_id)
  ) {
    errors.push("invalid package_id");
  }
  if (typeof parsed.version !== "string" || !SEMVER_SHAPE.test(parsed.version)) {
    errors.push("invalid version (expected MAJOR.MINOR.PATCH)");
  }

  const canonicalLoc = canonicalLocale(parsed.locale);
  if (!canonicalLoc) {
    errors.push("invalid BCP 47 locale tag");
  } else if (canonicalLoc === "en") {
    errors.push("embedded English (en) locale cannot be overridden by a language pack");
  }

  const displayName = typeof parsed.display_name === "string" ? trimASCIIWhitespace(parsed.display_name) : parsed.display_name;
  if (typeof displayName === "string" && hasNonASCIIEdgeWhitespace(displayName)) {
    errors.push("display_name must not have non-ASCII whitespace at its edges");
  }
  const displayErr = validateSafeText("display_name", displayName, MAX_DISPLAY_NAME_RUNES, false);
  if (displayErr) errors.push(displayErr);

  if (parsed.direction !== "ltr" && parsed.direction !== "rtl") {
    errors.push('direction must be "ltr" or "rtl"');
  }

  if (typeof parsed.core_schema_version !== "number" || !Number.isInteger(parsed.core_schema_version) || parsed.core_schema_version <= 0) {
    errors.push("core_schema_version must be a positive integer");
  } else if (requiredCoreSchemaVersion > 0 && parsed.core_schema_version !== requiredCoreSchemaVersion) {
    errors.push(`incompatible core_schema_version ${parsed.core_schema_version} (expected ${requiredCoreSchemaVersion})`);
  }

  const localOrigin = Boolean(parsed.local_origin);
  if (parsed.publisher !== undefined && typeof parsed.publisher !== "string") {
    errors.push("publisher must be a string");
  }
  const publisher = typeof parsed.publisher === "string" ? trimASCIIWhitespace(parsed.publisher) : "";
  if (hasNonASCIIEdgeWhitespace(publisher)) {
    errors.push("publisher must not have non-ASCII whitespace at its edges");
  }
  if (parsed.local_origin !== undefined && typeof parsed.local_origin !== "boolean") {
    errors.push("local_origin must be a boolean");
  }
  if (localOrigin) {
    if (publisher !== "") {
      errors.push("local_origin packs must not claim an external publisher");
    }
  } else {
    if (publisher === "") {
      errors.push("publisher is required unless local_origin is true");
    } else {
      const pubErr = validateSafeText("publisher", publisher, MAX_PUBLISHER_RUNES, false);
      if (pubErr) errors.push(pubErr);
    }
  }

  const messages = parsed.messages;
  const cleanMessages = Object.create(null);
  if (!messages || typeof messages !== "object" || Array.isArray(messages)) {
    errors.push("messages must be a JSON object");
  } else {
    const entries = Object.entries(messages);
    if (entries.length === 0) {
      errors.push("messages catalog must not be empty");
    }
    if (entries.length > MAX_MESSAGE_COUNT) {
      errors.push(`messages catalog exceeds maximum of ${MAX_MESSAGE_COUNT} keys`);
    }
    for (const [k, v] of entries) {
      if (k.length === 0 || k.length > MAX_MESSAGE_KEY_LEN || !MESSAGE_KEY_SHAPE.test(k)) {
        errors.push(`invalid message key "${k}"`);
        continue;
      }
      const msgErr = validateSafeText(`message ${k}`, v, MAX_MESSAGE_VALUE_RUNES, true);
      if (msgErr) {
        errors.push(msgErr);
        continue;
      }
      if (reference) {
        if (!Object.prototype.hasOwnProperty.call(reference, k)) {
          errors.push(`unknown message key "${k}" not present in reference catalog`);
          continue;
        }
        if (typeof reference[k] !== "string" || !placeholdersMatch(reference[k], v)) {
          errors.push(`placeholder mismatch for message key "${k}"`);
          continue;
        }
      }
      cleanMessages[k] = v;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const sortedMessages = Object.create(null);
  for (const k of Object.keys(cleanMessages).sort()) {
    sortedMessages[k] = cleanMessages[k];
  }

  const canonicalDoc = {
    schema_version: PACK_SCHEMA_VERSION,
    package_id: parsed.package_id,
    version: parsed.version,
    locale: canonicalLoc,
    display_name: displayName,
    direction: parsed.direction,
    core_schema_version: parsed.core_schema_version,
    ...(publisher ? { publisher } : {}),
    ...(localOrigin ? { local_origin: true } : {}),
    messages: sortedMessages,
  };
  const canonicalJson = marshalCanonicalJSON(canonicalDoc);
  if (Buffer.byteLength(canonicalJson, "utf8") > MAX_PACK_BYTES) {
    return { ok: false, errors: [`canonical language pack exceeds maximum size of ${MAX_PACK_BYTES} bytes`] };
  }
  const contentDigest = crypto.createHash("sha256").update(canonicalJson, "utf8").digest("hex");
  const translatedKeys = Object.keys(sortedMessages).length;
  const referenceKeys = reference ? Object.keys(reference).length : 0;

  return {
    ok: true,
    errors: [],
    metadata: {
      schema_version: PACK_SCHEMA_VERSION,
      package_id: parsed.package_id,
      version: parsed.version,
      locale: canonicalLoc,
      display_name: canonicalDoc.display_name,
      direction: parsed.direction,
      core_schema_version: parsed.core_schema_version,
      publisher: publisher || undefined,
      local_origin: localOrigin || undefined,
    },
    translatedKeys,
    referenceKeys,
    coveragePct: referenceKeys > 0 ? Math.round((translatedKeys / referenceKeys) * 1000) / 10 : null,
    contentDigest,
    canonicalJson,
  };
}

const DEFAULT_CORE_REFERENCE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "server",
  "internal",
  "localization",
  "core_reference_en.json",
);

export function loadReferenceCatalogFromFile(filePath) {
  const refRaw = JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8"));
  return refRaw?.messages && typeof refRaw.messages === "object" ? refRaw.messages : refRaw;
}

export function loadDefaultCoreReference() {
  return loadReferenceCatalogFromFile(DEFAULT_CORE_REFERENCE_PATH);
}

function runCli(argv) {
  const args = argv.slice(2);
  let packPath = null;
  let referencePath = null;
  let noReference = false;
  let jsonOutput = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") {
      jsonOutput = true;
    } else if (arg === "--no-reference") {
      noReference = true;
    } else if (arg === "--reference" && args[i + 1]) {
      referencePath = args[++i];
    } else if (!arg.startsWith("-")) {
      packPath = arg;
    }
  }

  if (!packPath) {
    console.error("Usage: node scripts/localization/validate-pack.mjs <pack.json> [--reference <en.json> | --no-reference] [--json]");
    process.exit(2);
  }
  if (noReference && referencePath) {
    console.error("Cannot combine --reference and --no-reference.");
    process.exit(2);
  }

  const resolvedPack = path.resolve(packPath);
  const rawBytes = fs.readFileSync(resolvedPack);
  let reference = null;
  if (!noReference) {
    reference = referencePath ? loadReferenceCatalogFromFile(referencePath) : loadDefaultCoreReference();
  }

  const result = validateLanguagePackBuffer(rawBytes, { reference });
  if (jsonOutput) {
    console.log(JSON.stringify({ ok: result.ok, errors: result.errors, metadata: result.metadata, translatedKeys: result.translatedKeys, referenceKeys: result.referenceKeys, coveragePct: result.coveragePct, contentDigest: result.contentDigest }, null, 2));
  } else if (result.ok) {
    console.log(`OK: ${result.metadata.display_name} (${result.metadata.locale}) v${result.metadata.version} [${result.metadata.direction}]`);
    console.log(`    package_id: ${result.metadata.package_id}`);
    const coverage = result.coveragePct === null ? "unavailable (no reference catalog)" : `${result.coveragePct}%`;
    console.log(`    keys:       ${result.translatedKeys}/${result.referenceKeys || "?"} (${coverage})`);
    console.log(`    sha256:     ${result.contentDigest}`);
  } else {
    console.error(`INVALID language pack (${resolvedPack}):`);
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
  }
  process.exit(result.ok ? 0 : 1);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli(process.argv);
}
