/** Timing profiles from the approved RC9 reference. */
export const SCROLL_PROFILES = {
  off: { wheel: 0, latest: 0 },
  low: { wheel: 28, latest: 0.7 },
  medium: { wheel: 54, latest: 1 },
  high: { wheel: 105, latest: 1.5 },
} as const;
export type ScrollLevel = keyof typeof SCROLL_PROFILES;

export function isScrollLevel(value: unknown): value is ScrollLevel {
  return typeof value === "string" && Object.hasOwn(SCROLL_PROFILES, value);
}

/** Legacy boolean remains a derived compatibility field for existing clients. */
export function resolveScrollLevel(prefs: { scrollLevel?: unknown; smoothScroll?: unknown }): ScrollLevel {
  return isScrollLevel(prefs.scrollLevel) ? prefs.scrollLevel : prefs.smoothScroll === false ? "off" : "medium";
}

export function scrollPreferencePatch(scrollLevel: ScrollLevel) {
  return { scrollLevel, smoothScroll: scrollLevel !== "off" };
}

export function wheelDecay(level: Exclude<ScrollLevel, "off">, elapsedMs: number): number {
  return 1 - Math.exp(-Math.max(0, Math.min(34, elapsedMs)) / SCROLL_PROFILES[level].wheel);
}

export function latestDuration(level: ScrollLevel, distance: number, viewportHeight: number): number {
  return Math.min(560, Math.max(260, 240 + Math.log2(1 + Math.max(0, distance) / Math.max(1, viewportHeight)) * 42)) * SCROLL_PROFILES[level].latest;
}
