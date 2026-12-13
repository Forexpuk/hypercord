import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MAX_PACK_BYTES, loadDefaultCoreReference, validateLanguagePackBuffer } from "./validate-pack.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE_PACK = path.join(__dirname, "examples", "example-ja.pack.json");
const CLI_SCRIPT = path.join(__dirname, "validate-pack.mjs");

describe("LOC-08 language-pack validator CLI & library", () => {
  it("validates the example Japanese language pack and computes deterministic SHA-256", () => {
    const raw = fs.readFileSync(EXAMPLE_PACK);
    const res = validateLanguagePackBuffer(raw);
    expect(res.ok).toBe(true);
    expect(res.metadata?.locale).toBe("ja");
    expect(res.metadata?.direction).toBe("ltr");
    expect(res.translatedKeys).toBe(8);
    expect(res.contentDigest).toMatch(/^[0-9a-f]{64}$/);

    // Re-running with reordered message keys yields identical canonical digest
    const parsed = JSON.parse(raw.toString("utf8"));
    const reversed = Object.fromEntries(Object.entries(parsed.messages).reverse());
    const res2 = validateLanguagePackBuffer(Buffer.from(JSON.stringify({ ...parsed, messages: reversed })));
    expect(res2.ok).toBe(true);
    expect(res2.contentDigest).toBe(res.contentDigest);
  });

  it("enforces the canonical UTF-8 byte limit while preserving the existing alias digest format", () => {
    const doc = {schema_version: 1, package_id: "community.example", version: "1.0.0", locale: "sr-Latn", display_name: "Srpski", direction: "ltr", core_schema_version: 1, local_origin: true, messages: {}};
    for (let i=0; i<512; i++) doc.messages[`example.entry.${String(i).padStart(3,"0")}`] = "Primer prevoda.";
    let remaining = MAX_PACK_BYTES - Buffer.byteLength(JSON.stringify(doc));
    for (const key of Object.keys(doc.messages)) {
      const n = Math.min(remaining, 1000);
      doc.messages[key] += "a".repeat(n);
      remaining -= n;
    }
    expect(remaining).toBe(0);
    const canonical = JSON.stringify(doc);
    expect(Buffer.byteLength(canonical)).toBe(MAX_PACK_BYTES);
    doc.locale = "sh";
    const accepted = validateLanguagePackBuffer(Buffer.from(JSON.stringify(doc)));
    expect(accepted.ok).toBe(true);
    expect(accepted.canonicalJson).toBe(canonical);
    doc.messages["example.entry.511"] += "a";
    const raw = Buffer.from(JSON.stringify(doc));
    expect(raw.byteLength).toBeLessThanOrEqual(MAX_PACK_BYTES);
    const rejected = validateLanguagePackBuffer(raw);
    expect(rejected.ok).toBe(false);
    expect(rejected.errors.join(" ")).toContain("canonical");
  });

  it("rejects UTF-8 BOM, oversize, duplicate keys, en override, bidi injection, and placeholder mismatch", () => {
    const base = JSON.parse(fs.readFileSync(EXAMPLE_PACK, "utf8"));

    // UTF-8 BOM
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify(base))]);
    expect(validateLanguagePackBuffer(withBom).ok).toBe(false);

    // Oversize
    const oversize = Buffer.alloc(MAX_PACK_BYTES + 1, 0x20);
    expect(validateLanguagePackBuffer(oversize).ok).toBe(false);

    // Duplicate JSON key
    const dupJson = Buffer.from(
      '{"schema_version":1,"package_id":"org.example.ja","version":"1.0.0","locale":"ja","display_name":"日本語","direction":"ltr","core_schema_version":1,"local_origin":true,"messages":{"a":"1","a":"2"}}',
    );
    const dupRes = validateLanguagePackBuffer(dupJson);
    expect(dupRes.ok).toBe(false);
    expect(dupRes.errors.some((e) => e.includes("duplicate JSON key"))).toBe(true);

    // Embedded English override
    const enOverride = Buffer.from(JSON.stringify({ ...base, locale: "en" }));
    expect(validateLanguagePackBuffer(enOverride).ok).toBe(false);

    // Unknown top-level field
    const unknownField = Buffer.from(JSON.stringify({ ...base, evil_script: "alert(1)" }));
    expect(validateLanguagePackBuffer(unknownField).ok).toBe(false);

    // local_origin + publisher conflict
    const pubConflict = Buffer.from(JSON.stringify({ ...base, local_origin: true, publisher: "Acme" }));
    expect(validateLanguagePackBuffer(pubConflict).ok).toBe(false);

    // A non-string publisher must be rejected even for local-origin packs.
    const invalidPublisherType = Buffer.from(JSON.stringify({ ...base, local_origin: true, publisher: 123 }));
    expect(validateLanguagePackBuffer(invalidPublisherType).ok).toBe(false);

    // Bidi override injection
    const bidiPack = Buffer.from(
      JSON.stringify({ ...base, messages: { "settings.title": "Test \u202E injected" } }),
    );
    expect(validateLanguagePackBuffer(bidiPack).ok).toBe(false);

    // Go's encoding/json replaces lone UTF-16 surrogates with U+FFFD; reject
    // them in both runtimes so canonical content and digests cannot diverge.
    const unpairedSurrogate = Buffer.from(
      JSON.stringify({ ...base, messages: { "settings.title": "\uD800" } }),
    );
    expect(validateLanguagePackBuffer(unpairedSurrogate).ok).toBe(false);

    // A valid surrogate pair remains accepted as one Unicode code point.
    const validSurrogatePair = Buffer.from(
      JSON.stringify({ ...base, messages: { "settings.title": "\uD83D\uDE00" } }),
    );
    expect(validateLanguagePackBuffer(validSurrogatePair).ok).toBe(true);

    // Placeholder mismatch against reference
    const ref = { "greeting.hello": "Hello, {name}!" };
    const badPlaceholder = Buffer.from(
      JSON.stringify({ ...base, messages: { "greeting.hello": "こんにちは, {user}!" } }),
    );
    const phRes = validateLanguagePackBuffer(badPlaceholder, { reference: ref });
    expect(phRes.ok).toBe(false);
    expect(phRes.errors.some((e) => e.includes("placeholder mismatch"))).toBe(true);

    // Stray braces are invalid even when the placeholder names that remain match.
    const badBraces = Buffer.from(
      JSON.stringify({ ...base, messages: { "greeting.hello": "こんにちは {name" } }),
    );
    expect(validateLanguagePackBuffer(badBraces, { reference: ref }).ok).toBe(false);
  });

  it("matches Go integer parsing and rejects prototype-sensitive __proto__ keys", () => {
    const baseText = fs.readFileSync(EXAMPLE_PACK, "utf8");
    const decimalSchema = baseText.replace('"schema_version": 1', '"schema_version": 1.0');
    expect(validateLanguagePackBuffer(Buffer.from(decimalSchema)).ok).toBe(false);

    const exponentCoreSchema = baseText.replace('"core_schema_version": 1', '"core_schema_version": 1e0');
    expect(validateLanguagePackBuffer(Buffer.from(exponentCoreSchema)).ok).toBe(false);

    const base = JSON.parse(baseText);
    const messages = JSON.parse('{"__proto__":"prototype-safe translation"}');
    const pack = { ...base, messages };
    const result = validateLanguagePackBuffer(Buffer.from(JSON.stringify(pack)), { reference: null });
    expect(result.ok).toBe(false);
    expect(result.errors).toContain('invalid message key "__proto__"');

    const escaped = { ...base, messages: { "test.escape": "line one\nquote \"ok\"\tend" } };
    const escapedResult = validateLanguagePackBuffer(Buffer.from(JSON.stringify(escaped)), { reference: null });
    expect(escapedResult.ok).toBe(true);
  });


  it("uses a shared Unicode whitespace policy and rejects non-ASCII metadata edge whitespace", () => {
    const base = JSON.parse(fs.readFileSync(EXAMPLE_PACK, "utf8"));
    const badDisplayName = Buffer.from(JSON.stringify({ ...base, display_name: "\uFEFF日本語" }));
    expect(validateLanguagePackBuffer(badDisplayName).ok).toBe(false);

    const badPublisher = Buffer.from(JSON.stringify({
      ...base,
      local_origin: false,
      publisher: "\uFEFFExample",
    }));
    expect(validateLanguagePackBuffer(badPublisher).ok).toBe(false);

    const badNelPublisher = Buffer.from(JSON.stringify({
      ...base,
      local_origin: false,
      publisher: "\u0085Example",
    }));
    expect(validateLanguagePackBuffer(badNelPublisher).ok).toBe(false);

    const bomOnlyMessage = Buffer.from(JSON.stringify({
      ...base,
      messages: { "settings.title": "\uFEFF" },
    }));
    expect(validateLanguagePackBuffer(bomOnlyMessage).ok).toBe(false);
  });

  it("matches Go canonical JSON escaping, trims display names, and reports unknown coverage without a reference", () => {
    const base = JSON.parse(fs.readFileSync(EXAMPLE_PACK, "utf8"));
    const raw = Buffer.from(JSON.stringify({
      ...base,
      display_name: " 日本語 ",
      messages: { "settings.title": "<b>A & B</b>" },
    }));
    const result = validateLanguagePackBuffer(raw);
    expect(result.ok).toBe(true);
    expect(result.metadata.display_name).toBe("日本語");
    expect(result.canonicalJson).toContain("\\u003cb\\u003eA \\u0026 B\\u003c/b\\u003e");
    expect(result.referenceKeys).toBe(0);
    expect(result.coveragePct).toBeNull();
  });

  it("exits 0 on valid pack via CLI using default Core English reference and rejects unknown keys or placeholder mismatch", () => {
    const defaultRef = loadDefaultCoreReference();
    const expectedRefCount = Object.keys(defaultRef).length;
    expect(expectedRefCount).toBeGreaterThan(500);

    const out = execFileSync(process.execPath, [CLI_SCRIPT, EXAMPLE_PACK, "--json"], {
      encoding: "utf8",
    });
    const parsed = JSON.parse(out);
    expect(parsed.ok).toBe(true);
    expect(parsed.metadata.locale).toBe("ja");
    expect(parsed.referenceKeys).toBe(expectedRefCount);
    expect(parsed.coveragePct).not.toBeNull();
    expect(parsed.contentDigest).toMatch(/^[0-9a-f]{64}$/);

    // Default documented CLI command (without --reference) must reject unknown keys and placeholder mismatches
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-pack-cli-"));
    try {
      const base = JSON.parse(fs.readFileSync(EXAMPLE_PACK, "utf8"));
      const unknownKeyPath = path.join(tmpDir, "unknown-key.json");
      fs.writeFileSync(
        unknownKeyPath,
        JSON.stringify({ ...base, messages: { "nonexistent.unknown.key": "設定" } }),
        "utf8",
      );
      const unknownRun = spawnSync(process.execPath, [CLI_SCRIPT, unknownKeyPath, "--json"], {
        encoding: "utf8",
      });
      expect(unknownRun.status).toBe(1);
      expect(JSON.parse(unknownRun.stdout).errors.some((e) => e.includes("unknown message key"))).toBe(true);

      const badPhPath = path.join(tmpDir, "bad-placeholder.json");
      fs.writeFileSync(
        badPhPath,
        JSON.stringify({ ...base, messages: { "call.scope.sfu": "Go-SFU · {wrong} 人" } }),
        "utf8",
      );
      const badPhRun = spawnSync(process.execPath, [CLI_SCRIPT, badPhPath, "--json"], {
        encoding: "utf8",
      });
      expect(badPhRun.status).toBe(1);
      expect(JSON.parse(badPhRun.stdout).errors.some((e) => e.includes("placeholder mismatch"))).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("shared Go/Web canonical pack vectors", () => {
  it("matches the same locale and canonical SHA-256 vectors as the Go admission validator", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(__dirname, "testdata", "cross-runtime-vectors.json"), "utf8"),
    );
    expect(manifest.vectors.length).toBeGreaterThanOrEqual(2);
    for (const vector of manifest.vectors) {
      const raw = fs.readFileSync(path.join(__dirname, vector.file));
      const result = validateLanguagePackBuffer(raw, { reference: null });
      expect(result.ok, vector.name + ": " + result.errors.join("; ")).toBe(true);
      expect(result.metadata.locale, vector.name).toBe(vector.locale);
      expect(result.contentDigest, vector.name).toBe(vector.digest);
    }
  });
});
