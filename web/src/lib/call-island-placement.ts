export type IslandBounds = { left: number; right: number; top: number; bottom: number };
export type IslandSnapX = "left" | "right" | "composer-left" | "composer-right" | "panel-left";
export type IslandSnapY = "header" | "bottom" | "composer";
export type IslandPosition = {
  x: number; y: number;
  edgeX: "left" | "right" | null;
  edgeY: "top" | "bottom" | null;
  snapX?: IslandSnapX;
  snapY?: IslandSnapY;
};
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));

export function defaultIslandPosition(b: IslandBounds): IslandPosition {
  return { x: (b.left + b.right) / 2, y: b.top, edgeX: null, edgeY: "top" };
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


export const floatingPlacementKey = (accountId: string, surface: "island" | "pip" | "incoming") =>
  "hc_floating_placement_v1:" + encodeURIComponent(accountId) + ":" + surface;

export function parseFloatingPlacement(raw: unknown): IslandPosition | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const p = raw as Partial<IslandPosition>;
  if (typeof p.x !== "number" || typeof p.y !== "number" ||
      !Number.isFinite(p.x) || !Number.isFinite(p.y) || Math.abs(p.x) > 100000 || Math.abs(p.y) > 100000) return null;
  const result: IslandPosition = {x:p.x,y:p.y,edgeX:p.edgeX==="left"||p.edgeX==="right"?p.edgeX:null,
    edgeY:p.edgeY==="top"||p.edgeY==="bottom"?p.edgeY:null};
  if (p.snapX && ["left","right","composer-left","composer-right","panel-left"].includes(p.snapX)) result.snapX = p.snapX;
  if (p.snapY && ["header","bottom","composer"].includes(p.snapY)) result.snapY = p.snapY;
  return result;
}

export function loadFloatingPlacement(accountId: string | undefined, surface: "island" | "pip" | "incoming"): IslandPosition | null {
  if (!accountId || typeof window === "undefined") return null;
  try { return parseFloatingPlacement(JSON.parse(localStorage.getItem(floatingPlacementKey(accountId,surface)) ?? "null")); }
  catch { return null; }
}

export function saveFloatingPlacement(accountId: string | undefined, surface: "island" | "pip" | "incoming", position: IslandPosition | null) {
  if (!accountId || typeof window === "undefined") return;
  try {
    const key = floatingPlacementKey(accountId,surface);
    const valid = parseFloatingPlacement(position);
    if (valid) localStorage.setItem(key,JSON.stringify(valid));
    else localStorage.removeItem(key);
  } catch {}
}


/** Rectangles are in stage-local coordinates. Regions describe valid top-left
 * positions, after excluding the pill footprint around occupied controls. */
type OccupiedRect = {left:number;right:number;top:number;bottom:number};
export type IslandGeometry = {
  bounds: IslandBounds;
  primary: IslandBounds;
  regions: IslandBounds[];
  width: number;
  height: number;
  composer?: OccupiedRect;
  panel?: OccupiedRect;
};

export function createIslandGeometry(bounds: IslandBounds, primary: IslandBounds, width: number, height: number,
  composer?: OccupiedRect, panel?: OccupiedRect, additionalObstacles: readonly OccupiedRect[] = []): IslandGeometry {
  let regions = [bounds];
  for (const obstacle of [composer,panel,...additionalObstacles]) {
    if (!obstacle || obstacle.right <= obstacle.left || obstacle.bottom <= obstacle.top) continue;
    const block = {left:obstacle.left-width-8,right:obstacle.right+8,top:obstacle.top-height-8,bottom:obstacle.bottom+8};
    regions = regions.flatMap(r => {
      if (r.right <= block.left || r.left >= block.right || r.bottom <= block.top || r.top >= block.bottom) return [r];
      const result: IslandBounds[] = [];
      if (block.left >= r.left) result.push({...r,right:Math.min(r.right,block.left)});
      if (block.right <= r.right) result.push({...r,left:Math.max(r.left,block.right)});
      const left = Math.max(r.left,block.left), right = Math.min(r.right,block.right);
      if (block.top >= r.top) result.push({left,right,top:r.top,bottom:Math.min(r.bottom,block.top)});
      if (block.bottom <= r.bottom) result.push({left,right,top:Math.max(r.top,block.bottom),bottom:r.bottom});
      return result;
    });
  }
  return {bounds,primary,regions:regions.length ? regions : [primary],width,height,composer,panel};
}

function project(g: IslandGeometry, x: number, y: number) {
  let best = {x:clamp(x,g.primary.left,g.primary.right),y:clamp(y,g.primary.top,g.primary.bottom)};
  let distance = Infinity;
  for (const r of g.regions) {
    const point = {x:clamp(x,r.left,r.right),y:clamp(y,r.top,r.bottom)};
    const d = (point.x-x)**2+(point.y-y)**2;
    if (d < distance) {best=point;distance=d;}
  }
  return best;
}

const MAGNET = 24;
export function islandMagnet<K extends string>(value:number, targets:Partial<Record<K,number>>) {
  let key:K|undefined, distance=MAGNET, target=value;
  for (const [k,v] of Object.entries(targets) as [K,number][]) {
    const d = Math.abs(value-v);
    if (d < distance) {key=k;distance=d;target=v;}
  }
  // Exact RC9 attraction curve. A drag remains continuous; release snaps.
  return {key,target,preview:value+(target-value)*.52*(1-distance/MAGNET)**2};
}

function targets(g:IslandGeometry,x:number,y:number) {
  const b=g.bounds;
  const xs:Partial<Record<IslandSnapX,number>>={left:b.left,right:b.right};
  const ys:Partial<Record<IslandSnapY,number>>={header:b.top,bottom:b.bottom};
  const c=g.composer, p=g.panel;
  if (c) {
    const above=c.top-g.height-8;
    if (x+g.width>c.left-8+.1 && x<c.right+8-.1) {
      delete ys.bottom;
      if (above>=b.top && above<=b.bottom) ys.composer=above;
    }
    if(y+g.height>=c.top-65) {
      const left=c.left-g.width-8, right=c.right+8;
      if(left>=b.left && left<=b.right) xs["composer-left"]=left;
      if(right>=b.left && right<=b.right) xs["composer-right"]=right;
    }
  }
  if(p && p.left-g.width-8>=b.left && p.left-g.width-8<=b.right &&
    y+g.height+MAGNET>p.top && y<p.bottom) xs["panel-left"]=p.left-g.width-8;
  // Never magnetize to a coordinate that would intersect another obstacle.
  for(const key of Object.keys(xs) as IslandSnapX[]) {
    if(Math.abs(project(g,xs[key]!,y).x-xs[key]!)>.1 ||
      Math.abs(project(g,xs[key]!,y).y-y)>.1) delete xs[key];
  }
  for(const key of Object.keys(ys) as IslandSnapY[]) {
    const point=project(g,x,ys[key]!);
    if(Math.abs(point.x-x)>.1 || Math.abs(point.y-ys[key]!)>.1) delete ys[key];
  }
  return {xs,ys};
}

export function previewIslandPosition(g:IslandGeometry,x:number,y:number,release=false):IslandPosition {
  const p=project(g,x,y);
  const xMagnet=islandMagnet(p.x,targets(g,p.x,p.y).xs);
  const nextX=release?xMagnet.target:xMagnet.preview;
  const yMagnet=islandMagnet(p.y,targets(g,nextX,p.y).ys);
  const next=project(g,nextX,release?yMagnet.target:yMagnet.preview);
  const snapX=release&&Math.abs(next.x-xMagnet.target)<.1?xMagnet.key:undefined;
  const snapY=release&&Math.abs(next.y-yMagnet.target)<.1?yMagnet.key:undefined;
  return {...next,edgeX:snapX==="left"||snapX==="right"?snapX:null,
    edgeY:snapY==="header"?"top":snapY==="bottom"||snapY==="composer"?"bottom":null,
    ...(snapX?{snapX}:{}),...(snapY?{snapY}:{})};
}

export function restoreIslandPosition(g:IslandGeometry,p:IslandPosition):IslandPosition {
  const {bounds:b,composer:c}=g;
  // Legacy edge affinities retain their primary-column semantics. New
  // semantic targets are independent of transient viewport clamping.
  const sx=p.snapX, sy=p.snapY;
  const baseX=p.edgeX?g.primary[p.edgeX]:p.x;
  const baseY=p.edgeY?g.primary[p.edgeY]:p.y;
  let y=sy==="header"?b.top:sy==="bottom"?b.bottom:sy==="composer"&&c?c.top-g.height-8:baseY;
  let x=sx==="left"?b.left:sx==="right"?b.right:sx==="composer-left"&&c?c.left-g.width-8:
    sx==="composer-right"&&c?c.right+8:sx==="panel-left"&&g.panel?g.panel.left-g.width-8:baseX;
  const projected=project(g,x,y);
  return {...p,...projected};
}

/** Keyboard changes only the requested axis. Keep the unmodified axis's
 * durable intent even if the currently painted position is constrained. */
export function moveIslandAxis(
  geometry: IslandGeometry,
  committed: IslandPosition | null,
  painted: IslandPosition,
  axis: "x" | "y",
  direction: -1 | 1,
  snap: boolean,
): IslandPosition {
  const prior = committed ?? painted;
  const next: IslandPosition = axis === "x"
    ? { ...prior, x: painted.x + direction * 16, edgeX: snap ? (direction < 0 ? "left" : "right") : null }
    : { ...prior, y: painted.y + direction * 16, edgeY: snap ? (direction < 0 ? "top" : "bottom") : null };
  if (axis === "x") delete next.snapX;
  else delete next.snapY;
  const visible = restoreIslandPosition(geometry, next);
  // Projection can send a 16px step inside an obstacle straight back
  // to its near edge. Continue to the nearest legal interval along the
  // same painted axis, without replacing the other axis's saved intent.
  if (!snap && (visible[axis] - painted[axis]) * direction <= 0.1) {
    const other = axis === "x" ? "y" : "x";
    const candidates = geometry.regions.flatMap(region => {
      const [crossMin, crossMax] = axis === "x" ? [region.top, region.bottom] : [region.left, region.right];
      if (painted[other] < crossMin || painted[other] > crossMax) return [];
      const [lo, hi] = axis === "x" ? [region.left, region.right] : [region.top, region.bottom];
      const coordinate = clamp(next[axis], lo, hi);
      return (coordinate - painted[axis]) * direction > 0.1 ? [coordinate] : [];
    }).sort((a, b) => direction * (a - b));
    for (const coordinate of candidates) {
      const candidate = { ...next, [axis]: coordinate };
      const projected = restoreIslandPosition(geometry, candidate);
      if (Math.abs(projected[axis] - coordinate) <= 0.1 &&
          Math.abs(projected[other] - painted[other]) <= 0.1) return candidate;
    }
  }
  // Only constrain the axis the user explicitly moved, never the other.
  return axis === "x" ? { ...next, x: visible.x } : { ...next, y: visible.y };
}

/** Prefer the opposite edge for an unsolicited offer. Retain the exact
 * requested position whenever possible; do not persist collision avoidance. */
export function defaultIncomingPosition(g: IslandGeometry, active: boolean): IslandPosition {
  const b = g.primary;
  const x = (b.left + b.right) / 2;
  const first = active ? b.bottom : b.top;
  const second = active ? b.top : b.bottom;
  const fits = (y: number) => g.regions.some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  const y = fits(first) ? first : fits(second) ? second : first;
  return { ...project(g, x, y), edgeX: null, edgeY: null };
}
