export interface TotpResetPromptData {
  secret: string;
  uri: string;
  code: string;
}

type AuthApiFetch = (path: string, opts?: RequestInit, token?: string) => Promise<Record<string, unknown>>;

export async function fetchTotpResetPrompt(
  apiFetch: AuthApiFetch,
  sessionToken: string,
): Promise<TotpResetPromptData> {
  if (!sessionToken) throw new Error("An authenticated session is required to reset TOTP.");
  const result = await apiFetch("/api/users/me/totp/setup", { method: "POST" }, sessionToken);
  if (typeof result.totp_secret !== "string" || !result.totp_secret ||
      typeof result.otpauth_uri !== "string" || !result.otpauth_uri) {
    throw new Error("The server did not return a valid TOTP enrollment challenge.");
  }
  return { secret: result.totp_secret, uri: result.otpauth_uri, code: "" };
}
