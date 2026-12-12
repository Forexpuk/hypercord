"use client";
import React, { useLayoutEffect, useRef, type MutableRefObject } from "react";
import { defaultIslandPosition, islandBounds, settleIslandPosition, type IslandPosition } from "@/lib/call-island-placement";
import { CallActivityMeter, type MeterInput } from "./CallActivityMeter";
import { TIcon } from "./TemplateIcons";

export function TemplateCallIsland({
  title, clock, details, connected, remoteActivity, micOn, micSources, peerSources, deafened, label, jumpLabel, moveLabel,
  micLabel, micStateLabel, expandLabel, endLabel, endShortLabel, onReturn, onToggleMic, onExpand, onFinish, placement, onPlacementCommit,
}: {
  title: string; clock: string; details: string; connected: boolean; remoteActivity: boolean;
  micOn: boolean; micSources: readonly MeterInput[]; peerSources: readonly MeterInput[]; deafened: boolean;
  label: string; jumpLabel: string; moveLabel: string; micLabel: string; micStateLabel: string; expandLabel: string; endLabel: string; endShortLabel: string;
  onReturn: () => void; onToggleMic: () => void; onExpand?: () => void; onFinish: () => void;
  placement: MutableRefObject<IslandPosition | null>;
  onPlacementCommit: (position: IslandPosition | null) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; startX: number; startY: number; origin: IslandPosition; moved: boolean } | null>(null);
  const skipClick = useRef(false);
  const bounds = () => {
    const el = ref.current;
    const stage = el?.closest<HTMLElement>(".stage");
    if (!el || !stage) return null;
    const r = stage.getBoundingClientRect();
    const feed = stage.querySelector<HTMLElement>(".scroll")?.getBoundingClientRect() ?? r;
    const vv = window.visualViewport;
    const viewportLeft = vv?.offsetLeft ?? 0;
    const viewportTop = vv?.offsetTop ?? 0;
    const viewportRight = viewportLeft + (vv?.width ?? window.innerWidth);
    const viewportBottom = viewportTop + (vv?.height ?? window.innerHeight);
    const panelLeft = Math.max(feed.left, viewportLeft);
    const panelRight = Math.max(panelLeft, Math.min(feed.right, viewportRight));
    const panel = new DOMRect(panelLeft, feed.top, panelRight - panelLeft, feed.height);
    const composer = stage.querySelector<HTMLElement>(".foot")?.getBoundingClientRect();
    const header = Math.max(r.top, viewportTop, ...Array.from(stage.querySelectorAll<HTMLElement>(".top .peer, .top .tools, .top .open-nav"), n => n.getBoundingClientRect().bottom));
    // Keep the pill inside the primary conversation column, including when a
    // side panel occupies part of the stage. CSS constrains width on narrow views.
    el.style.maxWidth = Math.max(0, Math.min(r.width, panel.width) - 16) + "px";
    return islandBounds(r, panel, header, Math.min(viewportBottom, composer?.top ?? r.bottom), el.offsetWidth, el.offsetHeight);
  };
  const place = (p: IslandPosition) => {
    const el = ref.current;
    if (!el) return;
    placement.current = p;
    el.style.setProperty("--island-x", p.x + "px");
    el.style.setProperty("--island-y", p.y + "px");
    el.dataset.islandPositioned = "true";
  };
  const restore = () => {
    const b = bounds();
    if (b && !drag.current) place(placement.current ? settleIslandPosition(b, placement.current) : defaultIslandPosition(b));
  };
  useLayoutEffect(() => {
    restore();
    const el = ref.current;
    const stage = el?.closest<HTMLElement>(".stage");
    if (!el || !stage) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
    for (const node of [stage, el, ...stage.querySelectorAll(".top .peer,.top .tools,.top .open-nav,.foot,.scroll")]) observer?.observe(node);
    window.addEventListener("resize", restore);
    window.visualViewport?.addEventListener("resize", restore);
    window.visualViewport?.addEventListener("scroll", restore);
    return () => {
      if (drag.current) placement.current = drag.current.origin;
      observer?.disconnect();
      window.removeEventListener("resize", restore);
      window.visualViewport?.removeEventListener("resize", restore);
      window.visualViewport?.removeEventListener("scroll", restore);
    };
  }, [placement]);
  const start = (e: React.PointerEvent<HTMLButtonElement>) => {
    skipClick.current = false;
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    const b = bounds();
    if (!b) return;
    drag.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origin: placement.current ?? defaultIslandPosition(b), moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    const b = bounds();
    if (!b) return;
    if (ref.current) ref.current.dataset.islandDragging = "true";
    place(settleIslandPosition(b, { x: d.origin.x + dx, y: d.origin.y + dy, edgeX: null, edgeY: null }));
  };
  const finish = (e: React.PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (ref.current) delete ref.current.dataset.islandDragging;
    skipClick.current = cancelled || d.moved;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    const b = bounds();
    if (b && cancelled) place(settleIslandPosition(b, d.origin));
    else if (b && d.moved && placement.current) {
      const next = settleIslandPosition(b, placement.current, true);
      place(next);
      onPlacementCommit(next);
    }
  };
  const keyboard = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const b = bounds();
    if (!b || !["Home", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Home") { place(defaultIslandPosition(b)); onPlacementCommit(null); return; }
    const p = placement.current ?? defaultIslandPosition(b);
    const horizontal = e.key === "ArrowLeft" || e.key === "ArrowRight";
    const sign = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    const next = settleIslandPosition(b, {
      x: p.x + (horizontal ? sign * 16 : 0), y: p.y + (horizontal ? 0 : sign * 16),
      edgeX: horizontal ? e.shiftKey ? sign < 0 ? "left" : "right" : null : p.edgeX,
      edgeY: !horizontal ? e.shiftKey ? sign < 0 ? "top" : "bottom" : null : p.edgeY,
    });
    place(next);
    onPlacementCommit(next);
  };
  return <div ref={ref} className="call-hidden-bar call-island" id="call-hidden-bar" data-testid="call-hidden-bar" role="region" aria-label={label} data-connected={String(connected)}>
    <button type="button" className="call-hidden-bar-main" id="call-hidden-bar-jump" title={title + " · " + clock + details}
      aria-label={jumpLabel + ": " + title + " · " + clock + details} aria-description={moveLabel}
      onPointerDown={start} onPointerMove={move} onPointerUp={e => finish(e)}
      onPointerCancel={e => finish(e, true)} onLostPointerCapture={e => finish(e, true)} onKeyDown={keyboard}
      onClick={e => { if (skipClick.current && e.detail !== 0) { skipClick.current = false; return; } skipClick.current = false; onReturn(); }}>
      <span className="call-hidden-title">{title}<span aria-hidden="true" className={`call-hidden-dot${remoteActivity && !deafened ? " is-speaking" : ""}`}/></span>
      <CallActivityMeter mode="spectrum" sources={peerSources} enabled={connected && !deafened}/>
      <span className="call-hidden-meta">{clock}<span className="call-island-details">{details}</span></span>
    </button>
    <div className="call-hidden-actions">
      <button type="button" className={`call-island-action call-island-mic${!micOn ? " is-muted" : ""}`}
        aria-label={micLabel} title={micStateLabel + " · " + micLabel} aria-pressed={!micOn} onClick={onToggleMic}>
        <CallActivityMeter mode="level" sources={micSources} enabled={connected && micOn && !deafened}/>
        <svg aria-hidden="true" viewBox="0 0 24 24"><use href="#mic"/><path className="island-mute-mark" d="M4.5 4.5l15 15"/></svg>
      </button>
      {onExpand && <button type="button" className="call-island-action" id="call-hidden-bar-expand" aria-label={expandLabel} title={expandLabel} onClick={onExpand}><TIcon id="call-screen-icon"/></button>}
      <button type="button" className="call-island-action call-island-end" aria-label={endLabel} title={endShortLabel + " · " + endLabel} onClick={onFinish}><TIcon id="phone"/></button>
    </div>
  </div>;
}
