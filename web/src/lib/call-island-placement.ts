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
