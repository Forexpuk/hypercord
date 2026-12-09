import { describe, expect, it } from "vitest";
import { CORE_ENGLISH, LEGACY_RUSSIAN, createCoreMessageLookup, type CoreMessageKey } from "./core-messages";

describe("Embedded Core settings catalog", () => {
  it("defines non-empty matching English and transitional Russian coverage", () => {
    expect(Object.keys(CORE_ENGLISH)).toHaveLength(45);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.shell.")).sort()).toEqual([
      "settings.shell.autosave",
      "settings.shell.categories",
      "settings.shell.close",
      "settings.shell.description",
      "settings.shell.saved",
      "settings.shell.tab.mcp",
      "settings.shell.tab.media",
      "settings.shell.tab.monitor",
      "settings.shell.tab.security",
      "settings.shell.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.appearance.")).sort()).toEqual([
      "settings.appearance.compact",
      "settings.appearance.compact.help",
      "settings.appearance.description",
      "settings.appearance.layout.hint",
      "settings.appearance.layout.reset",
      "settings.appearance.layout.restored",
      "settings.appearance.layout.title",
      "settings.appearance.seasonal",
      "settings.appearance.seasonal.help",
      "settings.appearance.smoothScroll",
      "settings.appearance.smoothScroll.help",
      "settings.appearance.title",
    ]);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.notifications."))).toHaveLength(17);
    expect(Object.keys(CORE_ENGLISH).filter(key => key.startsWith("settings.messages.")).sort()).toEqual([
      "settings.messages.description",
      "settings.messages.enterToSend",
      "settings.messages.enterToSend.help",
      "settings.messages.quietByDefault",
      "settings.messages.quietByDefault.help",
      "settings.messages.title",
    ]);
    expect(Object.keys(LEGACY_RUSSIAN).sort()).toEqual(Object.keys(CORE_ENGLISH).sort());
    for (const key of Object.keys(CORE_ENGLISH) as CoreMessageKey[]) {
      expect(CORE_ENGLISH[key].trim()).not.toBe("");
      expect(CORE_ENGLISH[key]).not.toMatch(/[А-Яа-яЁё]/u);
      expect(createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN})(key)).toBe(LEGACY_RUSSIAN[key]);
      expect(createCoreMessageLookup("en")(key)).toBe(CORE_ENGLISH[key]);
    }
    expect(Object.isFrozen(CORE_ENGLISH)).toBe(true);
  });
  it("resolves settings shell status and accessibility labels independently", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.shell.close": "設定を閉じる", "settings.shell.saved": "保存済み"}});
    expect(t("settings.shell.close")).toBe("設定を閉じる");
    expect(t("settings.shell.saved")).toBe("保存済み");
    expect(t("settings.shell.autosave")).toBe("Autosave");
    expect(t("settings.shell.categories")).toBe("Settings categories");
  });
  it("resolves both layout reset states with per-key fallback", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.appearance.layout.restored": "既定のサイズに戻しました。"}});
    expect(t("settings.appearance.layout.hint")).toBe("Drag a boundary. Double-click to restore its default size.");
    expect(t("settings.appearance.layout.restored")).toBe("既定のサイズに戻しました。");
  });
  it("resolves Messages translations independently with English fallback", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.messages.title": "メッセージ"}});
    expect(t("settings.messages.title")).toBe("メッセージ");
    expect(t("settings.messages.quietByDefault")).toBe("Send silently by default");
    expect(t("settings.messages.enterToSend.help")).toBe("Shift + Enter inserts a line break.");
  });
  it("uses only the supplied Core catalog, with per-key English fallback", () => {
    const t = createCoreMessageLookup("ja", {ja: {"settings.notifications.title":"通知"}});
    expect(t("settings.notifications.title")).toBe("通知");
    expect(t("settings.notifications.callMode.always")).toBe("Always");
    expect(createCoreMessageLookup("ja-JP", {ja: {"settings.notifications.title":"通知"}})("settings.notifications.title")).toBe("Notifications");
    expect(() => t("plugin.example" as CoreMessageKey)).toThrow("Missing required English message");
  });
});
