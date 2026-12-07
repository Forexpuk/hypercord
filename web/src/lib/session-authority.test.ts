import { describe, expect, it } from "vitest";
import { isCurrentSessionRequest, sameSessionAuthority } from "./session-authority";

const a = { token: "fixture-a", userId: "a", deviceId: "device-a" };
const b = { token: "fixture-b", userId: "b", deviceId: "device-b" };

describe("session authority", () => {
  it("distinguishes login, logout, token, account and device changes", () => {
    expect(sameSessionAuthority(null, null)).toBe(true);
    expect(sameSessionAuthority(null, a)).toBe(false);
    expect(sameSessionAuthority(a, null)).toBe(false);
    expect(sameSessionAuthority(a, b)).toBe(false);
    expect(sameSessionAuthority(a, { ...a, token: b.token })).toBe(false);
    expect(sameSessionAuthority(a, { ...a, userId: b.userId })).toBe(false);
    expect(sameSessionAuthority(a, { ...a, deviceId: b.deviceId })).toBe(false);
    expect(sameSessionAuthority(a, { ...a })).toBe(true);
  });

  it("accepts only the active token in the captured generation", () => {
    expect(isCurrentSessionRequest(a.token, 1, a, 1)).toBe(true);
    expect(isCurrentSessionRequest(a.token, 1, b, 2)).toBe(false);
    expect(isCurrentSessionRequest(a.token, 1, a, 3)).toBe(false);
    expect(isCurrentSessionRequest(b.token, 3, a, 3)).toBe(false);
    expect(isCurrentSessionRequest(a.token, 1, null, 2)).toBe(false);
    expect(isCurrentSessionRequest("", 1, a, 1)).toBe(false);
    expect(isCurrentSessionRequest(undefined, 1, a, 1)).toBe(false);
  });
});
