import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { BASE_CHANNELS, BASE_MEMBERS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import type { ChatMessage } from "../../src/lib/chat-types";
import type { VoiceParticipant } from "../../src/lib/app-types";
import type { StreamAudioPreference } from "../../src/lib/workspace-peer-controls";

export async function runRC9PeerContextFlow(): Promise<string[]> {
  const host = document.createElement("section");
  const style = document.createElement("style");
  const prefsKey = "hc_template_ui_prefs_v2";
  const oldPrefs = localStorage.getItem(prefsKey);
  const oldAttributes = ["data-layout", "data-compact", "data-smooth-scroll", "data-scroll-level", "data-season"].map(name => [name, document.documentElement.getAttribute(name)] as const);
  localStorage.setItem(prefsKey, JSON.stringify({ layout: "focus" }));
  const root = createRoot(host);
  const ctx = new AudioContext();
  const sources = ["bob-a", "bob-b", "eve-a", "unknown"].map(id => {
    const dst = ctx.createMediaStreamDestination();
    return { id, stream: dst.stream };
  });
  const third = { ...BASE_MEMBERS[1], user_id: "eve", username: "eve", display_name: "Eve" };
  const fourth = { ...BASE_MEMBERS[1], user_id: "no-dm", username: "new", display_name: "New peer" };
  const members = [...BASE_MEMBERS, third, fourth];
  const channels = [...BASE_CHANNELS, { channel_id: "dm-eve", name: "dm", kind: "dm" as const, allowed_users: ["u-admin", "eve"] }];
  const first: ChatMessage = { seq: 10, message_id: "bob-latest", channel_id: "dm-bob", sender_user_id: "u-admin", sender_device_id: "dev-1", key_epoch: 1, text: "My latest\n message", created_at: 1700000010 };
  const other: ChatMessage = { ...first, seq: 15, message_id: "eve-latest", channel_id: "dm-eve", sender_user_id: "eve", text: "Other peer message" };
  const initial = [other, first, { ...first, seq: 9, message_id: "older", text: "Old text" }, { ...first, seq: 19, message_id: "public", channel_id: "general", text: "PUBLIC NOT A DM" }];
  const participants: VoiceParticipant[] = members.slice(0, 3).map((m, i) => ({ user_id: m.user_id, device_id: "d" + i, muted: false, deafened: false, speaking: false, cam_on: false, screen_on: false, joined_at: i }));
  const dms: string[] = [];
  let setCached: (m: ChatMessage[]) => void = () => {};
  let setNewer: (p: Record<string, boolean>) => void = () => {};
  let setLocale: (locale: string) => void = () => {};
  let setGroup: (group: boolean) => void = () => {};
  let setActive: (id: string) => void = () => {};
  let setDeafen: (deafen: boolean) => void = () => {};
  let setStreams: (streams: typeof sources) => void = () => {};
  const props = makeWorkspaceProps({
    channels, members, voiceRooms: { "voice-1": participants },
    onOpenOrCreateDM: async id => { dms.push(id); },
    callStatus: "connected", callConnectedAt: Date.now() - 60000,
  });
  function Fixture() {
    const [cached, updateCached] = useState(initial);
    const [newer, updateNewer] = useState<Record<string, boolean>>({});
    const [locale, updateLocale] = useState("en");
    const [group, updateGroup] = useState(true);
    const [active, updateActive] = useState("voice-1");
    const [deafened, updateDeafen] = useState(false);
    const [streams, updateStreams] = useState(sources);
    const [prefs, setPrefs] = useState<Record<string, StreamAudioPreference>>({});
    setCached = updateCached; setNewer = updateNewer; setLocale = updateLocale;
    setGroup = updateGroup; setActive = updateActive; setDeafen = updateDeafen; setStreams = updateStreams;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, { ru: LEGACY_RUSSIAN })}>
      <TemplateWorkspace {...props}
        activeChannelId={active} cachedMessages={cached} hasNewerByChannel={newer}
        messages={cached.filter(m => m.channel_id === active)}
        callTopology={group ? "sfu" : "p2p-mesh"}
        activeVoiceChannelId={group ? "voice-1" : null} peerUserId={group ? null : "u-bob"}
        remoteStreams={streams}
        remoteStreamMeta={group ? { "bob-a": { userId: "u-bob", deviceId: "d1" }, "bob-b": { userId: "u-bob", deviceId: "d1" }, "eve-a": { userId: "eve", deviceId: "d2" } } : {}}
        deafened={deafened}
        streamAudioPrefs={prefs} setStreamAudioPrefs={setPrefs}
      />
    </CoreMessageProvider>;
  }
  const query = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) { if (condition()) return; await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); }
    throw new Error("RC9 peer context: " + label);
  };
  const row = (peer: string) => query<HTMLButtonElement>('[data-view="dm:' + peer + '"]');
  const subtitle = (peer: string) => row(peer)?.querySelector(".nav-subtitle-text");
  const audio = (id: string) => query<HTMLAudioElement>('audio[data-remote-audio="' + id + '"]');
  const menu = () => query<HTMLElement>("#ctx-menu");
  const slider = () => menu()?.querySelector<HTMLInputElement>("input[type=range]");
  const mute = () => menu()?.querySelector<HTMLButtonElement>(".ctx-peer-mute");
  const context = async (target: HTMLElement) => {
    target.focus();
    const box = target.getBoundingClientRect();
    target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 5, clientY: box.top + 5 }));
    await wait(() => !!menu(), "menu opens");
  };
  const close = async () => {
    menu().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await wait(() => !menu(), "menu closes");
  };
  const volume = (v: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), v);
    slider()!.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const audioIs = (id: string, value: number, muted: boolean) => Math.abs(audio(id)?.volume - value) < 0.001 && audio(id)?.muted === muted;
  try {
    const css = await fetch("/signed-widget-test-theme.css");
    if (!css.ok) throw new Error("Missing actual template stylesheet");
    style.textContent = await css.text();
    document.head.appendChild(style); document.body.appendChild(host);
    root.render(<Fixture/>);
    await wait(() => subtitle("u-bob")?.textContent === "You: My latest message" && !!audio("bob-a"), "cached DM and call mount");
    if (subtitle("eve")?.textContent !== "Other peer message" || subtitle("eve")?.querySelector(".dm-preview-prefix") ||
        subtitle("no-dm")?.textContent !== "No messages" || !subtitle("u-bob")?.querySelector("strong.dm-preview-prefix")) throw new Error("DM prefix or channel isolation incorrect");
    setNewer({ "dm-bob": true });
    await wait(() => subtitle("u-bob")?.textContent === "History not loaded", "stale history window hidden");
    setNewer({});
    setCached([...initial, { ...first, seq: 20, message_id: "incoming", sender_user_id: "u-bob", text: "Incoming" }]);
    await wait(() => subtitle("u-bob")?.textContent === "Incoming" && !subtitle("u-bob")?.querySelector(".dm-preview-prefix"), "incoming updates preview");
    setLocale("ru"); setCached(initial);
    await wait(() => subtitle("u-bob")?.textContent === "Вы: My latest message", "live locale prefix");
    setLocale("en");
    // Actual call tile, actual HTMLAudioElements, multiple streams for one participant.
    const tile = () => Array.from(document.querySelectorAll<HTMLElement>(".call-group-member")).find(el => el.textContent?.includes("Боб"))!;
    await wait(() => !!tile() && audioIs("bob-a", 1, false), "group tile and audio");
    if (!tile().hasAttribute("aria-haspopup")) throw new Error("Call tile has no context access");
    await context(tile());
    await wait(() => !!slider() && document.activeElement === slider(), "slider focus");
    volume("37");
    await wait(() => audioIs("bob-a", .37, false) && audioIs("bob-b", .37, false), "local volume applied to both streams");
    if (!audioIs("eve-a", 1, false) || !audioIs("unknown", 1, false)) throw new Error("Unrelated stream volume changed");
    mute()!.click();
    await wait(() => audioIs("bob-a", .37, true) && audioIs("bob-b", .37, true) && mute()?.getAttribute("aria-pressed") === "true", "local mute");
    mute()!.click();
    await wait(() => audioIs("bob-a", .37, false) && audioIs("bob-b", .37, false), "unmute preserves volume");
    setDeafen(true);
    await wait(() => audioIs("bob-a", .37, true) && audioIs("eve-a", 1, true), "global deafen still overrides");
    setDeafen(false);
    await wait(() => audioIs("bob-a", .37, false), "deafen release");
    const tileBefore = tile(); await close();
    await wait(() => document.activeElement === tileBefore, "call focus restored");
    // Voice directory expanded list: same real controls, no join callback.
    const chevron = query<HTMLButtonElement>('[data-voice-expand="voice-1"]') || query<HTMLButtonElement>(".voice-room-head button:last-child");
    if (!chevron) throw new Error("Missing voice expand");
    chevron.click();
    const voiceRow = () => Array.from(document.querySelectorAll<HTMLElement>(".voice-detail-item")).find(el => el.textContent?.includes("Боб"))!;
    await wait(() => !!voiceRow() && !!voiceRow().getClientRects().length, "expanded participant");
    await context(voiceRow());
    await wait(() => slider()?.value === "37", "shared local audio prefs in directory");
    await close();
    setStreams([]);
    await wait(() => !audio("bob-a"), "temporarily absent audio");
    voiceRow().focus();
    voiceRow().dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, clientX: innerWidth - 10, clientY: innerHeight - 10,
    }));
    await wait(() => !!menu() && !slider(), "context before stream arrives");
    const focusBeforeResize = document.activeElement;
    setStreams(sources);
    await wait(() => {
      const rect = menu()?.getBoundingClientRect();
      return !!slider() && !!rect && rect.bottom <= innerHeight - 7 && rect.right <= innerWidth - 7;
    }, "context reclamped after audio arrives");
    if (document.activeElement !== focusBeforeResize) throw new Error("Context resize stole keyboard focus");
    await close();

    // In a text-channel mobile-style members modal the menu must be on the top layer.
    setActive("general");
    await wait(() => !!query("#members-toggle"), "general workspace");
    query<HTMLButtonElement>("#members-toggle").click();
    const drawer = () => query<HTMLDialogElement>("#members-dialog");
    await wait(() => drawer()?.open, "members drawer");
    const bob = Array.from(drawer().querySelectorAll<HTMLButtonElement>(".roster-member")).find(el => el.textContent?.includes("Боб"))!;
    await context(bob);
    await wait(() => !!slider() && document.activeElement === slider(), "drawer context focus");
    if (!drawer().contains(menu())) throw new Error("Context panel outside modal");
    const r = slider()!.getBoundingClientRect();
    if (!slider()!.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))) throw new Error("Modal clipped/inert context slider");
    menu().querySelectorAll("button")[1].click();
    await wait(() => !drawer().open && dms.join() === "u-bob", "context DM closes drawer and targets exact peer");
    // No controls for nonactive peer and direct call fallback only for its actual peer.
    setGroup(false); setActive("dm-bob"); setStreams(sources.slice(0, 2));
    await wait(() => !!query("#call-person-tile"), "direct call tile");
    await context(query("#call-person-tile"));
    await wait(() => slider()?.value === "37", "direct P2P peer fallback");
    await close();
    await context(row("eve"));
    if (slider()) throw new Error("Audio controls offered for peer outside active direct call");
    await close();
    return ["rc9-dm-preview-cache-and-channel-isolation", "rc9-peer-audio-multi-stream-and-deafen", "rc9-peer-context-voice-directory-and-modal", "rc9-peer-context-direct-call-and-unrelated-peer"];
  } finally {
    root.unmount(); host.remove(); style.remove();
    for (const { stream } of sources) stream.getTracks().forEach(t => t.stop());
    await ctx.close();
    if (oldPrefs === null) localStorage.removeItem(prefsKey); else localStorage.setItem(prefsKey, oldPrefs);
    oldAttributes.forEach(([key, value]) => value === null ? document.documentElement.removeAttribute(key) : document.documentElement.setAttribute(key, value));
  }
}
