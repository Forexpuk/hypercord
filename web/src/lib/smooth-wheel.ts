import { wheelDecay, latestDuration, type ScrollLevel } from "./scroll-preferences";

const MOTION = "(prefers-reduced-motion: reduce)";
const SURFACES = ".shell, .ctx-menu, dialog.studio-window";
const NATIVE_CONTROLS = "select, input[type=range], input[type=number]";
const CANCEL_EVENTS = ["pointerdown", "touchstart", "keydown"] as const;

// A dialog's close event can be queued until after a new gesture begins in
// another surface (or even after the same dialog reopens).
function closedDialog(event: Event): HTMLDialogElement | null {
  const target = event.target;
  return target instanceof HTMLDialogElement && !target.open ? target : null;
}

function instantScroll(el: HTMLElement, left: number, top: number) {
  if (typeof el.scrollTo === "function") {
    try { el.scrollTo({ left, top, behavior: "instant" as ScrollBehavior }); return; } catch {}
  }
  el.scrollLeft = left;
  el.scrollTop = top;
}

/** Delegate discrete wheel gestures to the innermost eligible workspace surface.
 * Preserve native precision gestures, zoom, touch, controls, RTL and overscroll boundaries. */
export function attachSmoothWheelScroll(doc: Document, level: ScrollLevel): () => void {
  if (level === "off") return () => {};
  const reduced = doc.defaultView?.matchMedia(MOTION);
  if (!reduced) return () => {};
  type AxisGlide = { position: number; target: number; lastApplied: number };
  const glides = new Map<HTMLElement, { x?: AxisGlide; y?: AxisGlide }>();
  let frame = 0;
  let stamp = 0;
  const stop = () => {
    glides.clear();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    stamp = 0;
  };
  const animate = (now: number) => {
    frame = 0;
    if (reduced.matches) { stop(); return; }
    const decay = wheelDecay(level, stamp ? now - stamp : 16);
    stamp = now;
    for (const [el, state] of glides) {
      if (!el.isConnected || !el.getClientRects().length) { glides.delete(el); continue; }
      for (const axis of ["x", "y"] as const) {
        const glide = state[axis];
        if (!glide) continue;
        const actual = axis === "x" ? el.scrollLeft : el.scrollTop;
        // A history anchor, native scroll or other operation has moved this
        // axis since our last write. Never overwrite the restored position.
        if (Math.abs(actual - glide.lastApplied) > 0.5) { delete state[axis]; continue; }
        const limit = axis === "x" ? el.scrollWidth - el.clientWidth : el.scrollHeight - el.clientHeight;
        glide.target = Math.max(0, Math.min(limit, glide.target));
        const gap = glide.target - glide.position;
        glide.position = Math.abs(gap) < 0.9 ? glide.target : glide.position + gap * decay;
      }
      if (!state.x && !state.y) { glides.delete(el); continue; }
      // A vertical glide must never reset the horizontal position, including RTL scrollLeft.
      instantScroll(el, state.x?.position ?? el.scrollLeft, state.y?.position ?? el.scrollTop);
      if (state.x) state.x.lastApplied = el.scrollLeft;
      if (state.y) state.y.lastApplied = el.scrollTop;
      for (const axis of ["x", "y"] as const) {
        if (state[axis]?.position === state[axis]?.target) delete state[axis];
      }
      if (!state.x && !state.y) glides.delete(el);
    }
    if (glides.size) frame = requestAnimationFrame(animate);
    else stamp = 0;
  };
  const wheel = (event: WheelEvent) => {
    const path = event.composedPath().filter((node): node is HTMLElement => node instanceof HTMLElement);
    if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey || reduced.matches ||
        path.some(el => el.matches(NATIVE_CONTROLS)) || !path.some(el => el.matches(SURFACES))) { stop(); return; }
    const { deltaMode: mode, deltaX, deltaY } = event;
    if (mode === 0 && (Math.max(Math.abs(deltaX), Math.abs(deltaY)) < 32 || !Number.isInteger(deltaX) || !Number.isInteger(deltaY))) { stop(); return; }
    const dx = event.shiftKey && !deltaX ? deltaY : deltaX;
    const dy = event.shiftKey && !deltaX ? 0 : deltaY;
    const horizontal = Math.abs(dx) > Math.abs(dy);
    const delta = horizontal ? dx : dy;
    if (!delta) return;
    for (const el of path) {
      const css = getComputedStyle(el);
      if (horizontal && css.direction === "rtl") { stop(); return; }
      const viewport = horizontal ? el.clientWidth : el.clientHeight;
      const limit = (horizontal ? el.scrollWidth : el.scrollHeight) - viewport;
      const overflow = horizontal ? css.overflowX : css.overflowY;
      const scrollable = /^(auto|scroll|overlay)$/.test(overflow);
      if (limit > 1 && scrollable) {
        const glide = glides.get(el);
        const axis = horizontal ? "x" : "y";
        const position = horizontal ? el.scrollLeft : el.scrollTop;
        if (glide?.[axis] && Math.abs(position - glide[axis]!.lastApplied) > 0.5) delete glide[axis];
        const from = glide?.[axis]?.target ?? position;
        const factor = mode === 1 ? Math.max(18, parseFloat(css.lineHeight) || 18) : mode === 2 ? Math.max(48, viewport * 0.86) : 1;
        const dest = Math.max(0, Math.min(limit, from + delta * factor));
        if (Math.abs(dest - from) > 0.5) {
          event.preventDefault();
          const state = glide ?? {};
          state[axis] = { position: state[axis]?.position ?? position, target: dest, lastApplied: position };
          glides.set(el, state);
          if (!frame) { stamp = 0; frame = requestAnimationFrame(animate); }
          return;
        }
        // An already queued boundary must not let native scroll race its pending interpolation.
        if (glide?.[axis]) { event.preventDefault(); return; }
      }
      // A one-pixel (or currently empty) scroll container still establishes
      // native containment. Do not manually route that gesture to an ancestor.
      if (scrollable && /^(contain|none)$/.test(horizontal ? css.overscrollBehaviorX : css.overscrollBehaviorY)) {
        stop(); return;
      }
      if (el.matches(SURFACES)) { stop(); return; }
    }
  };
  const stopClosed = (event: Event) => {
    const dialog = closedDialog(event);
    if (!dialog) return;
    for (const el of glides.keys()) {
      if (dialog.contains(el)) glides.delete(el);
    }
    if (!glides.size) stop();
  };
  doc.addEventListener("wheel", wheel, { passive: false });
  doc.addEventListener("close", stopClosed, true);
  for (const event of CANCEL_EVENTS) doc.addEventListener(event, stop, { capture: true, passive: true });
  reduced.addEventListener("change", stop);
  return () => {
    stop();
    doc.removeEventListener("wheel", wheel);
    doc.removeEventListener("close", stopClosed, true);
    for (const event of CANCEL_EVENTS) doc.removeEventListener(event, stop, true);
    reduced.removeEventListener("change", stop);
  };
}

/** Explicit navigation only; channel restoration and live delivery retain their existing contract. */
export function glideToLatest(el: HTMLElement, level: ScrollLevel, onReached?: () => void): () => void {
  const doc = el.ownerDocument;
  const reduced = doc.defaultView?.matchMedia(MOTION);
  const remaining = () => Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop);
  const bottom = () => { instantScroll(el, el.scrollLeft, el.scrollHeight); onReached?.(); };
  if (level === "off" || reduced?.matches || remaining() <= 32) { bottom(); return () => {}; }
  const duration = latestDuration(level, remaining(), el.clientHeight);
  const start = performance.now();
  let previous = 0;
  let frame = 0;
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    for (const event of [...CANCEL_EVENTS, "wheel"]) doc.removeEventListener(event, stop, true);
    doc.removeEventListener("close", stopClosed, true);
    reduced?.removeEventListener("change", stop);
  };
  const stopClosed = (event: Event) => {
    if (closedDialog(event)?.contains(el)) stop();
  };
  const step = (now: number) => {
    frame = 0;
    if (!el.isConnected || !el.getClientRects().length) { stop(); return; }
    const t = Math.max(0, Math.min(1, (now - start) / duration));
    if (t === 1) { bottom(); stop(); return; }
    const progress = t * t * (3 - 2 * t);
    instantScroll(el, el.scrollLeft, el.scrollTop + remaining() * (progress - previous) / (1 - previous));
    previous = progress;
    frame = requestAnimationFrame(step);
  };
  for (const event of [...CANCEL_EVENTS, "wheel"]) doc.addEventListener(event, stop, { capture: true, passive: true });
  doc.addEventListener("close", stopClosed, true);
  reduced?.addEventListener("change", stop);
  frame = requestAnimationFrame(step);
  return stop;
}
