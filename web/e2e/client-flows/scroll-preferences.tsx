import React from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { BASE_CHANNELS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { attachSmoothWheelScroll } from "../../src/lib/smooth-wheel";
import type { ChatMessage } from "../../src/lib/chat-types";

const PREFS_KEY = "hc_template_ui_prefs_v2";

export async function runScrollPreferencesFlow(): Promise<string[]> {
  const host = document.createElement("section");
  const style = document.createElement("style");
  const original = localStorage.getItem(PREFS_KEY);
  const html = document.documentElement;
  const attributes = ["data-layout", "data-compact", "data-smooth-scroll", "data-scroll-level", "data-season"];
  const savedAttributes = attributes.map(name => html.getAttribute(name));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const messages: ChatMessage[] = Array.from({ length: 100 }, (_, i) => ({
    message_id: "rc9-" + i, channel_id: "dm-bob", sender_user_id: "u-bob",
    sender_device_id: "dev-2", seq: i + 1, key_epoch: 1,
    text: "Scroll preference fixture message " + i, created_at: 1700000000 + i * 120,
  }));
  const props = makeWorkspaceProps({ messages, channels: [
    ...BASE_CHANNELS,
    ...Array.from({ length: 60 }, (_, i) => ({ channel_id: "rc9-channel-" + i, name: "Channel " + i, kind: "text" as const })),
  ] });
  let root = createRoot(host);
  const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) { if (condition()) return; await nextFrame(); }
    throw new Error("RC9 scroll: " + label);
  };
  const query = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const feed = () => query<HTMLElement>(".scroll");
  const instant = (element: HTMLElement, top: number) => element.scrollTo({ top, behavior: "instant" as ScrollBehavior });
  const wheel = (element: HTMLElement, init: WheelEventInit = {}) => {
    const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 240, ...init });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  };
  // Native dialog close is queued asynchronously. Deliver that event in a
  // controlled order, after the unrelated feed gesture, on every browser.
  const deliverUnrelatedClose = () => {
    const closed = document.createElement("dialog");
    host.appendChild(closed);
    try { closed.dispatchEvent(new Event("close")); }
    finally { closed.remove(); }
  };
  const mount = async () => {
    root.render(<CoreMessageProvider value={createCoreMessageLookup("en", {})}><TemplateWorkspace {...props} /></CoreMessageProvider>);
    await wait(() => !!feed() && feed().scrollHeight > feed().clientHeight + 1000, "populated scrollable feed");
  };
  const openSettings = async () => {
    query<HTMLButtonElement>(".rail-footer [data-open-settings]").click();
    await wait(() => query<HTMLDialogElement>("#settings-dialog")?.open === true, "open settings");
    query<HTMLButtonElement>("#settings-tab-appearance").click();
    await wait(() => !query("#settings-panel-appearance").hidden, "open Appearance");
    return query<HTMLSelectElement>("#profile-smooth");
  };
  const closeSettings = async () => {
    query<HTMLButtonElement>("#settings-dialog .modal-head button.x").click();
    await wait(() => !query<HTMLDialogElement>("#settings-dialog")?.open, "close settings");
  };
  try {
    const css = await fetch("/signed-widget-test-theme.css");
    if (!css.ok) throw new Error("Missing actual template stylesheet");
    style.textContent = await css.text();
    document.head.appendChild(style);
    document.body.appendChild(host);
    localStorage.setItem(PREFS_KEY, JSON.stringify({ smoothScroll: false, compact: true }));
    await mount();
    await wait(() => html.dataset.scrollLevel === "off" && html.dataset.smoothScroll === "false", "legacy false migrated");
    let selector = await openSettings();
    if (selector.value !== "off" || Array.from(selector.options).map(x => x.value).join(",") !== "off,low,medium,high") {
      throw new Error("RC9 scroll options or migration incorrect");
    }
    await closeSettings();
    instant(feed(), 0);
    if (wheel(feed())) throw new Error("Off mode intercepted native wheel");
    await nextFrame();
    if (feed().scrollTop !== 0) throw new Error("Off mode started a custom glide");
    const firstSteps: number[] = [];
    for (const level of ["low", "medium", "high"] as const) {
      selector = await openSettings();
      selector.value = level;
      selector.dispatchEvent(new Event("change", { bubbles: true }));
      await wait(() => {
        const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
        return html.dataset.scrollLevel === level && saved.scrollLevel === level && saved.smoothScroll === true && saved.compact === true;
      }, "autosave " + level);
      await closeSettings();
      instant(feed(), 0);
      if (wheel(feed()) === reduced) throw new Error("Incorrect wheel interception for " + level);
      deliverUnrelatedClose();
      await nextFrame();
      firstSteps.push(feed().scrollTop);
      if (!reduced) await wait(() => Math.abs(feed().scrollTop - 240) <= 1, "wheel reaches exact destination " + level);
      else if (feed().scrollTop !== 0) throw new Error("Reduced motion started a custom glide");
    }
    if (!reduced && !(firstSteps[0] > firstSteps[1] && firstSteps[1] > firstSteps[2] && firstSteps[2] > 0)) {
      throw new Error("RC9 wheel profiles do not differ: " + firstSteps.join(","));
    }
    const nav = query<HTMLElement>(".nav-scroll");
    if (nav.scrollHeight <= nav.clientHeight) throw new Error("Navigation fixture is not scrollable");
    instant(nav, 0);
    if (wheel(nav) === reduced) throw new Error("Navigation wheel ignored RC9 profile");
    if (!reduced) await wait(() => Math.abs(nav.scrollTop - 240) <= 1, "navigation reaches wheel destination");
    instant(feed(), 0);
    if (wheel(feed(), { deltaY: 10 }) || wheel(feed(), { deltaY: 240, ctrlKey: true })) {
      throw new Error("Native precision wheel or zoom was intercepted");
    }
    if (!reduced) {
      wheel(feed());
      await nextFrame();
      feed().dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
      const stopped = feed().scrollTop;
      for (let i = 0; i < 4; i++) await nextFrame();
      if (feed().scrollTop !== stopped) throw new Error("Wheel glide survived keyboard interruption");
      instant(feed(),0);
      wheel(feed());
      await nextFrame();
      // The older-history anchor restoration writes an absolute position.
      instant(feed(),600);
      const restored = feed().scrollTop;
      for(let i=0;i<4;i++) await nextFrame();
      if(feed().scrollTop!==restored) throw new Error("Queued wheel frame overwrote restored history anchor");
    }
    instant(feed(), 0);
    await wait(() => !!query("#hc-jump-latest"), "latest button visible above history");
    query<HTMLButtonElement>("#hc-jump-latest").click();
    if (!reduced) {
      await nextFrame();
      if (feed().scrollTop >= feed().scrollHeight - feed().clientHeight - 32) throw new Error("High profile jumped without motion");
      feed().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      const stopped = feed().scrollTop;
      for (let i = 0; i < 4; i++) await nextFrame();
      if (feed().scrollTop !== stopped) throw new Error("Latest glide survived pointer interruption");
      query<HTMLButtonElement>("#hc-jump-latest").click();
      deliverUnrelatedClose();
    }
    await wait(() => feed().scrollHeight - feed().clientHeight - feed().scrollTop <= 1 && !query("#hc-jump-latest"), "reaches latest and hides action");
    if (document.activeElement !== feed()) throw new Error("Latest action lost feed keyboard focus");
    root.unmount();
    root = createRoot(host);
    await mount();
    await wait(() => html.dataset.scrollLevel === "high", "saved high profile restored on remount");
    selector = await openSettings();
    if (selector.value !== "high") throw new Error("Saved select level not restored");
    selector.value = "off";
    selector.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(() => html.dataset.scrollLevel === "off" && html.dataset.smoothScroll === "false", "off restored");
    await closeSettings();
    instant(feed(), 0);
    await wait(() => !!query("#hc-jump-latest"), "instant navigation available");
    query<HTMLButtonElement>("#hc-jump-latest").click();
    if (feed().scrollHeight - feed().clientHeight - feed().scrollTop > 1) throw new Error("Off mode did not jump instantly");
    return ["rc9-scroll-legacy-migration-and-autosave", "rc9-scroll-profiles-and-native-input", "rc9-latest-navigation-and-cancellation", "rc9-scroll-remount"];
  } finally {
    root.unmount(); host.remove(); style.remove();
    if (original === null) localStorage.removeItem(PREFS_KEY); else localStorage.setItem(PREFS_KEY, original);
    attributes.forEach((name, i) => savedAttributes[i] === null ? html.removeAttribute(name) : html.setAttribute(name, savedAttributes[i]!));
  }
}

// A dedicated browser-input fixture. Playwright drives real trusted wheel events;
// the production handler runs unchanged, and the page is discarded after the test.
export function mountRC9WheelBoundaryFixture() {
  const host = document.createElement("section");
  host.className = "shell";
  host.style.cssText = "position:fixed;inset:30px auto auto 30px;width:460px;height:340px;z-index:10000;overflow:auto;display:block;background:#222";
  host.innerHTML = '<div id="rc9-wheel-boundary" tabindex="0" style="width:380px;height:200px;overflow:auto;overscroll-behavior-y:contain;scroll-behavior:auto;background:#555"><div style="height:1200px">Trusted wheel boundary</div></div><div style="height:800px"></div>';
  document.body.appendChild(host);
  const inner = host.querySelector<HTMLElement>("#rc9-wheel-boundary")!;
  inner.scrollTop = inner.scrollHeight - inner.clientHeight - 80;
  attachSmoothWheelScroll(document, "high");
  const events: Array<{ trusted: boolean; prevented: boolean; remaining: number }> = [];
  document.addEventListener("wheel", event => {
    if (inner.contains(event.target as Node)) {
      events.push({ trusted: event.isTrusted, prevented: event.defaultPrevented, remaining: inner.scrollHeight - inner.clientHeight - inner.scrollTop });
      inner.dataset.wheelEvents = JSON.stringify(events);
    }
  });
  const samples: number[] = [];
  const sample = () => {
    samples.push(inner.scrollTop);
    inner.dataset.samples = JSON.stringify(samples.slice(-240));
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}
