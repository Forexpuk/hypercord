import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TemplateCallSurface, type TemplateCallSurfaceProps } from "../TemplateCallSurface";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";
import { DEFAULT_CLIENT_SETTINGS } from "@/lib/app-types";
import type { Member } from "@/lib/chat-types";

const SELF: Member = {
  user_id: "u1",
  username: "alice",
  display_name: "Alice {peer}",
  role: "admin",
  identity_pubkey: "k1",
  online: true,
  status_text: "",
  status_color: "#5865F2",
  online_device_ids: ["dev-1"],
};

const PEER: Member = {
  user_id: "u2",
  username: "bob",
  display_name: "Bob {count}",
  role: "member",
  identity_pubkey: "k2",
  online: true,
  status_text: "",
  status_color: "#5865F2",
  online_device_ids: ["dev-2"],
};

function makeCallProps(overrides: Partial<TemplateCallSurfaceProps> = {}): TemplateCallSurfaceProps {
  return {
    callStatus: "connected",
    callTopology: "p2p-mesh",
    activeVoiceChannelId: null,
    voiceChannel: null,
    voiceParticipants: [],
    peerMember: PEER,
    selfMember: SELF,
    members: [SELF, PEER],
    callConnectedAt: Date.now() - 5000,
    iceState: "connected",
    mediaE2eeActive: true,
    micOn: true,
    deafened: false,
    localSpeaking: false,
    remoteSpeaking: false,
    camOn: false,
    screenOn: false,
    localStream: null,
    screenStream: null,
    remoteStreams: [],
    remoteStreamMeta: {},
    streamAudioPrefs: {},
    streamStats: {
      rttMs: 18,
      outBitrateMbps: "0",
      inBitrateMbps: "0",
      outFps: 0,
      inFps: 0,
      outRes: "",
      inRes: "",
      outCodec: "",
      inCodec: "",
      encoder: "",
    },
    packetLossPct: 0,
    inlineDock: true,
    detached: false,
    onToggleDetached: () => {},
    onReturnToChat: () => {},
    onToggleMic: () => {},
    onToggleDeafen: () => {},
    onToggleCam: () => {},
    onToggleScreen: () => {},
    onOpenStreamSettings: () => {},
    onFinish: () => {},
    onFullscreenStream: () => {},
    p2pSendProgress: null,
    p2pRecvProgress: null,
    onSendP2PFile: () => {},
    onCancelP2P: () => {},
    incomingCall: null,
    onAcceptIncoming: () => {},
    onRejectIncoming: () => {},
    ...overrides,
  };
}

describe("TemplateCallSurface header, captions and participant localization", () => {
  it("renders English, partial Japanese and legacy Russian P2P call presentation with literal peer names", () => {
    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <TemplateCallSurface {...makeCallProps()} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("P2P voice call");
    expect(enHtml).toContain("Direct P2P · Bob {count} · E2EE v4 · 18 ms");
    expect(enHtml).toContain("Connected");
    expect(enHtml).toContain('aria-label="Call duration"');
    expect(enHtml).toContain('aria-label="Call technical statistics"');
    expect(enHtml).toContain('aria-label="Detach call"');
    expect(enHtml).toContain('aria-label="Move call window"');
    expect(enHtml).toContain("Direct P2P connection");
    expect(enHtml).toContain("You · mic on");

    const jaCatalog = {
      ja: {
        "call.title.p2pVoice": "P2P音声通話",
        "call.scope.p2p": "{peer} と直接P2P",
        "call.units.ms": "{value} ミリ秒",
        "call.stage.connected": "接続済み",
        "call.duration": "通話時間",
      },
    };
    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ja", jaCatalog)}>
        <TemplateCallSurface {...makeCallProps({ localSpeaking: true, remoteSpeaking: true })} />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("P2P音声通話");
    expect(jaHtml).toContain("Bob {count} と直接P2P · E2EE v4 · 18 ミリ秒");
    expect(jaHtml).toContain("接続済み");
    expect(jaHtml).toContain('aria-label="通話時間"');
    // Unsupplied keys fall back to English
    expect(jaHtml).toContain("Speaking…");
    expect(jaHtml).toContain("You · speaking");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <TemplateCallSurface {...makeCallProps({ micOn: false })} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("Голосовой звонок P2P");
    expect(ruHtml).toContain("Прямой P2P · Bob {count} · E2EE v4 · 18 мс");
    expect(ruHtml).toContain("На связи");
    expect(ruHtml).toContain('aria-label="Длительность разговора"');
    expect(ruHtml).toContain("Прямое P2P соединение");
    expect(ruHtml).toContain("Вы · микр. выкл");
  });

  it("renders SFU voice room captions, self label and participant media tooltips without translating channel names", () => {
    const voiceProps = makeCallProps({
      callTopology: "sfu",
      activeVoiceChannelId: "voice-1",
      voiceChannel: { channel_id: "voice-1", name: "Voice {count} 日本語", kind: "voice", max_participants: 10 },
      voiceParticipants: [
        { user_id: "u1", device_id: "dev-1", muted: false, deafened: false, cam_on: false, screen_on: true, speaking: true, joined_at: 1 },
        { user_id: "u2", device_id: "dev-2", muted: true, deafened: true, cam_on: false, screen_on: false, speaking: false, joined_at: 2 },
      ],
    });

    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <TemplateCallSurface {...voiceProps} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("Voice {count} 日本語");
    expect(enHtml).toContain("Go-SFU · 2 participants · E2EE v4 · 18 ms");
    expect(enHtml).toContain("Alice {peer} (You)");
    expect(enHtml).toContain('title="Microphone off"');
    expect(enHtml).toContain('title="Sound off"');
    expect(enHtml).toContain('title="Screen sharing"');

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <TemplateCallSurface {...voiceProps} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("Go-SFU · 2 уч. · E2EE v4 · 18 мс");
    expect(ruHtml).toContain("Alice {peer} (Вы)");
    expect(ruHtml).toContain('title="Микрофон выключен"');
    expect(ruHtml).toContain('title="Звук выключен"');
    expect(ruHtml).toContain('title="Демонстрация экрана"');
  });

  it("localizes call controls, diagnostics, footer and hidden PiP bar while preserving module actions", () => {
    const controlProps = makeCallProps({
      deafened: true,
      packetLossPct: 4,
      audioDiagnostics: {
        localAudioTrack: "live",
        inboundAudioPackets: 12,
        outboundAudioPackets: 15,
        inboundAudioBytes: 1024,
        remoteAudioLevel: 0.1,
        remoteTrackCount: 1,
        e2eeDecryptFailures: 3,
        e2eeEncodeOK: 15,
        e2eeDecodeOK: 12,
      },
      moduleCallActions: [
        { id: "ext", moduleId: "community.ext", label: "Custom Module", title: "Custom Module Title", icon: "puzzle", onRun: () => {} },
      ],
    });
    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <TemplateCallSurface {...controlProps} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain('aria-label="Call controls"');
    expect(enHtml).toContain('aria-label="Mute microphone"');
    expect(enHtml).toContain("Audio is muted by you (Deafened mode).");
    expect(enHtml).toContain("Media E2EE v4 active");
    expect(enHtml).toContain("loss 4%");
    expect(enHtml).toContain("Custom Module");
    expect(enHtml).toContain('aria-label="Custom Module Title"');

    const hiddenBarProps = makeCallProps({
      inlineDock: false,
      detached: true,
      pipHidden: true,
      onShowPip: () => {},
      micOn: false,
    });
    const jaHiddenHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: {
            "call.hiddenBar.region": "アクティブな通話（折りたたみ）",
            "call.hiddenBar.mutedShort": "ミュート",
            "call.controls.end": "終了",
            "call.units.ms": "{value} ミリ秒",
          },
        })}
      >
        <TemplateCallSurface {...hiddenBarProps} />
      </CoreMessageProvider>,
    );
    expect(jaHiddenHtml).toContain('aria-label="アクティブな通話（折りたたみ）"');
    expect(jaHiddenHtml).toContain("18 ミリ秒");
    expect(jaHiddenHtml).toContain("ミュート");
    expect(jaHiddenHtml).toContain("終了");
    expect(jaHiddenHtml).toContain('aria-label="Show PiP window"');

    const ruHiddenHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <TemplateCallSurface {...hiddenBarProps} />
      </CoreMessageProvider>,
    );
    expect(ruHiddenHtml).toContain('aria-label="Активный звонок (свёрнут)"');
    expect(ruHiddenHtml).toContain("Выкл.");
    expect(ruHiddenHtml).toContain('aria-label="Показать окно PIP"');
    expect(ruHiddenHtml).toContain("Завершить");
  });

  it("localizes telemetry HUD and inline call settings popover while keeping OS device labels literal", () => {
    const popoverProps = makeCallProps({
      camOn: true,
      showStreamSettings: true,
      setShowStreamSettings: () => {},
      clientSettings: DEFAULT_CLIENT_SETTINGS,
      callInputDevices: [
        { kind: "audioinput", deviceId: "mic-1", label: "USB Mic", groupId: "g1", toJSON: () => ({}) },
        { kind: "audioinput", deviceId: "mic-2", label: "", groupId: "g1", toJSON: () => ({}) },
        { kind: "audiooutput", deviceId: "out-1", label: "", groupId: "g2", toJSON: () => ({}) },
      ],
      streamStats: {
        rttMs: 22,
        outBitrateMbps: "1.5",
        inBitrateMbps: "0.5",
        outFps: 30,
        inFps: 30,
        outRes: "1280x720",
        inRes: "1280x720",
        outCodec: "VP9",
        inCodec: "VP9",
        encoder: "",
      },
      packetLossPct: 1,
    });
    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <TemplateCallSurface {...popoverProps} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("Ping:");
    expect(enHtml).toContain("22 ms");
    expect(enHtml).toContain("Loss:");
    expect(enHtml).toContain("Bitrate:");
    expect(enHtml).toContain("1.5 Mbps");
    expect(enHtml).toContain("500 kbps");
    expect(enHtml).toContain("Resolution:");
    expect(enHtml).toContain("Codec:");
    expect(enHtml).toContain("Call settings");
    expect(enHtml).toContain("All settings…");
    expect(enHtml).toContain("USB Mic");
    expect(enHtml).toContain("Microphone 2");
    expect(enHtml).toContain("Speaker 1");
    expect(enHtml).toContain("Video bitrate");
    expect(enHtml).toContain("Audio bitrate");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <TemplateCallSurface {...popoverProps} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("Пинг:");
    expect(ruHtml).toContain("22 мс");
    expect(ruHtml).toContain("1.5 Мбит/с");
    expect(ruHtml).toContain("500 кбит/с");
    expect(ruHtml).toContain("Настройки звонка");
    expect(ruHtml).toContain("Микрофон 2");
    expect(ruHtml).toContain("Динамик 1");
    expect(ruHtml).toContain("Битрейт видео");
  });

  it("localizes P2P consent, incoming call overlay, reconnect banner and P2P transfer dialog", () => {
    const incomingProps = makeCallProps({
      pendingFileP2PConnect: {
        callId: "c1",
        fromUserId: "u2",
        fromDeviceId: "dev-2",
        voiceChannelId: "voice-1",
        sdp: "",
        sdpType: "offer",
        receivedAt: 1,
        expiresAt: 1000,
      },
      incomingCall: {
        callId: "c2",
        fromUserId: "u2",
        fromDeviceId: "dev-2",
        sdp: "",
        sdpType: "offer",
        video: true,
        mediaE2EE: true,
        mediaE2EEVersion: 4,
        requiresE2EEEnable: true,
        replacesActiveCall: false,
      },
      p2pPendingOffer: { id: "o1", name: "report-{percent}.pdf", size: 2048 },
      p2pSendProgress: { id: "o1", name: "report-{percent}.pdf", pct: 50, bytes: 1024, total: 2048 },
    });
    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <TemplateCallSurface {...incomingProps} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain('aria-label="Direct P2P file-transfer connection request"');
    expect(enHtml).toContain("Accept P2P");
    expect(enHtml).toContain("Incoming P2P call");
    expect(enHtml).toContain("Accept (enable E2EE)");
    expect(enHtml).toContain("With video (E2EE)");
    expect(enHtml).toContain("Direct encrypted RTCDataChannel without server storage");
    expect(enHtml).toContain("Incoming P2P file:");
    expect(enHtml).toContain("2.0 KiB");
    expect(enHtml).toContain("Sending report-{percent}.pdf: 50%");

    const reconnectProps = makeCallProps({
      callStatus: "idle",
      disconnectedCallPeer: { userId: "u2", video: false, mediaE2EE: false, reason: "ice_failed" },
      onReconnectCall: () => {},
      onDismissReconnect: () => {},
    });
    const ruReconnect = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <TemplateCallSurface {...reconnectProps} />
      </CoreMessageProvider>,
    );
    expect(ruReconnect).toContain("Звонок прервался");
    expect(ruReconnect).toContain("Переподключиться");
    expect(ruReconnect).toContain("Скрыть");
  });
});
