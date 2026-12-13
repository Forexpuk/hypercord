import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SignedWidgetInstaller } from "../SignedWidgetInstaller";
import { SignedWidgetActivation } from "../SignedWidgetActivation";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";
import type { ModuleState } from "@/modules/contracts";

const sampleMod: ModuleState = {
  module_id: "community.signed-demo",
  kind: "client",
  version: "1.0.0",
  builtin: false,
  enabled: false,
  status: "disabled",
  install_scope: "local",
  settings: {},
  manifest: {
    id: "community.signed-demo",
    name: "Signed Widget {literal}",
    description: "Demo",
    version: "1.0.0",
    kind: "client",
    api_version: "2.0",
    permissions: ["ui:rail"],
    entrypoints: { client: { slot: "widget", view_type: "declarative" } },
  },
};

describe("SignedWidgetInstaller and SignedWidgetActivation localization", () => {
  it("renders installer in English, partial Japanese fallback and legacy Russian", () => {
    const props = {
      accountId: "acc-1",
      modules: [],
      install: async () => {},
      onCancel: () => {},
      onInstalled: () => {},
    };

    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <SignedWidgetInstaller {...props} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain('aria-label="Signed package"');
    expect(enHtml).toContain("SIGNED LOCAL PACKAGE");
    expect(enHtml).toContain("Verify signature");
    expect(enHtml).toContain("Install disabled");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: { "dialogs.signedWidget.verifyButton": "署名を検証" },
        })}
      >
        <SignedWidgetInstaller {...props} />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("署名を検証");
    expect(jaHtml).toContain("SIGNED LOCAL PACKAGE");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <SignedWidgetInstaller {...props} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("ПОДПИСАННЫЙ ЛОКАЛЬНЫЙ ПАКЕТ");
    expect(ruHtml).toContain("Проверить подпись");
    expect(ruHtml).toContain("Установить отключённым");
  });

  it("renders activation panel in English, partial Japanese fallback and legacy Russian while preserving module name", () => {
    const props = {
      mod: sampleMod,
      accountId: "acc-1",
      activate: async () => {},
      onClose: () => {},
    };

    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <SignedWidgetActivation {...props} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain('aria-label="Widget permissions"');
    expect(enHtml).toContain("Signed Widget {literal}");
    expect(enHtml).toContain("Verify key and permissions");
    expect(enHtml).toContain("Run for 5 minutes");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: { "dialogs.signedWidget.activation.launchButton": "5分間実行" },
        })}
      >
        <SignedWidgetActivation {...props} />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("5分間実行");
    expect(jaHtml).toContain("Verify key and permissions");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <SignedWidgetActivation {...props} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain('aria-label="Разрешения виджета"');
    expect(ruHtml).toContain("Проверить ключ и права");
    expect(ruHtml).toContain("Запустить на 5 минут");
  });
});
