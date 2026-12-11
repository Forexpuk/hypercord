import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PERSISTED_PLUGIN_MANIFEST_DEFAULTS, PluginsDialog } from "../TemplateDialogs";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, formatCoreMessage, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";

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

  it("localizes module cards while preserving module-supplied names and descriptions", () => {
    const sampleMod = {
      module_id: "community.tool",
      kind: "client" as const,
      version: "1.0.0",
      builtin: false,
      enabled: true,
      status: "active" as const,
      install_scope: "local" as const,
      settings: {},
      manifest: {
        id: "community.tool",
        name: "My Tool {name}",
        description: "Literal description",
        version: "1.0.0",
        kind: "client" as const,
        api_version: "2.0",
        permissions: ["ui:rail" as const],
        entrypoints: { client: { slot: "modal" as const, view_type: "declarative" as const } },
      },
    };
    const cardProps = {
      open: true,
      onClose: () => {},
      isAdmin: true,
      modules: [sampleMod],
      onSetModuleLocallyDisabled: () => {},
      onUpdateModule: async () => {},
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
        <PluginsDialog {...cardProps} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("My Tool {name}");
    expect(enHtml).toContain("Literal description");
    expect(enHtml).toContain('title="Open My Tool {name}"');
    expect(enHtml).toContain("personal");
    expect(enHtml).toContain('aria-label="Hide My Tool {name} on this device"');
    expect(enHtml).toContain('aria-label="Pin My Tool {name}"');
    expect(enHtml).toContain('aria-label="Update My Tool {name}"');
    expect(enHtml).toContain('aria-label="Remove My Tool {name}"');
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <PluginsDialog {...cardProps} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain('title="Открыть My Tool {name}"');
    expect(ruHtml).toContain("личный");
    expect(ruHtml).toContain('aria-label="Удалить My Tool {name}"');
  });

  it("formats install and update feedback messages across English, partial Japanese fallback and legacy Russian", () => {
    const en = createCoreMessageLookup("en");
    const ja = createCoreMessageLookup("ja", {
      ja: {
        "dialogs.plugins.install.submitServer": "作成",
        "dialogs.plugins.update.heading": "パッケージ更新: {id} (v{version})",
      },
    });
    const ru = createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN });

    expect(formatCoreMessage(en, "dialogs.plugins.install.serverInstalledFeedback", { name: "Mod {x}", kind: "hybrid" })).toBe(
      "Module “Mod {x}” (hybrid) installed on server",
    );
    expect(formatCoreMessage(en, "dialogs.plugins.update.updatedFeedback", { id: "community.mod", version: "2.1.0" })).toBe(
      "Package “community.mod” updated to v2.1.0 (compatible settings preserved)",
    );
    expect(ja("dialogs.plugins.install.submitServer")).toBe("作成");
    expect(ja("dialogs.plugins.install.scopeServer")).toBe("On server (for everyone)");
    expect(formatCoreMessage(ja, "dialogs.plugins.update.heading", { id: "community.mod", version: "2.1.0" })).toBe(
      "パッケージ更新: community.mod (v2.1.0)",
    );
    expect(formatCoreMessage(ru, "dialogs.plugins.install.localInstalledFeedback", { name: "Notes" })).toBe(
      "Личный client-плагин «Notes» установлен на это устройство",
    );
    expect(formatCoreMessage(ru, "dialogs.plugins.update.heading", { id: "community.mod", version: "2.1.0" })).toBe(
      "ОБНОВЛЕНИЕ ПАКЕТА: community.mod (v2.1.0)",
    );
  });
});

describe("persisted plugin manifest defaults", () => {
  it("uses stable non-localized values for generated manifest metadata", () => {
    expect(PERSISTED_PLUGIN_MANIFEST_DEFAULTS).toEqual({
      description: "Third-party HyperCord module",
      declarativeMarkdown: "Installed module uses Core API v2.0.",
      pingActionLabel: "Check server (ping)",
    });
  });
});
