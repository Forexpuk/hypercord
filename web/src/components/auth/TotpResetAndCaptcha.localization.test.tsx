import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import CaptchaPage from "@/app/captcha/page";
import { TotpResetSetupModal } from "./TotpResetSetupModal";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";

describe("CaptchaPage and TotpResetSetupModal localization", () => {
  it("renders CaptchaPage in English, partial Japanese fallback and legacy Russian", () => {
    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <CaptchaPage />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("Security check");
    expect(enHtml).toContain("Preparing security check…");
    expect(enHtml).toContain("HyperCord does not gain access to the contents of your messages.");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: { "auth.captcha.subtitle": "セキュリティ確認" },
        })}
      >
        <CaptchaPage />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("セキュリティ確認");
    expect(jaHtml).toContain("Preparing security check…");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <CaptchaPage />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("Проверка безопасности");
    expect(ruHtml).toContain("Подготавливаем проверку безопасности…");
  });

  it("renders TotpResetSetupModal in English, partial Japanese fallback and legacy Russian", () => {
    const props = {
      apiFetch: async () => ({ totp_secret: "JBSWY3DPEHPK3PXP", otpauth_uri: "otpauth://totp/HyperCord:demo?secret=JBSWY3DPEHPK3PXP" }),
      token: "synthetic-token",
      onDone: () => {},
    };

    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <TotpResetSetupModal {...props} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("Bind new TOTP");
    expect(enHtml).toContain("Preparing new TOTP…");
    expect(enHtml).not.toContain('title="Copy key"');
    expect(enHtml).toContain('placeholder="Code from app (6 digits)"');
    expect(enHtml).toContain("Confirm and bind TOTP");
    expect(enHtml).not.toContain("JBSWY3DPEHPK3PXP");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: { "auth.totpReset.title": "新しい TOTP を登録" },
        })}
      >
        <TotpResetSetupModal {...props} />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("新しい TOTP を登録");
    expect(jaHtml).toContain("Confirm and bind TOTP");
    expect(jaHtml).toContain("Preparing new TOTP…");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <TotpResetSetupModal {...props} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("Привязка нового TOTP");
    expect(ruHtml).toContain("Подготовка нового TOTP…");
    expect(ruHtml).toContain("Подтвердить и привязать TOTP");
  });
});
