import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ADMIN_BOTS_CATALOG, AdminBotsTab } from "./AdminBotsTab";

describe("LOC-06 AdminBotsTab module-owned localization", () => {
  it("renders English baseline, falls back to English for unsupported locales, and preserves Russian compatibility", () => {
    expect(Object.keys(ADMIN_BOTS_CATALOG.en).length).toBeGreaterThan(55);

    const baseProps = {
      isOpen: true,
      token: "synthetic-token",
      channels: [{ channel_id: "c1", name: "general", type: "text" }],
    };

    const enHtml = renderToStaticMarkup(<AdminBotsTab {...baseProps} locale="en" />);
    expect(enHtml).toContain("Total bots:");
    expect(enHtml).toContain("Create chat bot");
    expect(enHtml).toContain("Chat bots (0)");
    expect(enHtml).toContain("No chat bots have been created yet.");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(<AdminBotsTab {...baseProps} locale="ja" />);
    expect(jaHtml).toContain("Create chat bot");
    expect(jaHtml).toContain("No chat bots have been created yet.");
    expect(jaHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const defaultHtml = renderToStaticMarkup(<AdminBotsTab {...baseProps} />);
    expect(defaultHtml).toContain("Create chat bot");
    expect(defaultHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const ruHtml = renderToStaticMarkup(<AdminBotsTab {...baseProps} locale="ru" />);
    expect(ruHtml).toContain("Всего ботов:");
    expect(ruHtml).toContain("Создать чат-бота");
    expect(ruHtml).toContain("Чат-боты пока не созданы.");
  });
});
