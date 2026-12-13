export interface TotpResetPromptData {
  sessionToken: string;
  userId: string;
}

export interface TotpResetSessionIdentity {
  token: string;
  userId: string;
}

export interface TotpResetAuthResponse {
  totp_reset_required?: boolean;
}

// Convert the authentication response into a prompt that can only be shown
// for the session that received the reset-required response. The modal fetches
// the replacement secret separately so a stale network response cannot carry
// enrollment material across an account switch.
export function createTotpResetPrompt(
  session: TotpResetSessionIdentity,
  response: TotpResetAuthResponse,
): TotpResetPromptData | null {
  if (response.totp_reset_required !== true) return null;
  if (!session.token || !session.userId) {
    throw new Error("An authenticated session identity is required for TOTP reset enrollment.");
  }
  return { sessionToken: session.token, userId: session.userId };
}


export function isTotpResetPromptForSession(
  prompt: TotpResetPromptData | null,
  session: TotpResetSessionIdentity | null,
): boolean {
  return !!prompt && !!session && prompt.sessionToken === session.token && prompt.userId === session.userId;
}
