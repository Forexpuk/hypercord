import { describe, expect, it } from "vitest";
import { resolveScrollLevel, scrollPreferencePatch, wheelDecay, latestDuration, isScrollLevel } from "./scroll-preferences";

describe("RC9 scroll profiles", () => {
  it("migrates the legacy boolean and defaults safely", () => {
    expect(resolveScrollLevel({ smoothScroll: false })).toBe("off");
    expect(resolveScrollLevel({ smoothScroll: true })).toBe("medium");
    expect(resolveScrollLevel({})).toBe("medium");
    for (const value of ["constructor", "__proto__", 0, null, "invalid"]) {
      expect(isScrollLevel(value)).toBe(false);
      expect(resolveScrollLevel({ scrollLevel: value, smoothScroll: false })).toBe("off");
    }
  });
  it("uses valid explicit levels and retains the boolean compatibility field", () => {
    for (const level of ["off", "low", "medium", "high"] as const) {
      const patch = scrollPreferencePatch(level);
      expect(resolveScrollLevel(patch)).toBe(level);
      expect(patch.smoothScroll).toBe(level !== "off");
      expect(resolveScrollLevel({ scrollLevel: level, smoothScroll: !patch.smoothScroll })).toBe(level);
    }
  });
  it("matches the RC9 exponential wheel constants and elapsed-time cap", () => {
    for (const [level, ms] of [["low", 28], ["medium", 54], ["high", 105]] as const) {
      expect(wheelDecay(level, 16)).toBeCloseTo(1 - Math.exp(-16 / ms));
      expect(wheelDecay(level, 200)).toBe(wheelDecay(level, 34));
      expect(wheelDecay(level, 0)).toBe(0);
    }
    expect(wheelDecay("low", 16)).toBeGreaterThan(wheelDecay("medium", 16));
    expect(wheelDecay("medium", 16)).toBeGreaterThan(wheelDecay("high", 16));
  });
  it("matches RC9 latest-message timing across distances and levels", () => {
    expect(latestDuration("off", 2000, 400)).toBe(0);
    expect(latestDuration("medium", 0, 400)).toBe(260);
    expect(latestDuration("medium", 1e9, 400)).toBe(560);
    expect(latestDuration("low", 2000, 400)).toBeCloseTo(latestDuration("medium", 2000, 400) * 0.7);
    expect(latestDuration("high", 2000, 400)).toBeCloseTo(latestDuration("medium", 2000, 400) * 1.5);
  });
});
