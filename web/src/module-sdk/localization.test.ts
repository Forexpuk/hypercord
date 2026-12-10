import { describe, expect, it } from "vitest";
import {
  createScopedModuleTranslator,
  validateModuleCatalogBundle,
} from "./localization";

describe("LOC-06 Plugin SDK module localization contract", () => {
  it("resolves exact module locale with per-key fallback to module English and handles en-only modules", () => {
    const bilingual = validateModuleCatalogBundle("community.notes", {
      en: {
        title: "Notes",
        count: "{count} notes",
        empty: "No notes yet",
      },
      locales: {
        JA: {
          title: "メモ",
          count: "メモ {count}件",
          // "empty" intentionally omitted to verify per-key English fallback
        },
      },
    });

    const ja = createScopedModuleTranslator(bilingual, "ja");
    expect(ja.locale).toBe("ja");
    expect(ja.t("title")).toBe("メモ");
    expect(ja.format("count", { count: 5 })).toBe("メモ 5件");
    expect(ja.t("empty")).toBe("No notes yet");

    const fr = createScopedModuleTranslator(bilingual, "fr");
    expect(fr.locale).toBe("en");
    expect(fr.t("title")).toBe("Notes");

    const enOnly = validateModuleCatalogBundle("community.timer", {
      en: { title: "Timer" },
    });
    const timerJa = createScopedModuleTranslator(enOnly, "ja");
    expect(timerJa.locale).toBe("en");
    expect(timerJa.t("title")).toBe("Timer");
  });

  it("counts Unicode code points rather than UTF-16 code units at the value-length boundary", () => {
    const withinLimit = "😀".repeat(1024);
    expect(withinLimit.length).toBe(2048);
    expect([...withinLimit]).toHaveLength(1024);
    expect(() => validateModuleCatalogBundle("community.unicode", { en: { title: withinLimit } })).not.toThrow();

    const astralWithinLimit = "😀".repeat(2048);
    expect(astralWithinLimit.length).toBe(4096);
    expect(() => validateModuleCatalogBundle("community.unicode", { en: { title: astralWithinLimit } })).not.toThrow();

    const overLimit = "😀".repeat(2049);
    expect(() => validateModuleCatalogBundle("community.unicode", { en: { title: overLimit } })).toThrow(/maximum length/i);
  });

  it("preserves prototype-named keys and rejects the special __proto__ key", () => {
    const catalog = validateModuleCatalogBundle("community.prototype", {
      en: JSON.parse('{"constructor":"Constructor English","toString":"ToString English"}'),
      locales: {
        ja: JSON.parse('{"constructor":"コンストラクタ","toString":"文字列"}'),
      },
    });
    const ja = createScopedModuleTranslator(catalog, "ja");
    expect(ja.t("constructor")).toBe("コンストラクタ");
    expect(ja.t("toString")).toBe("文字列");
    expect(() => validateModuleCatalogBundle("community.prototype", {
      en: JSON.parse('{"__proto__":"not allowed"}'),
      locales: {},
    })).toThrow(/invalid catalog key/);
  });

  it("canonicalizes deprecated BCP 47 aliases consistently with Core locale resolution", () => {
    const alias = validateModuleCatalogBundle("community.notes", {
      en: { title: "Notes" },
      locales: { iw: { title: "הערות" } },
    });
    const he = createScopedModuleTranslator(alias, "he");
    expect(he.locale).toBe("he");
    expect(he.t("title")).toBe("הערות");

    expect(() => validateModuleCatalogBundle("community.notes", {
      en: { title: "Notes" },
      locales: { iw: { title: "First" }, he: { title: "Second" } },
    })).toThrow(/duplicate canonical locale/i);
  });

  it("rejects missing en, cross-namespace keys, unknown optional keys, placeholder mismatch, duplicate locales, and bidi injection", () => {
    expect(() => validateModuleCatalogBundle("community.x", {})).toThrow(/missing mandatory English/i);
    expect(() => validateModuleCatalogBundle("community.x", { en: {} })).toThrow(/must not be empty/i);
    const reservedNamespaces = [
      "app", "auth", "call", "chat", "core", "dialogs", "emojiPicker", "layout",
      "markdown", "mediaPlayer", "monitor", "p2p", "palette", "preview", "registry",
      "settings", "transfer", "units", "widget", "workspace", "ws",
    ];
    for (const namespace of reservedNamespaces) {
      expect(() => validateModuleCatalogBundle("community.x", {
        en: { [namespace + ".reserved"]: "Not module-owned" },
      })).toThrow(/reserved Core namespace/i);
    }
    expect(() =>
      validateModuleCatalogBundle("community.x", {
        en: { title: "Demo" },
        locales: { ja: { unknownKey: "X" } },
      }),
    ).toThrow(/unknown key/i);
    expect(() =>
      validateModuleCatalogBundle("community.x", {
        en: { greeting: "Hello {name}" },
        locales: { ja: { greeting: "こんにちは {other}" } },
      }),
    ).toThrow(/placeholder mismatch/i);
    expect(() =>
      validateModuleCatalogBundle("community.x", {
        en: { title: "Demo" },
        locales: { ja: { title: "A" }, JA: { title: "B" } },
      }),
    ).toThrow(/duplicate canonical locale/i);
    expect(() =>
      validateModuleCatalogBundle("community.x", {
        en: { title: "Demo \u202Ertl" },
      }),
    ).toThrow(/control or bidi/i);
  });
});
