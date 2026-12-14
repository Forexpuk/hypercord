import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";
import { TemplateAvatar, memberDisplayName } from "./TemplateAvatar";

describe("TemplateAvatar fallback localization", () => {
  it("renders the English anonymous avatar in the default context", () => {
    const html = renderToStaticMarkup(<TemplateAvatar />);
    expect(html).toContain(">US</span>");
    expect(html).not.toContain(">ПО</span>");
  });

  it("uses translated fallback initials without changing the anonymous colour", () => {
    const render = (locale: string, catalogs = {}) => renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}><TemplateAvatar member={{}} /></CoreMessageProvider>,
    );
    const en = render("en");
    const ja = render("ja", { ja: { "workspace.roster.fallback": "利用者" } });
    expect(ja).toContain(">利用</span>");
    expect(render("ja")).toBe(en);
    expect(ja.match(/background:[^;]+/)?.[0]).toBe(en.match(/background:[^;]+/)?.[0]);
  });

  it("uses the first nonblank name and the localized fallback for blank members", () => {
    expect(memberDisplayName({ display_name: "  ", username: " Alice " }, "User")).toBe("Alice");
    expect(memberDisplayName({ display_name: " Alice ", username: "other" }, "User")).toBe("Alice");
    expect(memberDisplayName({ display_name: "", username: "Alice" }, "User")).toBe("Alice");
    expect(memberDisplayName({ display_name: " \t ", username: "  " }, "User")).toBe("User");
    const member = { display_name: "  ", username: "  " };
    const en = renderToStaticMarkup(<TemplateAvatar member={member} />);
    const ja = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ja", { ja: { "workspace.roster.fallback": "利用者" } })}>
        <TemplateAvatar member={member} />
      </CoreMessageProvider>,
    );
    expect(en).toContain(">US</span>");
    expect(ja).toContain(">利用</span>");
    expect(ja.match(/background:[^;]+/)?.[0]).toBe(en.match(/background:[^;]+/)?.[0]);
  });

  it("keeps explicit names and legacy display-name behavior literal", () => {
    expect(memberDisplayName(undefined)).toBe("Пользователь");
    const en = renderToStaticMarkup(<TemplateAvatar name="Alice" />);
    const ru = renderToStaticMarkup(<CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}><TemplateAvatar name="Alice" /></CoreMessageProvider>);
    expect(en).toBe(ru);
    expect(en).toContain(">AL</span>");
    expect(renderToStaticMarkup(<CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}><TemplateAvatar /></CoreMessageProvider>)).toContain(">ПО</span>");
  });
});
