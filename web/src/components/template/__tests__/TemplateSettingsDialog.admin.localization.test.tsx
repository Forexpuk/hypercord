import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TemplateSettingsDialog } from "../TemplateSettingsDialog";
import type { TemplateUIPrefs } from "../TemplateDialogs";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, formatCoreMessage, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";
import { DEFAULT_CLIENT_SETTINGS } from "@/lib/app-types";

const SAMPLE_UI_PREFS: TemplateUIPrefs = {
  layout: "team",
  compact: false,
  seasonal: false,
  smoothScroll: true,
  enterToSend: true,
  quietByDefault: false,
  sounds: true,
};

describe("TemplateSettingsDialog admin tab localization", () => {
  it("renders admin MCP/bots/storage tab headers and subtabs in English, partial Japanese fallback and legacy Russian", () => {
    const props = {
      open: true,
      onClose: () => {},
      initialTab: "mcp" as const,
      role: "admin",
      userId: "u1",
      username: "admin",
      members: [],
      channels: [],
      uiPrefs: SAMPLE_UI_PREFS,
      onSaveUiPrefs: () => {},
      onResetLayoutSizes: () => {},
      layoutResetStatus: "hint" as const,
      clientSettings: DEFAULT_CLIENT_SETTINGS,
      onUpdateClientSettings: () => {},
    };

    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <TemplateSettingsDialog {...props} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("MCP, bots and storage");
    expect(enHtml).toContain("MCP keys");
    expect(enHtml).toContain("Bots");
    expect(enHtml).toContain("Server files");
    expect(enHtml).toContain("User permissions");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: { "settings.admin.tab.users": "ユーザー権限" },
        })}
      >
        <TemplateSettingsDialog {...props} />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("ユーザー権限");
    expect(jaHtml).toContain("Server files");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <TemplateSettingsDialog {...props} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("MCP, боты и хранилище");
    expect(ruHtml).toContain("Права пользователей");

    const en = createCoreMessageLookup("en");
    const ru = createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN });
    expect(formatCoreMessage(en, "settings.admin.files.heading", { count: 3 })).toBe("Encrypted objects (3)");
    expect(formatCoreMessage(ru, "settings.admin.files.heading", { count: 3 })).toBe("Зашифрованные объекты (3)");
    expect(formatCoreMessage(en, "settings.admin.users.httpError", { status: 403 })).toBe("Error 403");
    expect(formatCoreMessage(ru, "settings.admin.users.httpError", { status: 403 })).toBe("Ошибка 403");
  });
});
