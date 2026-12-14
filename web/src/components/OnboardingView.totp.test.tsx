import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OnboardingView } from "./OnboardingView";

describe("TOTP reset-code sign-in affordance", () => {
  it("tells existing users that an eight-digit administrator reset code is accepted", () => {
    const html = renderToStaticMarkup(
      <OnboardingView
        error={null}
        pendingTotp={null}
        onLogin={async () => {}}
        onPasskeyLogin={async () => {}}
        onStartRegister={async () => {}}
        onStartSetup={async () => {}}
        onVerifyTotp={async () => {}}
        onCompleteCaptcha={async () => ""}
        onCancelTotp={() => {}}
      />,
    );
    expect(html).toContain("Authenticator code, temporary administrator code, or recovery code");
    expect(html).toContain("6 digits, 8 digits, or recovery code");
  });
});
