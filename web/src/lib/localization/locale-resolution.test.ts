import { describe, expect, it } from "vitest";
import { canonicalLocale, resolveLocale, resolveMessage } from "./locale-resolution";

describe("Core locale resolution candidate", () => {
  it.each([
    ["EN", "en"], ["ja", "ja"], ["PT-br", "pt-BR"], ["zh-hant-tw", "zh-Hant-TW"],
    ["es-419", "es-419"], ["iw", "he"],
  ])("canonicalizes %s", (raw, expected) => {
    expect(canonicalLocale(raw)).toBe(expected);
  });

  it.each([
    "", " ja", "ja ", "ja_JP", "../ja", "en-u-ca-gregory", "x-private",
    "en-US-extra", "en--US", "ja\\JP", "en\n", "en-US/../../", null, 3,
  ])("rejects unsupported tag %s", raw => {
    expect(canonicalLocale(raw)).toBeNull();
  });

  it("uses only embedded English with zero installed locales", () => {
    expect(resolveLocale([], "ja", "ja")).toEqual({
      availableLocales:["en"], serverDefault:"en", preference:"ja", effectiveLocale:"en",
      showSelector:false, preferenceUnavailable:true,
    });
    expect(resolveLocale(["en"], null, null).effectiveLocale).toBe("en");
  });

  it("follows admin default only when no available explicit override exists", () => {
    const locales=["ja","fr"];
    expect(resolveLocale(locales,"ja",null).effectiveLocale).toBe("ja");
    expect(resolveLocale(locales,"fr",null).effectiveLocale).toBe("fr");
    expect(resolveLocale(locales,"ja","en").effectiveLocale).toBe("en");
    expect(resolveLocale(locales,"fr","ja").effectiveLocale).toBe("ja");
    expect(resolveLocale(locales,"unknown",null).effectiveLocale).toBe("en");
    expect(resolveLocale(locales,"ja",null).showSelector).toBe(true);
  });

  it("preserves dormant intent on removal and restores it on exact reinstall", () => {
    const removed=resolveLocale(["fr"],"fr","ja");
    expect(removed.preference).toBe("ja");
    expect(removed.effectiveLocale).toBe("fr");
    expect(removed.preferenceUnavailable).toBe(true);
    const reinstalled=resolveLocale(["fr","ja"],"fr",removed.preference);
    expect(reinstalled.effectiveLocale).toBe("ja");
    expect(reinstalled.preferenceUnavailable).toBe(false);
  });

  it("does not negotiate regional alternatives or treat invalid inventory as a locale", () => {
    const x=resolveLocale(["ja","fr","JA","../../en"],"ja","ja-JP");
    expect(x.availableLocales).toEqual(["en","fr","ja"]);
    expect(x.preferenceUnavailable).toBe(true);
    expect(x.effectiveLocale).toBe("ja"); // available server default, not region negotiation
    expect(resolveLocale(["ja"],"en","ja-JP").effectiveLocale).toBe("en");
    expect(resolveLocale([],{},["ja"]).preference).toBeNull();
    expect(Object.isFrozen(x)).toBe(true);
    expect(Object.isFrozen(x.availableLocales)).toBe(true);
  });
});

describe("Independent owner catalog fallback",()=>{
  const coreEnglish={"settings.language":"Language"};
  const petEnglish={"pet.title":"Pet","pet.open":"Open pet"};
  const otherEnglish={"board.title":"Board"};
  it("follows the effective app locale only where the owner supplies it",()=>{
    const app=resolveLocale(["ja"],"en","ja");
    expect(resolveMessage("settings.language",coreEnglish,{ja:{"settings.language":"Japanese language label"}},app.effectiveLocale)).toBe("Japanese language label");
    const pet={ja:{"pet.title":"Japanese pet label"}};
    expect(resolveMessage("pet.title",petEnglish,pet,app.effectiveLocale)).toBe("Japanese pet label");
    expect(resolveMessage("pet.open",petEnglish,pet,app.effectiveLocale)).toBe("Open pet");
    expect(resolveMessage("board.title",otherEnglish,{},app.effectiveLocale)).toBe("Board");
    expect(resolveMessage("pet.title",petEnglish,pet,"en")).toBe("Pet");
    expect(resolveMessage("pet.title",petEnglish,pet,"ja-JP")).toBe("Pet");
  });
  it("requires own English entries and does not resolve inherited or unrelated keys",()=>{
    expect(()=>resolveMessage("board.title",petEnglish,{ja:{"board.title":"other"}}, "ja")).toThrow("Missing required English message");
    expect(()=>resolveMessage("toString",petEnglish,{}, "en")).toThrow("Missing required English message");
    const inherited=Object.create({"pet.title":"inherited"});
    expect(resolveMessage("pet.title",petEnglish,{ja:inherited}, "ja")).toBe("Pet");
    expect(resolveMessage("pet.title",petEnglish,{ja:{"pet.title":" "}}, "ja")).toBe("Pet");
    expect(()=>resolveMessage("pet.title",{"pet.title":""},{ja:{"pet.title":"other"}}, "ja")).toThrow("Missing required English message");
    expect(resolveMessage("pet.title",petEnglish,{en:{"pet.title":"override"}}, "en")).toBe("Pet");
  });
});
