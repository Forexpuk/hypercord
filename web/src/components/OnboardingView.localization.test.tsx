import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OnboardingView } from "./OnboardingView";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";

const noopAsync = async () => {};
const noopCaptcha = async () => "grant";

describe("OnboardingView localization", () => {
  it("renders embedded English, partial Japanese fallback and legacy Russian login & TOTP setup views", () => {
    const enLogin = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <OnboardingView
          error="Raw server error"
          pendingTotp={null}
          onLogin={noopAsync}
          onPasskeyLogin={noopAsync}
          onStartRegister={noopAsync}
          onStartSetup={noopAsync}
          onVerifyTotp={noopAsync}
          onCompleteCaptcha={noopCaptcha}
          onCancelTotp={() => {}}
        />
      </CoreMessageProvider>,
    );
    expect(enLogin).toContain("Private E2EE messenger (TOTP / Passkey)");
    expect(enLogin).toContain('aria-label="Sign-in method"');
    expect(enLogin).toContain("Username");
    expect(enLogin).toContain("Google Authenticator or recovery code");
    expect(enLogin).toContain("Sign in with Passkey / Biometrics");
    expect(enLogin).toContain("End-to-end encryption (E2EE)");
    expect(enLogin).toContain("Raw server error");
    expect(enLogin).not.toMatch(/[А-Яа-яЁё]/u);

    const jaTotp = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: {
            "auth.totp.title": "Google Authenticator を連携",
            "auth.totp.back": "戻る",
          },
        })}
      >
        <OnboardingView
          error={null}
          pendingTotp={{ username: "alice", secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/HyperCord:alice" }}
          onLogin={noopAsync}
          onStartRegister={noopAsync}
          onStartSetup={noopAsync}
          onVerifyTotp={noopAsync}
          onCompleteCaptcha={noopCaptcha}
          onCancelTotp={() => {}}
        />
      </CoreMessageProvider>,
    );
    expect(jaTotp).toContain("Google Authenticator を連携");
    expect(jaTotp).toContain("戻る");
    expect(jaTotp).toContain("Verify and sign in");
    expect(jaTotp).toContain("JBSWY3DPEHPK3PXP");
    expect(jaTotp).toContain("@alice");

    const ruLogin = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <OnboardingView
          error={null}
          pendingTotp={null}
          onLogin={noopAsync}
          onPasskeyLogin={noopAsync}
          onStartRegister={noopAsync}
          onStartSetup={noopAsync}
          onVerifyTotp={noopAsync}
          onCompleteCaptcha={noopCaptcha}
          onCancelTotp={() => {}}
        />
      </CoreMessageProvider>,
    );
    expect(ruLogin).toContain("Приватный E2EE-мессенджер (TOTP / Passkey)");
    expect(ruLogin).toContain("Войти через Passkey / Биометрию");
    expect(ruLogin).toContain("Сквозное шифрование E2EE");
  });
});
