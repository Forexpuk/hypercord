import { describe, expect, it, vi } from "vitest";
import { fetchTotpResetPrompt } from "./totp-reset";

describe("TOTP reset enrollment prompt", () => {
  it("fetches the replacement authenticator challenge with the newly issued session", async () => {
    const apiFetch = vi.fn(async () => ({ totp_secret: "synthetic-secret", otpauth_uri: "otpauth://totp/HyperCord:test" }));

    await expect(fetchTotpResetPrompt(apiFetch, "session-token")).resolves.toEqual({
      secret: "synthetic-secret",
      uri: "otpauth://totp/HyperCord:test",
      code: "",
    });
    expect(apiFetch).toHaveBeenCalledWith("/api/users/me/totp/setup", { method: "POST" }, "session-token");
  });

  it("rejects missing credentials and malformed setup responses", async () => {
    const apiFetch = vi.fn(async () => ({ totp_secret: "", otpauth_uri: "" }));
    await expect(fetchTotpResetPrompt(apiFetch, "")).rejects.toThrow("authenticated session");
    await expect(fetchTotpResetPrompt(apiFetch, "session-token")).rejects.toThrow("valid TOTP enrollment challenge");
  });
});
