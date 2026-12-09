import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateCallSurface } from "../../src/components/template/TemplateCallSurface";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import type { Member } from "../../src/lib/chat-types";

export async function runCallSurfaceLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const selfMember: Member = {
    user_id: "u1", username: "alice", display_name: "Alice {peer}", role: "admin",
    identity_pubkey: "k1", online: true, status_text: "", status_color: "#5865F2", online_device_ids: ["dev-1"],
  };
  const peerMember: Member = {
    user_id: "u2", username: "bob", display_name: "Bob {count}", role: "member",
    identity_pubkey: "k2", online: true, status_text: "", status_color: "#5865F2", online_device_ids: ["dev-2"],
  };
  const catalogs = {
    ru: LEGACY_RUSSIAN,
    ja: {
      "call.title.p2pVoice": "P2P音声通話",
      "call.scope.p2p": "{peer} と直接P2P",
      "call.scope.sfu": "{count} 人参加 · Go-SFU",
      "call.units.ms": "{value} ミリ秒",
      "call.stage.connected": "接続済み",
      "call.duration": "通話時間",
      "call.header.detach": "通話を切り離す",
      "call.controls.label": "通話コントロール",
      "call.controls.mic": "マイク",
      "call.controls.end": "終了",
      "call.footer.e2eeActive": "Media E2EE v4 有効",
      "call.diag.deafened": "音声がミュートされています。",
      "call.hiddenBar.region": "アクティブな通話（折りたたみ）",
      "call.hiddenBar.micShort": "マイク",
      "call.telemetry.ping": "ピン:",
      "call.units.kbps": "{value} キロbps",
      "call.popover.title": "通話設定",
      "dialogs.voiceRoom.self": "{name} (あなた)",
    },
  };
  const connectedAt = Date.now() - 60_000;
  let detachedClicks = 0;
  let micClicks = 0;
  let showPipClicks = 0;
  let choose: (locale: string) => void = () => {};
  let setVoiceMode: (voice: boolean) => void = () => {};
  let setHiddenMode: (hidden: boolean) => void = () => {};
  function Fixture() {
    const [locale, setLocale] = useState("en");
    const [voice, setVoice] = useState(false);
    const [hidden, setHidden] = useState(false);
    choose = setLocale;
    setVoiceMode = setVoice;
    setHiddenMode = setHidden;
    return (
      <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
        <TemplateCallSurface
          callStatus="connected"
          callTopology={voice ? "sfu" : "p2p-mesh"}
          activeVoiceChannelId={voice ? "voice-1" : null}
          voiceChannel={voice ? { channel_id: "voice-1", name: "Voice {count} 日本語", kind: "voice", max_participants: 10 } : null}
          voiceParticipants={voice ? [
            { user_id: "u1", device_id: "dev-1", muted: false, deafened: false, cam_on: false, screen_on: true, speaking: true, joined_at: 1 },
            { user_id: "u2", device_id: "dev-2", muted: true, deafened: true, cam_on: false, screen_on: false, speaking: false, joined_at: 2 },
          ] : []}
          peerMember={peerMember}
          selfMember={selfMember}
          members={[selfMember, peerMember]}
          callConnectedAt={connectedAt}
          iceState="connected"
          mediaE2eeActive={true}
          micOn={true}
          deafened={true}
          localSpeaking={false}
          remoteSpeaking={false}
          camOn={false}
          screenOn={false}
          localStream={null}
          screenStream={null}
          remoteStreams={[]}
          remoteStreamMeta={{}}
          streamAudioPrefs={{}}
          streamStats={{ rttMs: 18, outBitrateMbps: "0", inBitrateMbps: "0", outFps: 0, inFps: 0, outRes: "", inRes: "", outCodec: "", inCodec: "", encoder: "" }}
          packetLossPct={2}
          inlineDock={!hidden}
          detached={hidden}
          pipHidden={hidden}
          onShowPip={() => { showPipClicks++; }}
          onToggleDetached={() => { detachedClicks++; }}
          onReturnToChat={() => {}}
          onToggleMic={() => { micClicks++; }}
          onToggleDeafen={() => {}}
          onToggleCam={() => {}}
          onToggleScreen={() => {}}
          onOpenStreamSettings={() => {}}
          onFinish={() => {}}
          onFullscreenStream={() => {}}
          p2pSendProgress={null}
          p2pRecvProgress={null}
          onSendP2PFile={() => {}}
          onCancelP2P={() => {}}
          incomingCall={null}
          onAcceptIncoming={() => {}}
          onRejectIncoming={() => {}}
        />
      </CoreMessageProvider>
    );
  }
  const wait = async (cond: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (cond()) return;
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
    throw new Error("Call surface fixture: " + label);
  };
  const el = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)!;
  try {
    root.render(<Fixture />);
    await wait(() => Boolean(el("#call-surface")), "mounted");
    if (el("#demo-call-title").textContent !== "P2P voice call") throw new Error("English call title missing");
    if (el("#call-scope-caption").textContent !== "Direct P2P · Bob {count} · E2EE v4 · 18 ms") throw new Error("English P2P scope caption mismatch");
    if (el("#call-stage-label").textContent !== "Connected") throw new Error("English stage label mismatch");
    if (el("#call-clock").getAttribute("aria-label") !== "Call duration") throw new Error("English duration label mismatch");
    if (el("#call-peer-caption").textContent !== "Direct P2P connection") throw new Error("English peer caption mismatch");
    const selfIndicator = el("#call-p2p-self-indicator > span:not([aria-hidden=true])");
    if (selfIndicator.textContent !== "You · mic on") throw new Error(`English self indicator mismatch: ${selfIndicator.textContent}`);
    const surface = el("#call-surface");
    const clock = el("#call-clock");
    const elapsedSeconds = () => {
      const [minutes, seconds] = (clock.textContent ?? "").split(":").map(Number);
      return minutes * 60 + seconds;
    };
    await wait(() => elapsedSeconds() >= 60, "initial call duration");
    const elapsedBeforeLocaleChange = elapsedSeconds();
    choose("ja");
    await wait(() => el("#demo-call-title").textContent === "P2P音声通話", "Japanese call title");
    if (el("#call-surface") !== surface || el("#call-clock") !== clock) throw new Error("Locale switch remounted call surface");
    if (elapsedSeconds() < elapsedBeforeLocaleChange) throw new Error("Locale switch reset call duration");
    await wait(() => elapsedSeconds() > elapsedBeforeLocaleChange, "call duration keeps advancing after locale switch");
    if (el("#call-scope-caption").textContent !== "Bob {count} と直接P2P · E2EE v4 · 18 ミリ秒") throw new Error("Japanese P2P scope caption mismatch");
    if (el("#call-clock").getAttribute("aria-label") !== "通話時間") throw new Error("Japanese duration label mismatch");
    if (el("#call-peer-caption").textContent !== "Direct P2P connection") throw new Error("Japanese English fallback failed");
    el<HTMLButtonElement>("#call-dock-toggle").click();
    if (detachedClicks !== 1) throw new Error("Detach callback failed");
    setVoiceMode(true);
    await wait(() => el("#demo-call-title").textContent === "Voice {count} 日本語", "SFU voice title");
    if (el("#call-scope-caption").textContent !== "2 人参加 · Go-SFU · E2EE v4 · 18 ミリ秒") throw new Error("Japanese SFU scope caption mismatch");
    if (!el("#call-group-tiles").textContent?.includes("Alice {peer} (あなた)")) throw new Error("Japanese SFU self label mismatch");
    choose("ru");
    await wait(() => el("#call-scope-caption").textContent === "Go-SFU · 2 уч. · E2EE v4 · 18 мс", "Russian SFU scope caption");
    if (!el("#call-group-tiles").textContent?.includes("Alice {peer} (Вы)")) throw new Error("Russian SFU self label mismatch");
    if (!host.querySelector('span[title="Микрофон выключен"]')) throw new Error("Russian muted tooltip missing");
    if (!el("#call-audio-diagnostic").textContent?.includes("Звук отключён вами")) throw new Error("Russian diagnostic notice missing");
    choose("ja");
    await wait(() => Boolean(el("#call-audio-diagnostic").textContent?.includes("音声がミュートされています。")), "Japanese diagnostic notice");
    if (el(".call-controls").getAttribute("aria-label") !== "通話コントロール") throw new Error("Japanese controls label mismatch");
    el<HTMLButtonElement>("#call-mute").click();
    if (micClicks !== 1) throw new Error("Mic callback failed");
    el<HTMLButtonElement>("#call-stats-toggle").click();
    await wait(() => Boolean(el("#call-telemetry-hud")?.textContent?.includes("ピン:")), "Japanese telemetry HUD");
    el<HTMLButtonElement>("#call-settings-toggle").click();
    await wait(() => Boolean(el("#call-settings-popover")?.textContent?.includes("通話設定")), "Japanese settings popover");
    setHiddenMode(true);
    await wait(() => Boolean(el("#call-hidden-bar")), "hidden bar mounted");
    if (el("#call-hidden-bar").getAttribute("aria-label") !== "アクティブな通話（折りたたみ）") throw new Error("Japanese hidden bar label mismatch");
    el<HTMLButtonElement>("#call-hidden-bar-expand").click();
    if (showPipClicks !== 1) throw new Error("Show PiP callback failed");
    return ["call-surface-localized-header-and-captions", "call-surface-localized-sfu-participants-and-tooltips", "call-surface-localized-controls-diagnostics-and-hidden-bar"];
  } finally {
    root.unmount();
    host.remove();
  }
}
