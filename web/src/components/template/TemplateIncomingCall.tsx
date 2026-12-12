"use client";
import React, { useLayoutEffect, useRef } from "react";
import type { IncomingCallState } from "@/hooks/useCallManager";
import type { Member } from "@/lib/chat-types";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { TemplateAvatar, memberDisplayName } from "./TemplateAvatar";
import { TIcon } from "./TemplateIcons";

export function TemplateIncomingCall({call, member, inVoiceRoom, active, onAccept, onDecline}: {
  call: IncomingCallState;
  member?: Member;
  inVoiceRoom: boolean;
  active: boolean;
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

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stage = document.querySelector<HTMLElement>(".stage");
    const feed = stage?.querySelector<HTMLElement>(".scroll");
    const reposition = () => {
      const viewport = window.visualViewport;
      const left = viewport?.offsetLeft ?? 0, top = viewport?.offsetTop ?? 0;
      const right = left + (viewport?.width ?? window.innerWidth);
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const r = stage?.getBoundingClientRect();
      const f = feed?.getBoundingClientRect() ?? r;
      let minX = Math.max(left, r?.left ?? left, f?.left ?? left) + 8;
      let maxX = Math.min(right, r?.right ?? right, f?.right ?? right) - 8;
      // A narrow split view must not clip the answer/decline controls.
      if (maxX - minX < 244) { minX = left + 8; maxX = right - 8; }
      const available = Math.max(0, maxX - minX);
      el.style.maxWidth = available + "px";
      el.style.maxHeight = Math.max(0, bottom - top - 16) + "px";
      const header = Math.max(top, r?.top ?? top, ...Array.from(stage?.querySelectorAll(".top .peer,.top .tools,.top .open-nav") ?? [], node => node.getBoundingClientRect().bottom));
      const height = el.offsetHeight, width = el.offsetWidth;
      const footer = stage?.querySelector(".foot")?.getBoundingClientRect();
      const low = Math.max(top + 8, Math.min(bottom - height - 8, header + 5));
      const high = Math.max(low, Math.min(bottom - height - 8, (footer?.top ?? bottom) - height - 8));
      const other = document.querySelector("#call-hidden-bar")?.getBoundingClientRect();
      const x = minX + Math.max(0, available - width) / 2;
      // Preserve the existing active-call controls whenever possible: place
      // the incoming notification at the opposite edge of the conversation.
      const collides = (y: number) => other && x < other.right + 8 && x + width > other.left - 8 &&
        y < other.bottom + 8 && y + height > other.top - 8;
      const preferred = active ? high : low;
      const alternate = active ? low : high;
      const y = collides(preferred) && !collides(alternate) ? alternate : preferred;
      el.style.left = x + "px";
      el.style.top = y + "px";
      el.style.right = "auto";
      el.style.bottom = "auto";
    };
    reposition();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition);
    for (const node of [el, stage, feed, ...Array.from(stage?.querySelectorAll(".top .peer,.top .tools,.top .open-nav,.foot") ?? [])]) {
      if (node) observer?.observe(node);
    }
    let observedIsland: Element | null = null;
    const mutation = new MutationObserver(reposition);
    const observeIsland = () => {
      const current = stage?.querySelector("#call-hidden-bar") ?? null;
      if (current === observedIsland) return;
      mutation.disconnect();
      observedIsland = current;
      if (current) mutation.observe(current, {attributes:true, attributeFilter:["style"]});
      reposition();
    };
    observeIsland();
    // The active island can mount or disappear while a second call is ringing.
    const tree = new MutationObserver(observeIsland);
    if (stage) tree.observe(stage, {childList:true, subtree:true});
    window.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", reposition);
    return () => {
      observer?.disconnect();
      mutation.disconnect();
      tree.disconnect();
      window.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("scroll", reposition);
    };
  }, [active, expanded]);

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
      <div className="call-incoming-copy">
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
