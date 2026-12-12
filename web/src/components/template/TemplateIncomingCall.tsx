"use client";
import React, { useLayoutEffect, useRef } from "react";
import type { IncomingCallState } from "@/hooks/useCallManager";
import type { Member } from "@/lib/chat-types";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { TemplateAvatar, memberDisplayName } from "./TemplateAvatar";
import { TIcon } from "./TemplateIcons";
import { createIslandGeometry, defaultIncomingPosition, loadFloatingPlacement, previewIslandPosition, restoreIslandPosition, saveFloatingPlacement, type IslandPosition } from "@/lib/call-island-placement";

export function TemplateIncomingCall({call, member, inVoiceRoom, active, placementAccountId, onAccept, onDecline}: {
  call: IncomingCallState;
  member?: Member;
  inVoiceRoom: boolean;
  active: boolean;
  placementAccountId?: string;
  onAccept: (video: boolean, autoEnableE2EE?: boolean) => void;
  onDecline: () => void;
}) {
  const t = useCoreMessages();
  const ref = useRef<HTMLDivElement>(null);
  const title = t(call.replacesActiveCall ? "call.incoming.titleReplace" : "call.incoming.title");
  const name = memberDisplayName(member, t("call.incoming.participantFallback"));
  // A camera choice or a change to an existing call/encryption setting must
  // remain explicitly visible, not be reduced to an unexplained phone icon.
  const expanded = call.video || call.requiresE2EEEnable || inVoiceRoom || call.replacesActiveCall;
  const protection = t(inVoiceRoom ? "call.incoming.switchFromVoice"
    : call.replacesActiveCall ? "call.incoming.switchFromCall"
    : call.mediaE2EE ? "call.incoming.protectedE2ee" : "call.incoming.protectedP2p");
  const audioLabel = t(call.requiresE2EEEnable ? "call.incoming.acceptE2ee" : "call.incoming.answer");
  const videoLabel = t(call.requiresE2EEEnable ? "call.incoming.withVideoE2ee" : "call.incoming.withVideo");
  const kind = t(call.video ? "call.incoming.videoCall" : "call.incoming.audioCall");

  const placement = useRef<IslandPosition | null>(null);
  const painted = useRef<IslandPosition | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; origin: IslandPosition; rawX: number; rawY: number; moved: boolean } | null>(null);
  const geometry = () => {
    const el = ref.current;
    if (!el) return null;
    const stage = document.querySelector<HTMLElement>(".stage");
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
    const right = left + (viewport?.width ?? window.innerWidth);
    const bottom = top + (viewport?.height ?? window.innerHeight);
    const r = stage?.getBoundingClientRect();
    const f = stage?.querySelector(".scroll")?.getBoundingClientRect() ?? r;
    let minX = Math.max(left, r?.left ?? left, f?.left ?? left) + 8;
    let maxX = Math.min(right, r?.right ?? right, f?.right ?? right) - 8;
    // Keep answer and decline available even in a very narrow split view.
    if (maxX - minX < 244) { minX = left + 8; maxX = right - 8; }
    el.style.maxWidth = Math.max(0, maxX - minX) + "px";
    el.style.maxHeight = Math.max(0, bottom - top - 16) + "px";
    const header = Math.max(top, r?.top ?? top, ...Array.from(stage?.querySelectorAll(".top .peer,.top .tools,.top .open-nav") ?? [], node => node.getBoundingClientRect().bottom));
    const {height,width} = el.getBoundingClientRect();
    const footer = stage?.querySelector(".foot")?.getBoundingClientRect();
    const low = Math.max(top + 8, Math.min(bottom - height - 8, header + 5));
    const high = Math.max(low, Math.min(bottom - height - 8, (footer?.top ?? bottom) - height - 8));
    const b = {left:minX,right:Math.max(minX,maxX-width),top:low,bottom:high};
    const obstacles = Array.from(document.querySelectorAll("#call-hidden-bar,#demo-call-dialog[open]"))
      .map(node => node.getBoundingClientRect()).filter(rect => rect.width > 0 && rect.height > 0);
    // Primary conversation region; active controls have priority wherever
    // both surfaces physically fit. In an impossibly small viewport the
    // existing visible fallback keeps the incoming consent actionable.
    return createIslandGeometry(b,b,width,height,undefined,undefined,obstacles);
  };
  const paint = (position: IslandPosition) => {
    const el = ref.current;
    if (!el) return;
    painted.current = position;
    el.style.left = position.x + "px";
    el.style.top = position.y + "px";
    el.style.right = "auto";
    el.style.bottom = "auto";
  };
  const reposition = () => {
    const g = geometry();
    if (!g) return;
    const d = drag.current;
    paint(d?.moved ? previewIslandPosition(g,d.rawX,d.rawY)
      : placement.current ? restoreIslandPosition(g,placement.current) : defaultIncomingPosition(g,active));
  };
  useLayoutEffect(() => {
    placement.current = loadFloatingPlacement(placementAccountId,"incoming");
    drag.current = null;
    if(ref.current) delete ref.current.dataset.islandDragging;
  }, [placementAccountId, call.callId]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stage = document.querySelector<HTMLElement>(".stage");
    const feed = stage?.querySelector<HTMLElement>(".scroll");
    reposition();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition);
    for (const node of [el, stage, feed, ...Array.from(stage?.querySelectorAll(".top .peer,.top .tools,.top .open-nav,.foot") ?? [])]) {
      if (node) observer?.observe(node);
    }
    let observed: Element[] = [];
    const mutation = new MutationObserver(reposition);
    // Opening PiP translates its painted rectangle without resizing it.
    // Reconcile on completion/cancellation as well as attribute/size changes.
    const transition = (event: Event) => {
      const e = event as TransitionEvent;
      if (e.target === e.currentTarget && (e.propertyName === "translate" || e.propertyName === "transform")) reposition();
    };
    const detach = (node: Element) => {
      observer?.unobserve(node);
      node.removeEventListener("transitionend",transition);
      node.removeEventListener("transitioncancel",transition);
    };
    const observeSurfaces = () => {
      const current = Array.from(document.querySelectorAll("#call-hidden-bar,#demo-call-dialog"));
      if (current.length === observed.length && current.every((node,i)=>node===observed[i])) return;
      mutation.disconnect();
      for(const node of observed) detach(node);
      observed = current;
      for(const node of current) {
        mutation.observe(node,{attributes:true,attributeFilter:["style","open","hidden","data-pip-placed"]});
        observer?.observe(node);
        node.addEventListener("transitionend",transition);
        node.addEventListener("transitioncancel",transition);
      }
      reposition();
    };
    observeSurfaces();
    const tree = new MutationObserver(observeSurfaces);
    if (stage) tree.observe(stage, {childList:true, subtree:true});
    tree.observe(document.body,{childList:true});
    window.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", reposition);
    return () => {
      for(const node of observed) detach(node);
      observer?.disconnect();
      mutation.disconnect();
      tree.disconnect();
      window.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("scroll", reposition);
    };
  }, [active, expanded, placementAccountId, call.callId]);

  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || e.button !== 0 || drag.current || !painted.current) return;
    const origin = painted.current;
    drag.current = {id:e.pointerId,x:e.clientX,y:e.clientY,origin,rawX:origin.x,rawY:origin.y,moved:false};
    try { e.currentTarget.setPointerCapture(e.pointerId); }
    catch { drag.current=null; }
  };
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    const d=drag.current;
    if (!d || d.id!==e.pointerId) return;
    const dx=e.clientX-d.x,dy=e.clientY-d.y;
    if(!d.moved && Math.hypot(dx,dy)<6) return;
    d.moved=true;
    d.rawX=d.origin.x+dx;d.rawY=d.origin.y+dy;
    if(ref.current) ref.current.dataset.islandDragging="true";
    reposition();
  };
  const commit = (p: IslandPosition | null) => {
    placement.current=p;
    saveFloatingPlacement(placementAccountId,"incoming",p);
    reposition();
  };
  const finish = (e: React.PointerEvent<HTMLDivElement>, cancelled=false) => {
    const d=drag.current;
    if(!d || d.id!==e.pointerId) return;
    if(!cancelled) move(e);
    drag.current=null;
    if(ref.current) delete ref.current.dataset.islandDragging;
    if(e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    const g=geometry();
    if(g && d.moved && !cancelled) commit(previewIslandPosition(g,d.rawX,d.rawY,true));
    else reposition();
  };
  const keyboard = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if(e.key==="Escape" && drag.current) {
      e.preventDefault();e.stopPropagation();
      const id=drag.current.id;
      drag.current=null;
      if(ref.current) delete ref.current.dataset.islandDragging;
      if(e.currentTarget.hasPointerCapture(id)) e.currentTarget.releasePointerCapture(id);
      reposition();
      return;
    }
    const g=geometry(),p=painted.current;
    if(!g||!p||drag.current||!["Home","ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) return;
    e.preventDefault();e.stopPropagation();
    if(e.key==="Home"){commit(null);return;}
    const horizontal=e.key==="ArrowLeft"||e.key==="ArrowRight";
    const sign=e.key==="ArrowLeft"||e.key==="ArrowUp"?-1:1;
    commit({
      x:p.x+(horizontal?sign*16:0),y:p.y+(horizontal?0:sign*16),
      edgeX:horizontal?(e.shiftKey?(sign<0?"left":"right"):null):p.edgeX,
      edgeY:!horizontal?(e.shiftKey?(sign<0?"top":"bottom"):null):p.edgeY,
    });
  };

  const buttons = <>
    <button type="button" className="call-island-action call-incoming-reject" aria-label={t("call.common.decline")} title={t("call.common.decline")} onClick={onDecline}>
      <TIcon id="phone"/><span className="call-incoming-button-label">{t("call.common.decline")}</span>
    </button>
    <button type="button" className="call-island-action call-incoming-accept" aria-label={audioLabel} title={audioLabel} onClick={() => onAccept(false, Boolean(call.requiresE2EEEnable))}>
      <TIcon id="phone"/><span className="call-incoming-button-label">{audioLabel}</span>
    </button>
    {call.video && <button type="button" className="call-island-action call-incoming-accept" aria-label={videoLabel} title={videoLabel} onClick={() => onAccept(true, Boolean(call.requiresE2EEEnable))}>
      <TIcon id="video"/><span className="call-incoming-button-label">{videoLabel}</span>
    </button>}
  </>;
  return <div ref={ref} className="call-incoming-overlay" data-expanded={String(Boolean(expanded))} data-testid="incoming-call-island">
    <section className="call-incoming-surface" aria-labelledby="call-incoming-heading" aria-describedby="call-incoming-protection">
      <div className="call-incoming-copy" id="call-incoming-move" tabIndex={0} role="group"
        aria-label={title + " · " + name} aria-description={t("call.hiddenBar.move")}
        onPointerDown={start} onPointerMove={move} onPointerUp={e=>finish(e)}
        onPointerCancel={e=>finish(e,true)} onLostPointerCapture={e=>finish(e,true)} onKeyDown={keyboard}>
        <TemplateAvatar member={member} name={name} className="call-incoming-avatar"/>
        <div className="call-incoming-meta">
          <h3 id="call-incoming-heading" className="call-incoming-label">{title}</h3>
          <strong className="call-incoming-name" title={name}>{name}</strong>
          <span className="call-incoming-kind">{kind}</span>
        </div>
      </div>
      <div id="call-incoming-protection" className="call-incoming-protection">
        {inVoiceRoom && <p>{t("call.incoming.inVoiceRoom")}</p>}
        {!inVoiceRoom && call.replacesActiveCall && <p>{t("call.incoming.inCall")}</p>}
        {call.requiresE2EEEnable && <p>{t("call.incoming.e2eeAuto")}</p>}
        <p>{protection}</p>
      </div>
      <div className="call-incoming-actions">{buttons}</div>
      <span className="call-incoming-announcement" role="status">{title} · {name} · {kind}</span>
    </section>
  </div>;
}
