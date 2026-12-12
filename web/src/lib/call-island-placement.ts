export type IslandBounds = { left: number; right: number; top: number; bottom: number };
export type IslandPosition = {
  x: number; y: number;
  edgeX: "left" | "right" | null;
  edgeY: "top" | "bottom" | null;
};
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));

export function defaultIslandPosition(b: IslandBounds): IslandPosition {
  return { x: (b.left + b.right) / 2, y: b.top, edgeX: null, edgeY: "top" };
}

export function settleIslandPosition(b: IslandBounds, p: IslandPosition, magnet = false): IslandPosition {
  const x = clamp(p.x, b.left, b.right);
  const y = clamp(p.y, b.top, b.bottom);
  let edgeX = p.edgeX, edgeY = p.edgeY;
  if (magnet) {
    const horizontal = x - b.left <= b.right - x ? "left" : "right";
    const vertical = y - b.top <= b.bottom - y ? "top" : "bottom";
    edgeX = Math.abs(x - b[horizontal]) <= 24 ? horizontal : null;
    edgeY = Math.abs(y - b[vertical]) <= 24 ? vertical : null;
  }
  return { x: edgeX ? b[edgeX] : x, y: edgeY ? b[edgeY] : y, edgeX, edgeY };
}

/** Primary conversation bounds, not the entire application viewport. */
export function islandBounds(stage: DOMRect, panel: DOMRect, headerBottom: number, composerTop: number, width: number, height: number): IslandBounds {
  const margin = 8;
  const left = Math.max(0, panel.left - stage.left) + margin;
  const right = Math.max(left, Math.min(stage.right, panel.right) - stage.left - width - margin);
  const top = Math.max(margin, Math.ceil(headerBottom - stage.top) + 5);
  const bottom = Math.max(top, Math.min(stage.bottom, composerTop) - stage.top - height - margin);
  return { left, right, top, bottom };
}


export const floatingPlacementKey = (accountId: string, surface: "island" | "pip") =>
  "hc_floating_placement_v1:" + encodeURIComponent(accountId) + ":" + surface;

export function parseFloatingPlacement(raw: unknown): IslandPosition | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Partial<IslandPosition>;
  if (typeof p.x !== "number" || typeof p.y !== "number" ||
      !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 100000 || Math.abs(p.y) > 100000) return null;
  return {x:p.x,y:p.y,edgeX:p.edgeX==="left"||p.edgeX==="right"?p.edgeX:null,
    edgeY:p.edgeY==="top"||p.edgeY==="bottom"?p.edgeY:null};
}

export function loadFloatingPlacement(accountId: string | undefined, surface: "island" | "pip"): IslandPosition | null {
  if (!accountId || typeof window === "undefined") return null;
  try { return parseFloatingPlacement(JSON.parse(localStorage.getItem(floatingPlacementKey(accountId,surface)) ?? "null")); }
  catch { return null; }
}

export function saveFloatingPlacement(accountId: string | undefined, surface: "island" | "pip", position: IslandPosition | null) {
  if (!accountId || typeof window === "undefined") return;
  try {
    const key = floatingPlacementKey(accountId,surface);
    const valid = parseFloatingPlacement(position);
    if (valid) localStorage.setItem(key,JSON.stringify(valid));
    else localStorage.removeItem(key);
  } catch {}
}
