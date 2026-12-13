import { describe, expect, it } from "vitest";
import { createTotpResetPrompt, isTotpResetPromptForSession } from "./totp-reset";

describe("TOTP reset enrollment prompt", () => {
  it("creates a session-bound replacement-enrollment prompt from the verification response", () => {
    expect(
      createTotpResetPrompt(
        { token: "account-A-token", userId: "account-A" },
        { totp_reset_required: true },
      ),
    ).toEqual({ sessionToken: "account-A-token", userId: "account-A" });
  });

  it("does not create an enrollment prompt when the response does not require a reset", () => {
    expect(createTotpResetPrompt({ token: "account-A-token", userId: "account-A" }, {})).toBeNull();
    expect(
      createTotpResetPrompt(
        { token: "account-A-token", userId: "account-A" },
        { totp_reset_required: false },
      ),
    ).toBeNull();
  });

  it("rejects an incomplete session identity when reset enrollment is required", () => {
    expect(() => createTotpResetPrompt({ token: "", userId: "account-A" }, { totp_reset_required: true })).toThrow(
      "authenticated session identity",
    );
    expect(() => createTotpResetPrompt({ token: "account-A-token", userId: "" }, { totp_reset_required: true })).toThrow(
      "authenticated session identity",
    );
  });
});


describe("TOTP reset prompt session binding", () => {
  const prompt = { sessionToken: "account-A-token", userId: "account-A" };

  it("shows a prompt only for its exact authenticated session", () => {
    expect(isTotpResetPromptForSession(prompt, { token: "account-A-token", userId: "account-A" })).toBe(true);
    expect(isTotpResetPromptForSession(prompt, { token: "account-B-token", userId: "account-B" })).toBe(false);
    expect(isTotpResetPromptForSession(prompt, { token: "account-A-token", userId: "account-B" })).toBe(false);
    expect(isTotpResetPromptForSession(prompt, null)).toBe(false);
    expect(isTotpResetPromptForSession(null, { token: "account-A-token", userId: "account-A" })).toBe(false);
  });
});
