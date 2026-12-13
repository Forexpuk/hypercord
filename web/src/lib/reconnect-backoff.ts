export const MAX_WEBSOCKET_RECONNECT_DELAY_MS = 30_000;

const BASE_WEBSOCKET_RECONNECT_DELAY_MS = 1_000;
const MAX_BACKOFF_EXPONENT = 5;

export function getWebSocketReconnectDelay(
  attempt: number,
  randomValue = Math.random(),
): number {
  if (!Number.isSafeInteger(attempt) || attempt < 0) {
    throw new RangeError("Reconnect attempt must be a non-negative integer.");
  }
  if (!Number.isFinite(randomValue) || randomValue < 0 || randomValue >= 1) {
    throw new RangeError("Reconnect jitter must be in the range [0, 1).");
  }

  const exponent = Math.min(attempt, MAX_BACKOFF_EXPONENT);
  const baseDelay = Math.min(
    MAX_WEBSOCKET_RECONNECT_DELAY_MS,
    BASE_WEBSOCKET_RECONNECT_DELAY_MS * 2 ** exponent,
  );
  return Math.min(
    MAX_WEBSOCKET_RECONNECT_DELAY_MS,
    Math.floor(baseDelay * (0.5 + randomValue)),
  );
}

export function shouldRetryTransientFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("status" in error) {
    const status = (error as { status?: unknown }).status;
    return typeof status === "number" &&
      (status === 408 || status === 409 || status === 425 || status === 429 || status >= 500);
  }
  return error instanceof TypeError ||
    ("name" in error && (error as { name?: unknown }).name === "AbortError");
}
