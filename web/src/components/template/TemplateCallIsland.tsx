"use client";
import React, { useLayoutEffect, useRef, type MutableRefObject } from "react";
import { defaultIslandPosition, islandBounds, createIslandGeometry, previewIslandPosition, restoreIslandPosition, type IslandPosition } from "@/lib/call-island-placement";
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
  const rendered = useRef<IslandPosition | null>(null);
  const rawPoint = useRef<{x:number;y:number} | null>(null);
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
    el.style.maxWidth = Math.max(0, Math.min(r.width, panel.width) - 16) + "px";
    const primary = islandBounds(r, panel, header, Math.min(viewportBottom, composer?.top ?? r.bottom), el.offsetWidth, el.offsetHeight);
    const full = new DOMRect(Math.max(r.left,viewportLeft), r.top,
      Math.max(0,Math.min(r.right,viewportRight)-Math.max(r.left,viewportLeft)),r.height);
    const domain = islandBounds(r,full,header,viewportBottom,el.offsetWidth,el.offsetHeight);
    const side = stage.closest(".shell")?.querySelector<HTMLElement>("#team-pane:not([hidden])");
    const sideRect=side?.getBoundingClientRect();
    const local=(v:DOMRect)=>({left:v.left-r.left,right:v.right-r.left,top:v.top-r.top,bottom:v.bottom-r.top});
    return createIslandGeometry(domain,primary,el.offsetWidth,el.offsetHeight,
      composer?local(composer):undefined,
      sideRect&&sideRect.width>0&&sideRect.left<r.right&&sideRect.right>r.left?local(sideRect):undefined);
  };
  const place = (p: IslandPosition) => {
    const el = ref.current;
    if (!el) return;
    rendered.current = p;
    el.style.setProperty("--island-x", p.x + "px");
    el.style.setProperty("--island-y", p.y + "px");
    el.dataset.islandPositioned = "true";
  };
  const restore = () => {
    const b = bounds();
    if (!b) return;
    if (drag.current?.moved && rawPoint.current) {
      place(previewIslandPosition(b,rawPoint.current.x,rawPoint.current.y));
    } else if (!drag.current) {
      place(restoreIslandPosition(b,placement.current ?? defaultIslandPosition(b.primary)));
    }
  };
  useLayoutEffect(() => {
    restore();
    const el = ref.current;
    const stage = el?.closest<HTMLElement>(".stage");
    if (!el || !stage) return;
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restore);
    for (const node of [stage, el, ...stage.querySelectorAll(".top .peer,.top .tools,.top .open-nav,.foot,.scroll"), ...stage.closest(".shell")?.querySelectorAll("#team-pane") ?? []]) observer?.observe(node);
    const shell=stage.closest(".shell");
    const mutation=new MutationObserver(restore);
    if(shell) mutation.observe(shell,{attributes:true,attributeFilter:["class","data-direct","data-call-inline"]});
    const side=shell?.querySelector("#team-pane");
    if(side) mutation.observe(side,{attributes:true,attributeFilter:["hidden"]});
    window.addEventListener("resize", restore);
    window.visualViewport?.addEventListener("resize", restore);
    window.visualViewport?.addEventListener("scroll", restore);
    return () => {
      mutation.disconnect();
      observer?.disconnect();
      window.removeEventListener("resize", restore);
      window.visualViewport?.removeEventListener("resize", restore);
      window.visualViewport?.removeEventListener("scroll", restore);
    };
  }, [placement]);
  const start = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    skipClick.current = false;
    const b = bounds();
    if (!b) return;
    drag.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, origin: rendered.current ?? defaultIslandPosition(b.primary), moved: false };
    rawPoint.current = null;
    try { e.currentTarget.setPointerCapture(e.pointerId); }
    catch { drag.current=null; }
  };
  const move = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) < 6) return;
    d.moved = true;
    const b = bounds();
    if (!b) return;
    if (ref.current) ref.current.dataset.islandDragging = "true";
    rawPoint.current={x:d.origin.x+dx,y:d.origin.y+dy};
    place(previewIslandPosition(b,rawPoint.current.x,rawPoint.current.y));
  };
  const finish = (e: React.PointerEvent<HTMLButtonElement>, cancelled = false) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!cancelled) move(e);
    drag.current = null;
    if (ref.current) delete ref.current.dataset.islandDragging;
    skipClick.current = cancelled || d.moved;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    const b = bounds();
    if (b && cancelled) place(restoreIslandPosition(b, placement.current ?? defaultIslandPosition(b.primary)));
    else if (b && d.moved && rawPoint.current) {
      const next=previewIslandPosition(b,rawPoint.current.x,rawPoint.current.y,true);
      placement.current=next;
      place(next);
      onPlacementCommit(next);
    }
    rawPoint.current=null;
  };
  const keyboard = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const b = bounds();
    if (!b || drag.current || !["Home", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Home") { placement.current=null; place(restoreIslandPosition(b,defaultIslandPosition(b.primary))); onPlacementCommit(null); return; }
    const p = rendered.current ?? defaultIslandPosition(b.primary);
    const horizontal = e.key === "ArrowLeft" || e.key === "ArrowRight";
    const sign = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    const next = restoreIslandPosition(b, {
      x: p.x + (horizontal ? sign * 16 : 0), y: p.y + (horizontal ? 0 : sign * 16),
      edgeX: horizontal ? e.shiftKey ? sign < 0 ? "left" : "right" : null : p.edgeX,
      edgeY: !horizontal ? e.shiftKey ? sign < 0 ? "top" : "bottom" : null : p.edgeY,
      ...(!horizontal&&p.snapX?{snapX:p.snapX}:{}),
      ...(horizontal&&p.snapY?{snapY:p.snapY}:{}),
    });
    placement.current=next;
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
