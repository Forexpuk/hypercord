// Candidate v1 data-only resource validator. Keep limits and grammar aligned
// with server/internal/localization/catalog.go; neither establishes provenance,
// authorization, resource ownership or permission to activate a package.
import type { MessageCatalog } from "./locale-resolution";

export const MAX_CATALOG_BYTES = 256 * 1024;
export const MAX_CATALOG_ENTRIES = 4096;
export const MAX_MESSAGE_BYTES = 4096;
export const MAX_KEY_BYTES = 128;
const KEY = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)+$/u;
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/gu;
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd<>]/u;
const encoder = new TextEncoder();
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

function placeholders(value: string): string[] | null {
  const names = [...value.matchAll(PLACEHOLDER)].map(match => match[1]).sort();
  return /[{}]/u.test(value.replace(PLACEHOLDER, "")) ? null : names;
}
function validMessage(value: string): boolean {
  if (!value.trim() || UNSAFE.test(value) || encoder.encode(value).length > MAX_MESSAGE_BYTES) return false;
  // JSON.parse preserves unmatched escaped surrogates; TextEncoder would
  // replace them. Reject before constructing a catalog.
  for (const char of value) {
    const cp = char.codePointAt(0)!;
    if (cp >= 0xd800 && cp <= 0xdfff) return false;
  }
  return true;
}

/** Validate a flat UTF-8 JSON object against a trusted owner-local English
 * catalog. Scan only the flat object grammar; delegate each JSON string's
 * escaping to JSON.parse. This retains duplicate decoded key detection that
 * JSON.parse on a whole object would discard. No nested data is admitted. */
export function validateCatalog(data: Uint8Array, english: MessageCatalog, requireComplete = false): MessageCatalog {
  if (!data.length || data.length > MAX_CATALOG_BYTES) throw new Error("invalid catalog encoding or size");
  const text = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(data);
  let pos = 0;
  const whitespace = () => { while (pos < text.length && /[ \t\r\n]/u.test(text[pos])) pos++; };
  const expect = (char: string) => { whitespace(); if (text[pos++] !== char) throw new Error("invalid catalog object"); };
  const readString = () => {
    whitespace();
    const start = pos;
    if (text[pos++] !== '"') throw new Error("invalid catalog string");
    while (pos < text.length) {
      const char = text[pos++];
      if (char === "\\") { pos++; continue; }
      if (char === '"') return JSON.parse(text.slice(start, pos)) as string;
    }
    throw new Error("invalid catalog string");
  };
  const result: Record<string, string> = Object.create(null);
  let count = 0;
  expect("{"); whitespace();
  if (text[pos] !== "}") {
    for (;;) {
      const key = readString();
      if (key.length > MAX_KEY_BYTES || KEY.exec(key)?.[0] !== key || !own(english, key)) throw new Error("invalid or unknown catalog key");
      if (own(result, key)) throw new Error("duplicate catalog key");
      if (count >= MAX_CATALOG_ENTRIES) throw new Error("too many catalog entries");
      expect(":");
      const value = readString();
      if (!validMessage(value)) throw new Error("invalid catalog message");
      const expected = placeholders(english[key]);
      const actual = placeholders(value);
      if (!expected || !actual || expected.length !== actual.length || expected.some((name, i) => name !== actual[i])) throw new Error("invalid catalog placeholders");
      result[key] = value; count++;
      whitespace();
      if (text[pos] === "}") break;
      expect(",");
    }
  }
  expect("}"); whitespace();
  if (pos !== text.length) throw new Error("trailing catalog data");
  if (!count || (requireComplete && count !== Object.keys(english).length)) throw new Error("empty or incomplete catalog");
  return Object.freeze(result);
}
