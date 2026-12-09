import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateCatalog, MAX_CATALOG_BYTES, MAX_MESSAGE_BYTES, MAX_CATALOG_ENTRIES, MAX_KEY_BYTES } from "./catalog-validation";
import { CORE_ENGLISH, LEGACY_RUSSIAN, createCoreMessageLookup } from "./core-messages";
import type { MessageCatalog } from "./locale-resolution";

const fixture = JSON.parse(readFileSync(new URL("../../../../server/internal/localization/testdata/catalog_cases.json", import.meta.url), "utf8")) as {english: MessageCatalog; cases: {name: string; body: string; valid: boolean; complete: boolean}[]};
const encode = (value: string) => new TextEncoder().encode(value);
describe("candidate data-only catalog resource validation", () => {
  for (const tc of fixture.cases) it(tc.name, () => {
    const validate = () => validateCatalog(encode(tc.body), fixture.english, tc.complete);
    if (!tc.valid) { expect(validate).toThrow(); return; }
    const actual = validate();
    expect({...actual}).toEqual(JSON.parse(tc.body));
    expect(Object.getPrototypeOf(actual)).toBeNull();
    expect(Object.isFrozen(actual)).toBe(true);
  });
  it("rejects malformed UTF-8 and resource overflow", () => {
    expect(() => validateCatalog(Uint8Array.of(0xff), fixture.english)).toThrow();
    expect(() => validateCatalog(new Uint8Array(MAX_CATALOG_BYTES + 1), fixture.english)).toThrow();
  });
  it("enforces decoded UTF-8 message length", () => {
    const validate = (value: string) => validateCatalog(encode(JSON.stringify({"demo.label": value})), fixture.english);
    expect(validate("a".repeat(MAX_MESSAGE_BYTES))["demo.label"]).toHaveLength(MAX_MESSAGE_BYTES);
    expect(() => validate("a".repeat(MAX_MESSAGE_BYTES + 1))).toThrow();
    expect(() => validate("界".repeat(Math.floor(MAX_MESSAGE_BYTES / 3) + 1))).toThrow();
  });
  it("admits the current complete embedded references and resolves a partial owner-local catalog", () => {
    expect({...validateCatalog(encode(JSON.stringify(CORE_ENGLISH)), CORE_ENGLISH, true)}).toEqual(CORE_ENGLISH);
    expect({...validateCatalog(encode(JSON.stringify(LEGACY_RUSSIAN)), CORE_ENGLISH, true)}).toEqual(LEGACY_RUSSIAN);
    const ja = validateCatalog(encode('{"workspace.rail.home":"ホーム"}'), CORE_ENGLISH);
    const t = createCoreMessageLookup("ja", {ja});
    expect(t("workspace.rail.home")).toBe("ホーム");
    expect(t("workspace.rail.commands")).toBe(CORE_ENGLISH["workspace.rail.commands"]);
  });
});


describe("catalog boundaries and generated Core reference", () => {
  it("matches the server reference exactly", () => {
    const server = JSON.parse(readFileSync(new URL("../../../../server/internal/localization/core-english.json", import.meta.url), "utf8"));
    expect(server).toEqual(CORE_ENGLISH);
  });
  it("enforces raw byte, key length and entry limits", () => {
    const json = '{"demo.label":"Open"}';
    expect(validateCatalog(encode(json.padEnd(MAX_CATALOG_BYTES)), fixture.english)["demo.label"]).toBe("Open");
    expect(() => validateCatalog(encode(json.padEnd(MAX_CATALOG_BYTES + 1)), fixture.english)).toThrow();
    const key = "demo." + "a".repeat(MAX_KEY_BYTES - 5);
    const tooLong = key + "a";
    expect(validateCatalog(encode(JSON.stringify({[key]: "x"})), {[key]: "x"})[key]).toBe("x");
    expect(() => validateCatalog(encode(JSON.stringify({[tooLong]: "x"})), {[tooLong]: "x"})).toThrow();
    const entries = Object.fromEntries(Array.from({length: MAX_CATALOG_ENTRIES}, (_, i) => [`demo.k${i}`, "x"]));
    expect(Object.keys(validateCatalog(encode(JSON.stringify(entries)), entries, true))).toHaveLength(MAX_CATALOG_ENTRIES);
    const overflow = {...entries, "demo.extra": "x"};
    expect(() => validateCatalog(encode(JSON.stringify(overflow)), overflow)).toThrow();
  });
  it("requires own schema keys and rejects newline-suffixed keys", () => {
    expect(() => validateCatalog(encode('{"demo.label":"x"}'), Object.create({"demo.label": "x"}))).toThrow();
    const key = "demo.label\n";
    expect(() => validateCatalog(encode(JSON.stringify({[key]: "x"})), {[key]: "x"})).toThrow();
  });
});
