import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { TamagotchiPet } from "../reference/tamagotchi/TamagotchiPet";
import { WidgetDrawing } from "../../src/modules/WidgetDrawing";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import { ManagedWidgetPresentation } from "../../src/modules/ManagedWidgetPresentation";
import type {WidgetPresentationView} from "../../src/modules/widget-presentation-session";
import { parseWidgetPresentation, selectWidgetFrame, type PresentationFacts } from "../../src/modules/widget-presentation";
import { normalizeVersionStr, isServerVersionNewer } from "../../src/module-sdk/version-display";

export async function runWidgetPresentationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const response = await fetch("/widget-presentation-fixture.json");
  if (!response.ok || !response.headers.get("content-type")?.startsWith("application/json")) {
    throw new Error("Independent presentation response missing");
  }
  const raw = await response.text();
  const presentation = parseWidgetPresentation(raw);
  const cases = [
    {connected: true, latencyMs: 300, loadHigh: false, idleSeconds: 0, server: ""},
    {connected: true, latencyMs: 300, loadHigh: true, idleSeconds: 603, server: "1.6.1"},
    {connected: true, latencyMs: 301, loadHigh: true, idleSeconds: 603, server: "1.6.0"},
    {connected: false, latencyMs: 0, loadHigh: false, idleSeconds: 0, server: "1.6.1"},
    {connected: true, latencyMs: 20, loadHigh: false, idleSeconds: 603, server: "1.6.0"},
    {connected: true, latencyMs: 20, loadHigh: false, idleSeconds: 0, server: "1.6.0"},
  ];
  const style=document.createElement("style");
  try {
    const css=await fetch("/signed-widget-test-theme.css");
    if(!css.ok)throw new Error("Missing actual widget stylesheet");
    style.textContent=await css.text();
    const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
    for (const c of cases) {
      const client = "1.6.0";
      const normalized: PresentationFacts = {connected: c.connected, latencyMs: c.latencyMs,
        loadHigh: c.loadHigh, idleSeconds: c.idleSeconds,
        hasServerVersion: Boolean(normalizeVersionStr(c.server)),
        updateAvailable: isServerVersionNewer(c.server, client)};
      const view:WidgetPresentationView={
        identity:{accountId:"synthetic-artwork",moduleId:"community.artwork",moduleVersion:"1.0.0",artifactSha256:"synthetic",bindingId:"synthetic"},
        select: facts=>({presentation,frame:selectWidgetFrame(presentation,facts)}),
        canSelect:()=>true,canOpen:()=>false,open:()=>false,getSnapshot:()=>0,subscribe:()=>()=>{},
      };
      flushSync(() => root.render(<CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <div data-drawing="reference"><TamagotchiPet compact
          wsConnected={c.connected} pingMs={c.latencyMs} serverLoadHigh={c.loadHigh}
          lastMessageAt={c.idleSeconds ? Math.floor(Date.now()/1000)-c.idleSeconds : 0}
          clientVersion={client} serverVersion={c.server}/></div>
        <div data-drawing="generic"><WidgetDrawing presentation={presentation} facts={normalized}/></div>
        <div data-drawing="managed" className="rail-footer"><ManagedWidgetPresentation session={view} facts={normalized} label="Synthetic artwork" moduleId="community.artwork"/></div>
      </CoreMessageProvider>));
      const reference = host.querySelector('[data-drawing="reference"] svg');
      const drawing = host.querySelector('[data-drawing="generic"] svg');
      if (!reference || !drawing) throw new Error("Missing actual SVG");
      const clone = reference.cloneNode(true) as SVGElement;
      clone.querySelectorAll("[data-testid]").forEach(n => n.removeAttribute("data-testid"));
      if (!drawing.isEqualNode(clone)) throw new Error("SVG DOM differs from compact reference");
      const a = reference.getBoundingClientRect(), b = drawing.getBoundingClientRect();
      if (a.width !== b.width || a.height !== b.height || b.width !== 26 || b.height !== 28) {
        throw new Error("Drawing geometry mismatch");
      }
      const frame = selectWidgetFrame(presentation, normalized);
      const pet = reference.closest("button")!;
      const managed=host.querySelector<HTMLButtonElement>('[data-drawing="managed"] button')!;
      if(!managed.disabled||managed.dataset.widgetMotion!==frame.motion||managed.dataset.widgetBadge!==String(frame.badge)||
          Boolean(managed.querySelector(".managed-widget-badge"))!==frame.badge||
          managed.getAttribute("aria-description")!==(frame.badge?"Требует внимания":null)||
          !managed.querySelector("svg")?.isEqualNode(clone)) throw new Error("Managed presentation state differs from selected frame");
      // Preserve the original unstyled SVG reference comparison above.
      // Independently verify the managed drawing under the actual Shell CSS.
      document.head.appendChild(style);
      const managedSvg=managed.querySelector("svg")!;
      const box=managed.getBoundingClientRect(),svgBox=managedSvg.getBoundingClientRect();
      if(box.width!==36||box.height!==36||svgBox.width!==26||svgBox.height!==28)
        throw new Error("Managed rail geometry mismatch: "+JSON.stringify([box.width,box.height,svgBox.width,svgBox.height]));
      const animation=getComputedStyle(managedSvg).animationName;
      if(animation!==(frame.motion==="bounce"&&!reduced?"managed-widget-bounce":"none"))
        throw new Error("Managed widget computed animation does not honor motion preference");
      const badge=managed.querySelector<HTMLElement>(".managed-widget-badge");
      if(badge){
        const bounds=badge.getBoundingClientRect();
        if(bounds.width!==8||bounds.height!==8||getComputedStyle(badge).backgroundColor!=="rgb(250, 204, 21)")
          throw new Error("Managed badge geometry or color mismatch");
      }
      style.remove();
      if (frame.badge !== (pet.getAttribute("data-update-available") === "true") ||
          (frame.motion === "bounce") !== Boolean(pet.querySelector(".animate-pet-bounce"))) {
        throw new Error("Drawing state selection mismatch");
      }
    }
    const invalid = JSON.parse(raw);
    invalid.frames[0].nodes[0].attrs.fill = "url(#other)";
    let denied = false;
    try { parseWidgetPresentation(JSON.stringify(invalid)); } catch { denied = true; }
    if (!denied) throw new Error("Browser accepted unsupported paint reference");
    if (host.querySelector('[data-drawing="generic"] [fill^="url"]')) throw new Error("Unsupported paint reached DOM");
    return ["widget-presentation-independent-fetch", "widget-presentation-dom-geometry", "widget-presentation-malformed-denied","widget-presentation-managed-motion-and-badge",
      reduced?"widget-presentation-reduced-motion":"widget-presentation-normal-motion"];
  } finally { root.unmount(); host.remove(); style.remove(); }
}
