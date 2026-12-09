import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateCallSurface, type TemplateCallSurfaceProps } from "../../src/components/template/TemplateCallSurface";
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
      "call.p2pConsent.label": "直接P2P接続の要求",
      "call.p2pConsent.accept": "P2Pを承認",
      "call.incoming.title": "P2P着信",
      "call.incoming.acceptE2ee": "応答 (E2EE有効化)",
      "call.reconnect.title": "通話が切断されました",
      "call.reconnect.action": "再接続",
      "call.transfer.incomingFile": "P2P受信ファイル:",
      "call.transfer.sending": "{percent}%：{name} を送信中",
      "call.transfer.receiving": "{percent}%：{name} を受信中",
      "call.transfer.accept": "受信する",
      "call.transfer.send": "送信",
      "call.transfer.stop": "停止",
    },
  };
  const connectedAt = Date.now() - 60_000;
  type OverlayMode = "none" | "consent" | "incoming" | "audioIncoming" | "reconnect" | "transfer" | "receiving";
  const consent: NonNullable<TemplateCallSurfaceProps["pendingFileP2PConnect"]> = {
    callId: "consent-1", fromUserId: "u2", fromDeviceId: "dev-2", voiceChannelId: "voice-1",
    sdp: "", sdpType: "offer", receivedAt: Date.now(), expiresAt: Date.now() + 60_000,
  };
  const incoming: NonNullable<TemplateCallSurfaceProps["incomingCall"]> = {
    callId: "incoming-1", fromUserId: "u2", fromDeviceId: "dev-2",
    sdp: "", sdpType: "offer", video: true, mediaE2EE: true, mediaE2EEVersion: 4,
    requiresE2EEEnable: true, replacesActiveCall: false,
  };
  const audioIncoming = { ...incoming, video: false, requiresE2EEEnable: false };
  const disconnected: NonNullable<TemplateCallSurfaceProps["disconnectedCallPeer"]> = {
    userId: "u2", video: false, mediaE2EE: true, reason: "ice_failed",
  };
  const filename = "report-{percent}-日本語.pdf";
  const offer = { id: "offer-1", name: filename, size: 2048 };
  const sendProgress = { ...offer, pct: 50, bytes: 1024, total: 2048 };
  const receiveProgress = { ...offer, pct: 75, bytes: 1536, total: 2048 };
  const actions: string[] = [];
  const sentFiles: File[] = [];
  let setOverlayMode: (mode: OverlayMode) => void = () => {};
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
    const [overlay, setOverlay] = useState<OverlayMode>("none");
    setOverlayMode = setOverlay;
    choose = setLocale;
    setVoiceMode = setVoice;
    setHiddenMode = setHidden;
    return (
      <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
        <TemplateCallSurface
          callStatus={overlay === "reconnect" || overlay === "audioIncoming" || overlay === "incoming" ? "idle" : "connected"}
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
          pendingFileP2PConnect={overlay === "consent" ? consent : null}
          onAcceptFileP2PConnect={() => { actions.push("consent:accept"); }}
          onRejectFileP2PConnect={() => { actions.push("consent:reject"); }}
          p2pPendingOffer={overlay === "transfer" ? offer : null}
          p2pSendProgress={overlay === "transfer" ? sendProgress : null}
          p2pRecvProgress={overlay === "receiving" ? receiveProgress : null}
          onP2PDecision={(accept) => { actions.push("transfer:decision:" + accept); }}
          onSendP2PFile={(file) => { sentFiles.push(file); actions.push("transfer:send"); }}
          onCancelP2P={() => { actions.push("transfer:cancel"); }}
          incomingCall={overlay === "incoming" ? incoming : overlay === "audioIncoming" ? audioIncoming : null}
          onAcceptIncoming={(video, autoEnableE2EE) => { actions.push("incoming:accept:" + video + ":" + autoEnableE2EE); }}
          onRejectIncoming={() => { actions.push("incoming:reject"); }}
          disconnectedCallPeer={overlay === "reconnect" ? disconnected : null}
          onReconnectCall={() => { actions.push("reconnect:retry"); }}
          onDismissReconnect={() => { actions.push("reconnect:dismiss"); }}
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
  // Floating overlays are portalled to document.body, outside the fixture host.
  const overlayElement = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const sectionByHeading = (heading: string) =>
    Array.from(document.querySelectorAll("h3")).find((node) => node.textContent === heading)?.closest("section");
  const assertText = (node: Element | null | undefined, expected: string) => {
    if (!node?.textContent?.includes(expected)) throw new Error("Missing overlay text: " + expected);
  };
  const clickLabel = (node: Element | null | undefined, label: string) => {
    const button = Array.from(node?.querySelectorAll<HTMLButtonElement>("button") ?? [])
      .find((candidate) => candidate.textContent?.trim() === label);
    if (!button || button.disabled) throw new Error("Missing enabled overlay action: " + label);
    button.click();
  };
  const assertActions = (...expected: string[]) => {
    if (JSON.stringify(actions) !== JSON.stringify(expected)) {
      throw new Error("Unexpected overlay callbacks: " + JSON.stringify(actions));
    }
  };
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
    setHiddenMode(false);
    setVoiceMode(false);
    setOverlayMode("consent");
    choose("en");
    const consentSelector = '[data-testid="p2p-connect-consent"]';
    await wait(() => el(consentSelector)?.getAttribute("aria-label") === "Direct P2P file-transfer connection request", "English P2P consent");
    const consentNode = el(consentSelector);
    assertText(consentNode, "Bob {count}");
    assertText(consentNode, "this will reveal your IP address to this participant");
    choose("ja");
    await wait(() => el(consentSelector)?.getAttribute("aria-label") === "直接P2P接続の要求", "Japanese P2P consent");
    if (el(consentSelector) !== consentNode) throw new Error("Locale switch remounted consent");
    assertText(consentNode, "Bob {count}");
    assertText(consentNode, "this will reveal your IP address to this participant");
    assertActions();
    clickLabel(consentNode, "P2Pを承認");
    choose("ru");
    await wait(() => el(consentSelector)?.getAttribute("aria-label") === "Запрос прямого P2P-соединения для передачи файла", "Russian P2P consent");
    clickLabel(consentNode, "Отклонить");
    assertActions("consent:accept", "consent:reject");
    actions.length = 0;

    setOverlayMode("incoming");
    choose("en");
    await wait(() => Boolean(sectionByHeading("Incoming P2P call")), "English incoming call");
    const incomingNode = sectionByHeading("Incoming P2P call");
    assertText(incomingNode, "Bob {count}");
    assertText(incomingNode, "Protected by Media E2EE v4 + DTLS-SRTP.");
    choose("ja");
    await wait(() => Boolean(sectionByHeading("P2P着信")), "Japanese incoming call");
    if (sectionByHeading("P2P着信") !== incomingNode) throw new Error("Locale switch remounted incoming call");
    assertText(incomingNode, "Bob {count}");
    assertActions();
    clickLabel(incomingNode, "応答 (E2EE有効化)");
    clickLabel(incomingNode, "With video (E2EE)");
    choose("ru");
    await wait(() => Boolean(sectionByHeading("Входящий P2P-звонок")), "Russian incoming call");
    clickLabel(incomingNode, "Отклонить");
    assertActions("incoming:accept:false:true", "incoming:accept:true:true", "incoming:reject");
    actions.length = 0;

    setOverlayMode("audioIncoming");
    await wait(() => Boolean(incomingNode?.textContent?.includes("Аудиовызов")), "audio-only incoming call");
    if (incomingNode?.querySelectorAll("button").length !== 2) throw new Error("Audio-only call exposed a video action");
    clickLabel(incomingNode, "Ответить");
    assertActions("incoming:accept:false:false");
    actions.length = 0;

    setOverlayMode("reconnect");
    choose("en");
    const reconnectSelector = '[data-testid="p2p-reconnect-banner"]';
    await wait(() => Boolean(overlayElement(reconnectSelector)?.textContent?.includes("Call disconnected")), "English reconnect banner");
    const reconnectNode = overlayElement(reconnectSelector);
    assertText(reconnectNode, "Bob {count}");
    assertText(reconnectNode, "Media E2EE v4");
    if (sectionByHeading("Incoming P2P call")) throw new Error("Incoming overlay remained after disconnect");
    choose("ja");
    await wait(() => Boolean(reconnectNode?.textContent?.includes("通話が切断されました")), "Japanese reconnect banner");
    assertActions();
    clickLabel(reconnectNode, "再接続");
    choose("ru");
    await wait(() => Boolean(reconnectNode?.textContent?.includes("Звонок прервался")), "Russian reconnect banner");
    clickLabel(reconnectNode, "Скрыть");
    assertActions("reconnect:retry", "reconnect:dismiss");
    actions.length = 0;

    setOverlayMode("transfer");
    choose("en");
    const dialog = () => overlayElement<HTMLDialogElement>("#transfer-dialog");
    await wait(() => Boolean(dialog()?.open && dialog()?.textContent?.includes("Incoming P2P file:")), "English transfer auto-open");
    const transferNode = dialog();
    const status = () => transferNode?.querySelector("#transfer-status");
    const progressValue = () => transferNode?.querySelector<HTMLProgressElement>("#transfer-progress")?.value;
    assertText(transferNode, "Bob {count}");
    assertText(transferNode, filename + " (2.0 KiB)");
    if (status()?.textContent !== "Sending " + filename + ": 50%") throw new Error("English transfer progress mismatch");
    if (progressValue() !== 50) throw new Error("English progress value mismatch");
    const input = transferNode?.querySelector<HTMLInputElement>("#transfer-input");
    if (!input) throw new Error("Missing file input");
    const file = new File(["fixture"], "chosen-{peer}.txt", { type: "text/plain" });
    const data = new DataTransfer();
    data.items.add(file);
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(() => Boolean(transferNode?.querySelector("#transfer-list")?.textContent?.includes(file.name)), "file selection");
    choose("ja");
    await wait(() => status()?.textContent === "50%：" + filename + " を送信中", "Japanese transfer progress");
    if (dialog() !== transferNode || !transferNode?.open || progressValue() !== 50) throw new Error("Locale switch reset transfer state");
    assertText(transferNode, "P2P受信ファイル:");
    assertText(transferNode, "Bob {count}");
    assertText(transferNode, file.name);
    assertText(transferNode, "End-to-End P2P DataChannel");
    assertActions();
    clickLabel(transferNode, "受信する");
    clickLabel(transferNode, "Decline");
    clickLabel(transferNode, "停止");
    clickLabel(transferNode, "送信");
    assertActions("transfer:decision:true", "transfer:decision:false", "transfer:cancel", "transfer:send");
    if (sentFiles.length !== 1 || sentFiles[0].name !== file.name || sentFiles[0].size !== file.size || await sentFiles[0].text() !== "fixture") {
      throw new Error("Transfer callback changed selected file");
    }
    await wait(() => Boolean(transferNode?.querySelector<HTMLButtonElement>("#transfer-send")?.disabled), "send clears selected files");
    actions.length = 0;
    setOverlayMode("receiving");
    await wait(() => status()?.textContent === "75%：" + filename + " を受信中", "Japanese receive progress");
    choose("ru");
    await wait(() => status()?.textContent === "Приём " + filename + ": 75%", "Russian receive progress");
    if (progressValue() !== 75) throw new Error("Receive progress value mismatch");
    clickLabel(transferNode, "Остановить");
    const close = transferNode?.querySelector<HTMLButtonElement>('button[aria-label="Закрыть передачу"]');
    if (!close) throw new Error("Russian close action missing");
    close.click();
    await wait(() => !dialog()?.open, "transfer closed");
    assertActions("transfer:cancel");

    return ["call-surface-localized-header-and-captions", "call-surface-localized-sfu-participants-and-tooltips", "call-surface-localized-controls-diagnostics-and-hidden-bar",
      "call-surface-localized-consent-actions", "call-surface-localized-incoming-actions",
      "call-surface-localized-reconnect-actions", "call-surface-localized-transfer-actions"];
  } finally {
    root.unmount();
    host.remove();
  }
}
