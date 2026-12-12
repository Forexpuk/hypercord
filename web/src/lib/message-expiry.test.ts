import { describe, expect, it } from "vitest";
import { isMessageExpired, nextMessageExpiryDelay, parseMessageExpiry } from "./message-expiry";
describe("Unix-second message expiry",()=>{
  it("distinguishes no deadline from malformed explicit expiry",()=>{
    expect(parseMessageExpiry(null)).toBeUndefined();
    expect(parseMessageExpiry(undefined)).toBeUndefined();
    for(const bad of ["123",NaN,Infinity,1.5,{},Number.MAX_SAFE_INTEGER+1])expect(parseMessageExpiry(bad)).toBe(0);
    expect(isMessageExpired({expires_at:10},9999)).toBe(false);
    expect(isMessageExpired({expires_at:10},10000)).toBe(true);
    expect(isMessageExpired({},10000)).toBe(false);
  });
  it("schedules the nearest deadline and caps long browser timers",()=>{
    expect(nextMessageExpiryDelay([{},{}],1000)).toBeUndefined();
    expect(nextMessageExpiryDelay([{expires_at:10},{expires_at:5}],1000)).toBe(4000);
    expect(nextMessageExpiryDelay([{expires_at:1}],1001)).toBe(0);
    expect(nextMessageExpiryDelay([{expires_at:Number.MAX_SAFE_INTEGER}],1000)).toBe(2147483647);
  });
});
