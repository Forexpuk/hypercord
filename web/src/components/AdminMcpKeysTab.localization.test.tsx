import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ADMIN_MCP_KEYS_CATALOG, AdminMcpKeysTab } from "./AdminMcpKeysTab";

describe("LOC-06 AdminMcpKeysTab module-owned localization", () => {
  it("renders English baseline, falls back to English for unsupported locales, and preserves Russian compatibility", () => {
    expect(Object.keys(ADMIN_MCP_KEYS_CATALOG.en).length).toBeGreaterThan(60);

    const baseProps = {
      isOpen: true,
      token: "synthetic-token",
      currentUserId: "u1",
      members: [{ user_id: "u1", username: "admin", role: "admin", is_bot: false }],
      channels: [{ channel_id: "c1", name: "general", type: "text" }],
    };

    const enHtml = renderToStaticMarkup(<AdminMcpKeysTab {...baseProps} locale="en" />);
    expect(enHtml).toContain("Total keys:");
    expect(enHtml).toContain("Show revoked");
    expect(enHtml).toContain("Issue new MCP key");
    expect(enHtml).toContain("Create MCP key");
    expect(enHtml).toContain("Issued keys (0)");
    expect(enHtml).toContain("No active MCP keys.");

    const jaHtml = renderToStaticMarkup(<AdminMcpKeysTab {...baseProps} locale="ja" />);
    expect(jaHtml).toContain("Issue new MCP key");
    expect(jaHtml).toContain("Create MCP key");

    const defaultHtml = renderToStaticMarkup(<AdminMcpKeysTab {...baseProps} />);
    expect(defaultHtml).toContain("Issue new MCP key");
    expect(defaultHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const ruHtml = renderToStaticMarkup(<AdminMcpKeysTab {...baseProps} locale="ru" />);
    expect(ruHtml).toContain("Выпустить новый MCP-ключ");
    expect(ruHtml).toContain("Создать MCP-ключ");
    expect(ruHtml).toContain("Нет активных MCP-ключей.");
  });
});
