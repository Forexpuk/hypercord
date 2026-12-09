import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PluginsDialog } from "../TemplateDialogs";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";

describe("PluginsDialog shell localization", () => {
  it("renders English, partial Japanese fallback and legacy Russian shell, tabs and alerts", () => {
    const baseProps = {
      open: true,
      onClose: () => {},
      isAdmin: true,
      modules: [],
      registryState: "error" as const,
      registryError: null,
      onRefreshModules: async () => {},
      pinnedIds: [],
      onTogglePin: () => {},
      onOpenModule: () => {},
      onSetModuleEnabled: async () => {},
      onInstallModule: async () => {},
      onUninstallModule: async () => {},
      onUpdateModuleSettings: async () => {},
    };

    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <PluginsDialog {...baseProps} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("Plugins");
    expect(enHtml).toContain('aria-label="Close plugins"');
    expect(enHtml).toContain('placeholder="Find a plugin…"');
    expect(enHtml).toContain("Public");
    expect(enHtml).toContain("Personal");
    expect(enHtml).toContain("Catalog settings");
    expect(enHtml).toContain("Module registry unavailable");
    expect(enHtml).toContain("Active plugins: 0 of 0");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: { "dialogs.plugins.title": "プラグイン", "dialogs.plugins.activeCount": "有効: {active}/{total}" },
        })}
      >
        <PluginsDialog {...baseProps} />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("プラグイン");
    expect(jaHtml).toContain("有効: 0/0");
    expect(jaHtml).toContain("Catalog settings");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <PluginsDialog {...baseProps} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("Плагины");
    expect(ruHtml).toContain("Настройки каталога");
    expect(ruHtml).toContain("Реестр модулей недоступен");
    expect(ruHtml).toContain("Активно плагинов: 0 из 0");
  });
});
