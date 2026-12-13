import { describe, expect, it } from "vitest";
import {
  getWebSocketReconnectDelay,
  MAX_WEBSOCKET_RECONNECT_DELAY_MS,
  shouldRetryTransientFailure,
} from "./reconnect-backoff";

describe("getWebSocketReconnectDelay", () => {
  it("applies exponential backoff with bounded jitter", () => {
    expect(getWebSocketReconnectDelay(0, 0)).toBe(500);
    expect(getWebSocketReconnectDelay(0, 0.999)).toBe(1_499);
    expect(getWebSocketReconnectDelay(1, 0.5)).toBe(2_000);
    expect(getWebSocketReconnectDelay(5, 0.999)).toBe(
      MAX_WEBSOCKET_RECONNECT_DELAY_MS,
    );
    expect(getWebSocketReconnectDelay(100, 0)).toBe(15_000);
  });

  it("rejects invalid attempts and jitter values", () => {
    for (const attempt of [-1, 1.5, Number.NaN]) {
      expect(() => getWebSocketReconnectDelay(attempt, 0.5)).toThrow(
        RangeError,
      );
    }
    for (const jitter of [-0.1, 1, Number.NaN]) {
      expect(() => getWebSocketReconnectDelay(0, jitter)).toThrow(RangeError);
    }
  });
});


describe("shouldRetryTransientFailure", () => {
  it("retries transient HTTP statuses and browser transport failures", () => {
    for (const status of [408, 409, 425, 429, 500, 502, 503, 504]) {
      expect(shouldRetryTransientFailure(Object.assign(new Error("request failed"), { status }))).toBe(true);
    }
    expect(shouldRetryTransientFailure(new TypeError("Failed to fetch"))).toBe(true);
    expect(shouldRetryTransientFailure(Object.assign(new Error("aborted"), { name: "AbortError" }))).toBe(true);
  });

  it("does not retry deterministic client and authorization failures", () => {
    for (const status of [400, 401, 403, 404, 422]) {
      expect(shouldRetryTransientFailure(Object.assign(new Error("request rejected"), { status }))).toBe(false);
    }
    expect(shouldRetryTransientFailure(new Error("invalid signed grant"))).toBe(false);
    expect(shouldRetryTransientFailure(null)).toBe(false);
  });
});
