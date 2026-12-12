import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { ADMIN_SESSION, BASE_MEMBERS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { useParticipantAudioPreferences } from "../../src/hooks/useParticipantAudioPreferences";
import { participantAudioStorageKey } from "../../src/lib/participant-audio-preferences";
import type { VoiceParticipant } from "../../src/lib/app-types";

export async function runRC9ParticipantAudioFlow(): Promise<string[]> {
  const host = document.createElement("section");
  const style = document.createElement("style");
  let root = createRoot(host);
  const a = ADMIN_SESSION.userId, b = "rc9-other-owner";
  const keys = [participantAudioStorageKey(a), participantAudioStorageKey(b), "hc_stream_audio_prefs", "hc_template_ui_prefs_v2"];
  const saved = keys.map(key => localStorage.getItem(key));
  const attrs = ["data-layout", "data-compact", "data-smooth-scroll", "data-scroll-level", "data-season"];
  const savedAttrs = attrs.map(name => document.documentElement.getAttribute(name));
  const ac = new AudioContext();
  const connections: RTCPeerConnection[] = [];
  const generators: MediaStreamTrack[] = [];
  const sources = ["bob-old", "bob-second", "eve-stream", "bob-replacement", "direct-new"].map(id => ({
    id, stream: ac.createMediaStreamDestination().stream,
  }));
  const receiveReplacement = async (): Promise<MediaStream> => {
    const sender = new RTCPeerConnection({ iceServers: [] });
    const receiver = new RTCPeerConnection({ iceServers: [] });
    connections.push(sender, receiver);
    const destination = ac.createMediaStreamDestination();
    // Generate an actual quiet test signal; a destination with no connected
    // producer can yield no RTP packets in Chromium.
    const oscillator = ac.createOscillator();
    const gain = ac.createGain();
    gain.gain.value = 0.01;
    oscillator.connect(gain); gain.connect(destination);
    oscillator.start();
    void ac.resume().catch(() => {});
    const track = destination.stream.getAudioTracks()[0];
    generators.push(track);
    sender.addTrack(track, destination.stream);
    const remote = new MediaStream();
    receiver.ontrack = event => remote.addTrack(event.track);
    const gather = async (pc: RTCPeerConnection) => {
      if (pc.iceGatheringState === "complete") return;
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer);
          pc.removeEventListener("icegatheringstatechange", changed);
          if (error) reject(error); else resolve();
        };
        const changed = () => { if (pc.iceGatheringState === "complete") finish(); };
        const timer = setTimeout(() => finish(new Error("Local audio ICE gathering timed out")), 10000);
        pc.addEventListener("icegatheringstatechange", changed);
        changed();
      });
    };
    await sender.setLocalDescription(await sender.createOffer());
    await gather(sender);
    await receiver.setRemoteDescription(sender.localDescription!);
    await receiver.setLocalDescription(await receiver.createAnswer());
    await gather(receiver);
    await sender.setRemoteDescription(receiver.localDescription!);
    const deadline = performance.now() + 10000;
    while (performance.now() < deadline) {
      const stats = await receiver.getStats();
      const inbound = [...stats.values()].some(report => report.type === "inbound-rtp" &&
        (report.kind ?? report.mediaType) === "audio" && Number(report.packetsReceived) > 0);
      if (inbound && remote.getAudioTracks().some(track => track.readyState === "live")) return remote;
      await new Promise<void>(resolve => setTimeout(resolve, 50));
    }
    throw new Error("Local RTC replacement did not receive audio packets");
  };
  const metadata = (id: string, userId: string) => ({ [id]: { userId, deviceId: "dev-" + userId } });
  const startMeta = { ...metadata("bob-old", "u-bob"), ...metadata("bob-second", "u-bob"), ...metadata("eve-stream", "eve") };
  const members = [...BASE_MEMBERS, { ...BASE_MEMBERS[1], user_id: "eve", username: "eve", display_name: "Eve" }];
  const participants: VoiceParticipant[] = members.map((m, i) => ({ user_id: m.user_id, device_id: "dev-" + m.user_id,
    muted: false, deafened: false, speaking: false, cam_on: false, screen_on: false, joined_at: i }));
  const props = makeWorkspaceProps({ members, voiceRooms: { "voice-1": participants }, activeChannelId: "voice-1",
    callConnectedAt: Date.now() - 60000, callStatus: "connected" });
  let selectOwner: (id: string) => void = () => {};
  let setStreams: (streams: typeof sources) => void = () => {};
  let setMeta: (value: typeof startMeta) => void = () => {};
  let setScope: (scope: string) => void = () => {};
  let setGroup: (group: boolean) => void = () => {};
  let setDeafen: (deafen: boolean) => void = () => {};
  let controls!: ReturnType<typeof useParticipantAudioPreferences>;

  function Fixture() {
    const [owner, changeOwner] = useState(a);
    const [streams, changeStreams] = useState(sources.slice(0, 3));
    const [meta, changeMeta] = useState(startMeta);
    const [scope, changeScope] = useState("call-1");
    const [group, changeGroup] = useState(true);
    const [deafened, changeDeafened] = useState(false);
    selectOwner = changeOwner; setStreams = changeStreams; setMeta = changeMeta; setScope = changeScope;
    setGroup = changeGroup; setDeafen = changeDeafened;
    controls = useParticipantAudioPreferences({
      accountId: owner, callScope: scope, active: true,
      directPeer: group ? null : "u-bob", streams, metadata: meta,
    });
    return <CoreMessageProvider value={createCoreMessageLookup("en", {})}>
      <TemplateWorkspace {...props} {...controls} session={{ ...ADMIN_SESSION, userId: owner }}
        callTopology={group ? "sfu" : "p2p-mesh"} activeVoiceChannelId={group ? "voice-1" : null}
        activeChannelId={group ? "voice-1" : "dm-bob"} peerUserId={group ? null : "u-bob"}
        remoteStreams={streams} remoteStreamMeta={meta} deafened={deafened} />
    </CoreMessageProvider>;
  }
  const query = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) { if (condition()) return; await new Promise<void>(r => requestAnimationFrame(() => r())); }
    throw new Error("RC9 durable participant audio: " + label);
  };
  const audio = (id: string) => query<HTMLAudioElement>('audio[data-remote-audio="' + id + '"]');
  const audioIs = (id: string, volume: number, muted: boolean) => !!audio(id) && Math.abs(audio(id).volume - volume) < 0.001 && audio(id).muted === muted;
  const row = () => query<HTMLElement>('[data-view="dm:u-bob"]');
  const menu = () => query<HTMLElement>("#ctx-menu");
  const slider = () => menu()?.querySelector<HTMLInputElement>("input[type=range]");
  const mute = () => menu()?.querySelector<HTMLButtonElement>(".ctx-peer-mute");
  let openCount = 0;
  const open = async () => {
    openCount++;
    row().focus();
    row().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 220 }));
    await wait(() => !!slider(), "peer context #" + openCount + " (owner " + [...controls.peerAudioPrefs.keys()].join(",") + ")");
  };
  const close = async () => {
    menu().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await wait(() => !menu(), "peer context closed");
  };
  const volume = (v: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider(), v);
    slider()!.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    localStorage.removeItem(keys[0]); localStorage.removeItem(keys[1]);
    localStorage.setItem(keys[2], JSON.stringify({ "bob-old": { volume: 0.01, muted: true } }));
    localStorage.setItem(keys[3], JSON.stringify({ layout: "focus" }));
    const css = await fetch("/signed-widget-test-theme.css");
    if (!css.ok) throw new Error("Missing actual template stylesheet");
    style.textContent = await css.text();
    document.head.appendChild(style); document.body.appendChild(host);
    root.render(<Fixture/>);
    await wait(() => audioIs("bob-old", 1, false) && audioIs("eve-stream", 1, false) && !!row(), "legacy unscoped values not inherited");
    await open(); volume("37");
    await wait(() => audioIs("bob-old", .37, false) && audioIs("bob-second", .37, false), "peer volume on all owned streams");
    // A real per-stream UI override remains independent until the participant action changes that field.
    await close();
    query<HTMLButtonElement>("#call-settings-toggle").click();
    await wait(() => !!query<HTMLInputElement>(".call-volume-row input"), "call stream settings");
    const override = query<HTMLInputElement>(".call-volume-row input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(override, "21");
    override.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(() => audioIs("bob-old", .21, false) && audioIs("bob-second", .37, false), "stream override preserved");
    query<HTMLButtonElement>("#call-settings-toggle").click();
    await open(); mute()!.click();
    await wait(() => audioIs("bob-old", .21, true) && audioIs("bob-second", .37, true) && audioIs("eve-stream", 1, false), "participant mute wins without changing volume");
    await close();
    // Media can precede SFU track metadata. Unknown identity remains muted, then
    // receives saved preferences immediately once metadata arrives.
    const received = await receiveReplacement();
    const replacedSource = { id: sources[3].id, stream: received };
    setStreams([replacedSource, sources[2]]);
    await wait(() => audioIs("bob-replacement", 1, true) && !audio("bob-old"), "new stream stays quiet before attribution");
    setMeta({ ...metadata("bob-replacement", "u-bob"), ...metadata("eve-stream", "eve") });
    await wait(() => audioIs("bob-replacement", .37, true) && audioIs("eve-stream", 1, false), "replacement inherits exact owner");
    if (audio("bob-replacement").srcObject !== received) throw new Error("Actual RTC receiver stream is not the playback source");
    await open();
    if (slider()?.value !== "37" || mute()?.getAttribute("aria-pressed") !== "true") throw new Error("Context did not restore saved participant state");
    mute()!.click();
    await wait(() => audioIs("bob-replacement", .37, false), "unmute preserves durable volume");
    await close();
    // Metadata can be lost and reacquired while an unmuted peer has a saved
    // low volume. Inspect the native property setter at the transition, not
    // just the settled state: releasing mute at volume=1 is a regression.
    setMeta(metadata("eve-stream", "eve"));
    await wait(() => audioIs("bob-replacement", 1, true), "metadata lost, source remains muted");
    const replacement = audio("bob-replacement");
    const mutedDescriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "muted")!;
    const releases: number[] = [];
    Object.defineProperty(replacement, "muted", {
      configurable: true, get() { return mutedDescriptor.get!.call(this); },
      set(value: boolean) {
        if (!value && mutedDescriptor.get!.call(this)) releases.push(this.volume);
        mutedDescriptor.set!.call(this, value);
      },
    });
    try {
      setMeta({ ...metadata("bob-replacement", "u-bob"), ...metadata("eve-stream", "eve") });
      await wait(() => audioIs("bob-replacement", .37, false), "metadata restored with unmuted low-volume preference");
      if (!releases.length || releases.some(v => Math.abs(v - .37) > .001)) {
        throw new Error("Mute released before volume was restored: " + JSON.stringify(releases));
      }
    } finally { Reflect.deleteProperty(replacement, "muted"); }
    setDeafen(true);
    await wait(() => audioIs("bob-replacement", .37, true) && audioIs("eve-stream", 1, true), "global deafen overrides");
    setDeafen(false);
    await wait(() => audioIs("bob-replacement", .37, false), "global deafen release");
    // Configure the same participant before any active stream exists.
    setStreams([]);
    await wait(() => !audio("bob-replacement"), "no live audio");
    await open(); volume("44"); mute()!.click(); await close();
    setScope("call-2"); setGroup(false); setMeta({}); setStreams([sources[4]]);
    await wait(() => audioIs("direct-new", .44, true), "direct reconnect inherits offline-configured preference");
    // Account switching must not reuse either durable or temporary overrides.
    const oldAction = controls.setPeerAudioPreference;
    selectOwner(b);
    await wait(() => audioIs("direct-new", 1, false), "other account default");
    oldAction("u-bob", { volume: .01 });
    if (controls.peerAudioPrefs.has("u-bob")) throw new Error("Stale callback changed new account");
    selectOwner(a);
    await wait(() => audioIs("direct-new", .44, true), "original account restores its own preferences");
    if (localStorage.getItem(keys[1]) || localStorage.getItem(keys[2]) !== JSON.stringify({ "bob-old": { volume: 0.01, muted: true } })) throw new Error("Foreign or legacy storage mutated");
    // Real component teardown/remount reads persistent values before playback.
    root.unmount(); root = createRoot(host); root.render(<Fixture/>);
    await wait(() => audioIs("bob-old", .44, true) && audioIs("bob-second", .44, true) && audioIs("eve-stream", 1, false), "persistent state restored, old stream override not restored");
    return ["rc9-peer-durable-stream-replacement", "rc9-peer-stream-override-and-global-deafen",
      "rc9-peer-preconfigure-and-direct-reconnect", "rc9-peer-account-isolation-and-remount"];
  } finally {
    root.unmount(); host.remove(); style.remove();
    connections.forEach(pc => pc.close());
    generators.forEach(track => track.stop());
    sources.forEach(({stream}) => stream.getTracks().forEach(track => track.stop()));
    await ac.close();
    keys.forEach((key, i) => saved[i] === null ? localStorage.removeItem(key) : localStorage.setItem(key, saved[i]!));
    attrs.forEach((key, i) => savedAttrs[i] === null ? document.documentElement.removeAttribute(key) : document.documentElement.setAttribute(key, savedAttrs[i]!));
  }
}
