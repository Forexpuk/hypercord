"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StreamAudioPreference } from "@/lib/workspace-peer-controls";
import type { Member } from "@/lib/chat-types";
import type { Channel, VoiceParticipant } from "@/lib/app-types";
import type {
  CallAudioDiagnostics,
  DisconnectedCallPeer,
  IncomingCallState,
  StreamStatsState,
} from "@/hooks/useCallManager";
import type { ClientSettings } from "@/components/SettingsModal";
import type { P2PTransferState } from "@/hooks/useP2PFileTransfer";
import type { IncomingFileP2PConsent } from "@/lib/p2p-signal-guard";
import { soundManager } from "@/lib/sound";
import type { ModuleCallActionContribution } from "@/modules/contracts";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { formatCoreMessage, formatNumberedDeviceLabel } from "@/lib/localization/core-messages";
import { TemplateAvatar, memberDisplayName } from "./TemplateAvatar";
import { TIcon } from "./TemplateIcons";
import { TemplateCallIsland } from "./TemplateCallIsland";
import { TemplateIncomingCall } from "./TemplateIncomingCall";
import { CallActivityMeter } from "./CallActivityMeter";
import { loadFloatingPlacement, saveFloatingPlacement, type IslandPosition } from "@/lib/call-island-placement";

function StreamVideo({
  stream,
  muted = true,
  mirror = false,
  onClick,
}: {
  stream: MediaStream;
  muted?: boolean;
  mirror?: boolean;
  onClick?: () => void;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) el.srcObject = stream;
    el.muted = muted;
    el.play().catch(() => {});
  }, [stream, muted]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      onClick={onClick}
      style={{
        width: "100%",
        height: "100%",
        objectFit: "contain",
        background: "#121216",
        borderRadius: "8px",
        transform: mirror ? "scaleX(-1)" : undefined,
        cursor: onClick ? "zoom-in" : undefined,
      }}
    />
  );
}

function RemoteAudioElement({
  streamId,
  stream,
  muted,
  volume,
  audioOutputId,
  registerElement,
  onPlaybackState,
}: {
  streamId: string;
  stream: MediaStream;
  muted: boolean;
  volume: number;
  audioOutputId?: string;
  registerElement: (id: string, el: HTMLAudioElement | null) => void;
  onPlaybackState: (id: string, state: "playing" | "blocked" | "paused") => void;
}) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    registerElement(streamId, el);
    return () => registerElement(streamId, null);
  }, [registerElement, streamId]);

  useEffect(() => {
    const el = ref.current as (HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }) | null;
    if (!el || typeof el.setSinkId !== "function") return;
    const sinkId = audioOutputId?.trim() ? audioOutputId : "default";
    el.setSinkId(sinkId).catch(() => {});
  }, [audioOutputId]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const replacing = el.srcObject !== stream;
    if (muted || replacing) el.muted = true;
    el.volume = Math.max(0, Math.min(1, volume));
    // Keep a previous source silent until the replacement is attached.
    if (replacing) el.srcObject = stream;
    if (!muted) el.muted = false;
  }, [stream, muted, volume]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onPlaying = () => onPlaybackState(streamId, "playing");
    const onPause = () => {
      if (!muted) onPlaybackState(streamId, "paused");
    };
    el.addEventListener("playing", onPlaying);
    el.addEventListener("pause", onPause);

    const attemptPlay = () => {
      const p = el.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          onPlaybackState(streamId, "playing");
        }).catch(() => {
          onPlaybackState(streamId, "blocked");
        });
      }
    };

    const boundTracks = new Set<MediaStreamTrack>();
    const bindTrack = (track: MediaStreamTrack) => {
      if (track.kind !== "audio" || boundTracks.has(track)) return;
      boundTracks.add(track);
      track.addEventListener("unmute", attemptPlay);
    };
    const onAddTrack = (ev: MediaStreamTrackEvent) => {
      if (ev.track) bindTrack(ev.track);
      attemptPlay();
    };

    for (const track of stream.getAudioTracks()) {
      bindTrack(track);
    }
    attemptPlay();
    stream.addEventListener("addtrack", onAddTrack);
    return () => {
      el.removeEventListener("playing", onPlaying);
      el.removeEventListener("pause", onPause);
      stream.removeEventListener("addtrack", onAddTrack);
      for (const track of boundTracks) {
        track.removeEventListener("unmute", attemptPlay);
      }
      boundTracks.clear();
    };
  }, [streamId, stream, muted, volume, onPlaybackState]);

  return (
    <audio
      ref={ref}
      autoPlay
      playsInline
      aria-hidden="true"
      data-remote-audio={streamId}
      style={{ position: "fixed", width: 0, height: 0, opacity: 0, pointerEvents: "none" }}
    />
  );
}

export interface TemplateCallSurfaceProps {
  placementAccountId?: string;
  callStatus: "idle" | "calling" | "ringing" | "connected";
  callTopology: "p2p-mesh" | "sfu";
  activeVoiceChannelId: string | null;
  voiceChannel?: Channel | null;
  voiceParticipants: VoiceParticipant[];
  peerMember?: Member | null;
  selfMember?: Member | null;
  members: Member[];
  callConnectedAt: number | null;
  iceState: string;
  mediaE2eeActive: boolean;
  micOn: boolean;
  deafened: boolean;
  localSpeaking?: boolean;
  remoteSpeaking?: boolean;
  camOn: boolean;
  screenOn: boolean;
  localStream: MediaStream | null;
  screenStream: MediaStream | null;
  remoteStreams: { id: string; stream: MediaStream }[];
  remoteStreamMeta: Record<string, { userId: string; deviceId: string; kind?: string }>;
  participantContextProps?: (userId: string) => React.HTMLAttributes<HTMLElement>;
  streamAudioPrefs: Record<string, { volume: number; muted: boolean }>;
  audioStreamOwners?: ReadonlyMap<string, string>;
  peerAudioPrefs?: ReadonlyMap<string, StreamAudioPreference>;
  setStreamAudioPrefs?: React.Dispatch<React.SetStateAction<Record<string, { volume: number; muted: boolean }>>>;
  streamStats: StreamStatsState;
  packetLossPct: number;
  audioDiagnostics?: CallAudioDiagnostics;
  audioOutputId?: string;
  inlineDock: boolean;
  detached: boolean;
  pipHidden?: boolean;
  onHidePip?: () => void;
  onShowPip?: () => void;
  onReturnFromHiddenBar?: () => void;
  showStreamSettings?: boolean;
  setShowStreamSettings?: React.Dispatch<React.SetStateAction<boolean>>;
  callInputDevices?: MediaDeviceInfo[];
  callDeviceError?: string | null;
  clientSettings?: ClientSettings;
  onUpdateClientSettings?: (next: ClientSettings) => void;
  onChangeCallInputDevice?: (kind: "audioinput" | "videoinput", deviceId: string) => void;
  onApplyLiveCallSettings?: (next?: ClientSettings) => void;
  onToggleDetached: () => void;
  onReturnToChat: () => void;
  onToggleMic: () => void;
  onToggleDeafen: () => void;
  onToggleCam: () => void;
  onToggleScreen: () => void;
  moduleCallActions?: readonly ModuleCallActionContribution[];
  onOpenStreamSettings: () => void;
  onFinish: () => void;
  onFullscreenStream: (stream: MediaStream) => void;
  // Direct P2P file transfer (DM + explicit participant in group voice room)
  p2pStatus?: string | null;
  p2pSendProgress: P2PTransferState | null;
  p2pRecvProgress: P2PTransferState | null;
  p2pPendingOffer?: { id: string; name: string; size: number } | null;
  pendingFileP2PConnect?: IncomingFileP2PConsent | null;
  onAcceptFileP2PConnect?: () => void;
  onRejectFileP2PConnect?: () => void;
  p2pReceivedFiles?: { id: string; name: string; size: number; url: string }[];
  onP2PDecision?: (accept: boolean) => void;
  onRemoveP2PFile?: (fileId: string) => void;
  onSendP2PFile: (file: File) => void;
  onSendGroupP2PFile?: (targetUserId: string, targetDeviceId: string, file: File) => Promise<void>;
  onCancelP2P: () => void;
  // Incoming P2P call & reconnect recovery
  incomingCall: IncomingCallState | null;
  onAcceptIncoming: (video: boolean, autoEnableE2EE?: boolean) => void;
  onRejectIncoming: () => void;
  disconnectedCallPeer?: DisconnectedCallPeer | null;
  onReconnectCall?: () => void;
  onDismissReconnect?: () => void;
}

export function TemplateCallSurface({
  placementAccountId,
  callStatus,
  callTopology,
  activeVoiceChannelId,
  voiceChannel,
  voiceParticipants,
  peerMember,
  selfMember,
  members,
  callConnectedAt,
  iceState,
  mediaE2eeActive,
  micOn,
  deafened,
  localSpeaking = false,
  remoteSpeaking = false,
  camOn,
  screenOn,
  localStream,
  screenStream,
  remoteStreams,
  remoteStreamMeta,
  participantContextProps,
  streamAudioPrefs,
  audioStreamOwners,
  peerAudioPrefs,
  setStreamAudioPrefs,
  streamStats,
  packetLossPct,
  audioDiagnostics,
  audioOutputId,
  inlineDock,
  detached,
  pipHidden = false,
  onHidePip,
  onShowPip,
  onReturnFromHiddenBar,
  showStreamSettings = false,
  setShowStreamSettings,
  callInputDevices = [],
  callDeviceError = null,
  clientSettings,
  onUpdateClientSettings,
  onChangeCallInputDevice,
  onApplyLiveCallSettings,
  onToggleDetached,
  onReturnToChat,
  onToggleMic,
  onToggleDeafen,
  onToggleCam,
  onToggleScreen,
  moduleCallActions = [],
  onOpenStreamSettings,
  onFinish,
  onFullscreenStream,
  p2pStatus = null,
  p2pSendProgress,
  p2pRecvProgress,
  p2pPendingOffer,
  pendingFileP2PConnect = null,
  onAcceptFileP2PConnect,
  onRejectFileP2PConnect,
  p2pReceivedFiles = [],
  onP2PDecision,
  onRemoveP2PFile,
  onSendP2PFile,
  onSendGroupP2PFile,
  onCancelP2P,
  incomingCall,
  onAcceptIncoming,
  onRejectIncoming,
  disconnectedCallPeer = null,
  onReconnectCall,
  onDismissReconnect,
}: TemplateCallSurfaceProps) {
  const t = useCoreMessages();
  const [elapsedSec, setElapsedSec] = useState(0);
  const [transferOpen, setTransferOpen] = useState(false);
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const [localSettingsOpen, setLocalSettingsOpen] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [selectedRecipientDeviceId, setSelectedRecipientDeviceId] = useState<string>("");
  const [sendingGroupFiles, setSendingGroupFiles] = useState(false);
  const [playbackByStream, setPlaybackByStream] = useState<Record<string, "playing" | "blocked" | "paused">>({});
  const audioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const [portalReady, setPortalReady] = useState(false);
  useEffect(() => {
    setPortalReady(true);
  }, []);

  const registerAudioElement = React.useCallback((id: string, el: HTMLAudioElement | null) => {
    if (el) audioElementsRef.current.set(id, el);
    else audioElementsRef.current.delete(id);
  }, []);

  const handleAudioPlaybackState = React.useCallback(
    (id: string, state: "playing" | "blocked" | "paused") => {
      setPlaybackByStream((prev) => (prev[id] === state ? prev : { ...prev, [id]: state }));
    },
    [],
  );

  // Prune playback state for removed streams
  useEffect(() => {
    const activeIds = new Set(remoteStreams.map((r) => r.id));
    setPlaybackByStream((prev) => {
      let changed = false;
      const next: Record<string, "playing" | "blocked" | "paused"> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (activeIds.has(k)) next[k] = v;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [remoteStreams]);

  const handleUnlockAudio = () => {
    void soundManager.unlockAudioContext();
    audioElementsRef.current.forEach((el, id) => {
      el.muted = deafened || Boolean(streamAudioPrefs[id]?.muted);
      el.play()
        .then(() => handleAudioPlaybackState(id, "playing"))
        .catch(() => handleAudioPlaybackState(id, "blocked"));
    });
  };
  const pipDialogRef = useRef<HTMLDialogElement | null>(null);
  const transferDialogRef = useRef<HTMLDialogElement | null>(null);
  const transferInputRef = useRef<HTMLInputElement | null>(null);
  const [placements] = useState(() => ({
    pip: {current: loadFloatingPlacement(placementAccountId, "pip")},
    island: {current: loadFloatingPlacement(placementAccountId, "island")},
  }));
  const pipPosRef = placements.pip;
  const pipDragRef = useRef<{ id: number; x: number; y: number; left: number; top: number; moved: boolean; leftNow: number; topNow: number } | null>(null);

  const isActive = callStatus === "calling" || callStatus === "connected";
  const isVoiceRoom = Boolean(activeVoiceChannelId);
  const showInline = isActive && inlineDock && !detached;
  const wouldFloat = isActive && (!inlineDock || detached);
  const showFloating = wouldFloat && !pipHidden;
  const showHiddenBar = wouldFloat && pipHidden;
  const islandPlacement = placements.island;
  const micMeterSources = useMemo(() => localStream ? [{ stream: localStream, gain: 1 }] : [], [localStream]);
  const peerMeterSources = useMemo(() => remoteStreams.flatMap(({ id, stream }) => {
    const pref = Object.hasOwn(streamAudioPrefs, id) ? streamAudioPrefs[id] : undefined;
    return pref?.muted || (audioStreamOwners && !audioStreamOwners.has(id)) ? [] : [{ stream, gain: pref?.volume ?? 1 }];
  }), [remoteStreams, streamAudioPrefs, audioStreamOwners]);

  const settingsPopoverOpen = setShowStreamSettings ? showStreamSettings : localSettingsOpen;
  const toggleSettingsPopover = () => {
    if (setShowStreamSettings) setShowStreamSettings((prev) => !prev);
    else setLocalSettingsOpen((prev) => !prev);
  };

  useEffect(() => {
    if (!callConnectedAt || callStatus !== "connected") {
      setElapsedSec(0);
      return;
    }
    const tick = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - callConnectedAt) / 1000)));
    tick();
    const id = window.setInterval(tick, 500);
    return () => window.clearInterval(id);
  }, [callConnectedAt, callStatus]);

  // Manage non-modal PiP <dialog> open/close cleanly
  useEffect(() => {
    const dlg = pipDialogRef.current;
    if (!dlg) return;
    if (showFloating) {
      if (!dlg.open) {
        try {
          dlg.show();
        } catch {}
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [showFloating]);

  useEffect(() => {
    if (p2pPendingOffer) setTransferOpen(true);
  }, [p2pPendingOffer]);

  useEffect(() => {
    const dlg = transferDialogRef.current;
    if (!dlg) return;
    if (transferOpen) {
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [transferOpen]);

  const pipBounds = React.useCallback(() => {
    const dlg = pipDialogRef.current;
    const gap = 12;
    const vw = window.visualViewport?.width ?? window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const vx = window.visualViewport?.offsetLeft ?? 0;
    const vy = window.visualViewport?.offsetTop ?? 0;
    const w = dlg?.offsetWidth || 340;
    const h = dlg?.offsetHeight || 260;
    const left = vx + Math.min(gap, Math.max(0, (vw - w) / 2));
    const top = vy + Math.min(gap, Math.max(0, (vh - h) / 2));
    return { left, top, right: Math.max(left, vx + vw - w - gap), bottom: Math.max(top, vy + vh - h - gap) };
  }, []);

  const placePip = React.useCallback((x: number, y: number) => {
    const dlg = pipDialogRef.current;
    if (!dlg) return;
    dlg.style.setProperty("--pip-x", `${x}px`);
    dlg.style.setProperty("--pip-y", `${y}px`);
    dlg.dataset.pipPlaced = "true";
    const b = pipBounds();
    dlg.dataset.pipCorner = (Math.abs(y-b.bottom)<7 ? "n" : "s") + (Math.abs(x-b.right)<7 ? "w" : "e");
  }, [pipBounds]);

  // A single non-persisting restore path for viewport changes, resize
  // completion and cancelled pointer gestures.
  const restorePip = React.useCallback(() => {
    const dlg = pipDialogRef.current;
    if (!dlg?.open || pipDragRef.current || dlg.hasAttribute("data-layout-resizing")) return;
    const viewport = window.visualViewport;
    dlg.style.setProperty("--pip-viewport-width", (viewport?.width ?? window.innerWidth) + "px");
    dlg.style.setProperty("--pip-viewport-height", (viewport?.height ?? window.innerHeight) + "px");
    const b = pipBounds();
    const p = pipPosRef.current;
    if (!p) {
      const mobile = window.matchMedia("(max-width:760px)").matches;
      placePip(Math.max(b.left,b.right-(mobile?0:4)),Math.max(b.top,b.bottom-(mobile?61:64)));
      return;
    }
    placePip(
      p.edgeX ? b[p.edgeX] : Math.max(b.left, Math.min(b.right, p.x)),
      p.edgeY ? b[p.edgeY] : Math.max(b.top, Math.min(b.bottom, p.y)),
    );
  }, [pipBounds, placePip, pipPosRef]);

  const handlePipPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    const dlg = pipDialogRef.current;
    if (!showFloating || !dlg || !dlg.open || pipDragRef.current || !e.isPrimary || e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button,a,input,select,textarea") && !target.closest("#pip-grip")) return;
    const r = dlg.getBoundingClientRect();
    pipDragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: r.left, top: r.top, moved: false, leftNow: r.left, topNow: r.top };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePipPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const drag = pipDragRef.current;
    const dlg = pipDialogRef.current;
    if (!drag || !dlg || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    dlg.dataset.pipDragging = "true";
    const b = pipBounds();
    drag.leftNow = Math.max(b.left, Math.min(b.right, drag.left + dx));
    drag.topNow = Math.max(b.top, Math.min(b.bottom, drag.top + dy));
    placePip(drag.leftNow, drag.topNow);
  };

  const settlePip = React.useCallback(
    (
      rawX: number,
      rawY: number,
      edgeX: "left" | "right" | null = null,
      edgeY: "top" | "bottom" | null = null,
      magnet = false,
      axes: readonly ("x" | "y")[] = ["x", "y"],
    ) => {
      const dlg = pipDialogRef.current;
      if (!dlg) return;
      const b = pipBounds();
      const x = Math.max(b.left, Math.min(b.right, rawX));
      const y = Math.max(b.top, Math.min(b.bottom, rawY));
      let nextEdgeX = edgeX;
      let nextEdgeY = edgeY;
      if (magnet) {
        const h: "left" | "right" = x - b.left <= b.right - x ? "left" : "right";
        const v: "top" | "bottom" = y - b.top <= b.bottom - y ? "top" : "bottom";
        nextEdgeX = Math.abs(x - b[h]) <= 34 ? h : null;
        nextEdgeY = Math.abs(y - b[v]) <= 34 ? v : null;
      }
      const previous = pipPosRef.current;
      if (!axes.length) {
        restorePip();
        return;
      }
      // Painted coordinates may be temporarily constrained by the
      // viewport; preserve durable intent on the unmodified axis.
      pipPosRef.current = {
        x: !axes.includes("x") && previous ? previous.x : nextEdgeX ? b[nextEdgeX] : x,
        y: !axes.includes("y") && previous ? previous.y : nextEdgeY ? b[nextEdgeY] : y,
        edgeX: !axes.includes("x") && previous ? previous.edgeX : nextEdgeX,
        edgeY: !axes.includes("y") && previous ? previous.edgeY : nextEdgeY,
      };
      restorePip();
      saveFloatingPlacement(placementAccountId, "pip", pipPosRef.current);
    },
    [placementAccountId, pipPosRef, pipBounds, restorePip],
  );

  // HC-11: keep floating PiP clamped inside visualViewport on resize/scroll/orientation change
  useEffect(() => {
    if (!showFloating) return;
    const dlg = pipDialogRef.current;
    if (!dlg) return;
    const resized = (event: Event) => {
      const axes = (event as CustomEvent<{axes: ("x" | "y")[]}>).detail?.axes ?? [];
      const r = dlg.getBoundingClientRect();
      const b = pipBounds();
      settlePip(r.left,r.top,Math.abs(r.left-b.left)<1?"left":Math.abs(r.left-b.right)<1?"right":null,
        Math.abs(r.top-b.top)<1?"top":Math.abs(r.top-b.bottom)<1?"bottom":null, false, axes);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(restorePip);
    observer?.observe(dlg);
    dlg.addEventListener("hc-pip-resize-commit", resized);
    restorePip();
    window.addEventListener("resize", restorePip, { passive: true });
    window.visualViewport?.addEventListener("resize", restorePip, { passive: true });
    window.visualViewport?.addEventListener("scroll", restorePip, { passive: true });
    return () => {
      observer?.disconnect();
      dlg.removeEventListener("hc-pip-resize-commit", resized);
      pipDragRef.current = null;
      delete dlg.dataset.pipDragging;
      window.removeEventListener("resize", restorePip);
      window.visualViewport?.removeEventListener("resize", restorePip);
      window.visualViewport?.removeEventListener("scroll", restorePip);
    };
  }, [showFloating, pipBounds, pipPosRef, restorePip, settlePip]);

  const handlePipPointerUp = (e: React.PointerEvent<HTMLElement>, cancelled = false) => {
    const drag = pipDragRef.current;
    const dlg = pipDialogRef.current;
    if (!drag || !dlg || e.pointerId !== drag.id) return;
    pipDragRef.current = null;
    delete dlg.dataset.pipDragging;
    if (e.currentTarget.hasPointerCapture(drag.id)) e.currentTarget.releasePointerCapture(drag.id);
    if (cancelled || !drag.moved) {
      restorePip();
      return;
    }
    settlePip(drag.leftNow, drag.topNow, null, null, true);
  };

  // HC-11: v14 keyboard movement (Arrow keys nudge 16px, Shift+Arrow snaps to edge, Home resets corner)
  const handlePipGripKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const dlg = pipDialogRef.current;
    if (!dlg?.open) return;
    const moveMap: Record<string, [number, number, "left" | "right" | "top" | "bottom"]> = {
      ArrowLeft: [-16, 0, "left"],
      ArrowRight: [16, 0, "right"],
      ArrowUp: [0, -16, "top"],
      ArrowDown: [0, 16, "bottom"],
    };
    if (e.key === "Home") {
      e.preventDefault();
      pipPosRef.current = null;
      saveFloatingPlacement(placementAccountId, "pip", null);
      const b = pipBounds();
      const mobile = window.matchMedia("(max-width:760px)").matches;
      placePip(Math.max(b.left,b.right-(mobile?0:4)),Math.max(b.top,b.bottom-(mobile?61:64)));
      return;
    }
    const move = moveMap[e.key];
    if (!move) return;
    e.preventDefault();
    const [dx, dy, edge] = move;
    const box = dlg.getBoundingClientRect();
    const curEdgeX = dx ? (e.shiftKey ? (edge as "left" | "right") : null) : (pipPosRef.current?.edgeX ?? null);
    const curEdgeY = dy ? (e.shiftKey ? (edge as "top" | "bottom") : null) : (pipPosRef.current?.edgeY ?? null);
    settlePip(box.left + dx, box.top + dy, curEdgeX, curEdgeY, false, [dx ? "x" : "y"]);
  };

  const formatClock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  const remoteVideoStreams = remoteStreams.filter((r) => r.stream.getVideoTracks().some((t) => t.readyState === "live"));
  const hasRemoteVideo = remoteVideoStreams.length > 0;
  const hasAnyVideo = camOn || screenOn || hasRemoteVideo;
  const localPresentation = screenOn && screenStream?.getVideoTracks().some(track => track.readyState === "live") ? screenStream : null;
  // The current transport does not reliably distinguish remote camera and
  // screen video. Keep the existing first remote P2P video as generic
  // primary media, without labeling it as a screen share.
  const primaryRemote = !localPresentation && !isVoiceRoom ? remoteVideoStreams[0] : undefined;
  const presentation = Boolean(localPresentation || primaryRemote);
  const localCameraVisible = Boolean(camOn && localStream?.getVideoTracks().length);
  const presentationSide = presentation && Boolean(isVoiceRoom || !primaryRemote || remoteVideoStreams.length > 1 || localCameraVisible);

  const showTelemetryHud = callStatus === "connected" && (telemetryOpen || hasAnyVideo);
  const remoteActivity = isVoiceRoom
    ? voiceParticipants.some(p => p.user_id !== selfMember?.user_id && p.speaking)
    : remoteSpeaking;

  const formatRate = (mbpsStr: string) => {
    const val = Number(mbpsStr);
    if (!Number.isFinite(val) || val <= 0) return formatCoreMessage(t, "call.units.kbps", { value: "0" });
    if (val < 1) return formatCoreMessage(t, "call.units.kbps", { value: String(Math.round(val * 1000)) });
    return formatCoreMessage(t, "call.units.mbps", { value: val.toFixed(1) });
  };

  const applyCallQualityChange = (patch: Partial<ClientSettings>) => {
    if (!clientSettings || !onUpdateClientSettings) return;
    const next: ClientSettings = { ...clientSettings, ...patch };
    onUpdateClientSettings(next);
    onApplyLiveCallSettings?.(next);
  };

  const audioInputDevices = callInputDevices.filter((d) => d.kind === "audioinput");
  const videoInputDevices = callInputDevices.filter((d) => d.kind === "videoinput");
  const audioOutputDevices = callInputDevices.filter((d) => d.kind === "audiooutput");

  const callTitle = isVoiceRoom
    ? voiceChannel?.name || t("call.title.voiceChannel")
    : hasAnyVideo
      ? t("call.title.p2pVideo")
      : t("call.title.p2pVoice");

  const scopeCaption = isVoiceRoom
    ? `${formatCoreMessage(t, "call.scope.sfu", { count: voiceParticipants.length || 1 })}${mediaE2eeActive ? " · E2EE v4" : ""}${streamStats.rttMs !== null ? ` · ${formatCoreMessage(t, "call.units.ms", { value: streamStats.rttMs })}` : ""}`
    : `${formatCoreMessage(t, "call.scope.p2p", { peer: peerMember ? memberDisplayName(peerMember) : t("call.peer.fallbackLower") })}${mediaE2eeActive ? " · E2EE v4" : ""}${streamStats.rttMs !== null ? ` · ${formatCoreMessage(t, "call.units.ms", { value: streamStats.rttMs })}` : ""}`;

  const stageLabel =
    callStatus === "calling"
      ? t("call.stage.calling")
      : iceState === "connected" || iceState === "completed"
        ? t("call.stage.connected")
        : iceState === "disconnected"
          ? t("call.stage.reconnecting")
          : iceState === "failed"
            ? t("call.stage.failed")
            : t("call.stage.connecting");

  const otherVoiceParticipants = isVoiceRoom
    ? voiceParticipants.filter((p) => !selfMember || p.user_id !== selfMember.user_id)
    : [];

  useEffect(() => {
    if (!isVoiceRoom) return;
    if (otherVoiceParticipants.length === 0) {
      if (selectedRecipientDeviceId) setSelectedRecipientDeviceId("");
      return;
    }
    if (!otherVoiceParticipants.some((p) => p.device_id === selectedRecipientDeviceId)) {
      setSelectedRecipientDeviceId(otherVoiceParticipants[0].device_id);
    }
  }, [isVoiceRoom, otherVoiceParticipants, selectedRecipientDeviceId]);

  const anyAudioBlocked =
    !deafened &&
    remoteStreams.length > 0 &&
    Object.values(playbackByStream).some((st) => st === "blocked");

  const remotePeersPresent = isVoiceRoom ? otherVoiceParticipants.length > 0 : callStatus === "connected";
  const audioDiagnosticNotice: { kind: "blocked" | "warn" | "info"; text: string } | null = (() => {
    if (callStatus !== "connected") return null;
    if (anyAudioBlocked) {
      return {
        kind: "blocked",
        text: t("call.diag.audioBlocked"),
      };
    }
    if (deafened) {
      return { kind: "info", text: t("call.diag.deafened") };
    }
    if (audioDiagnostics && audioDiagnostics.e2eeDecryptFailures > 0) {
      return {
        kind: "warn",
        text: formatCoreMessage(t, "call.diag.e2eeDecryptFailures", { count: audioDiagnostics.e2eeDecryptFailures }),
      };
    }
    if (iceState === "disconnected" || iceState === "failed") {
      return {
        kind: "warn",
        text:
          iceState === "failed"
            ? t("call.diag.iceFailed")
            : t("call.diag.iceDisconnected"),
      };
    }
    if (
      remotePeersPresent &&
      elapsedSec >= 4 &&
      audioDiagnostics &&
      audioDiagnostics.inboundAudioPackets === 0 &&
      (iceState === "connected" || iceState === "completed")
    ) {
      return {
        kind: "warn",
        text: t("call.diag.noInboundAudio"),
      };
    }
    return null;
  })();

  const renderRemoteVideo = (rs: typeof remoteVideoStreams[number], idx: number) => (
    <div
      key={`p2p-vid-${rs.id}`}
      className={`call-tile${primaryRemote?.id === rs.id ? " call-screen-tile" : ""}${remoteSpeaking ? " is-speaking" : ""}`}
      id={idx === 0 ? "call-person-tile" : undefined}
      {...(peerMember && participantContextProps?.(peerMember.user_id))}
    >
      <div className="call-video-frame">
        <StreamVideo stream={rs.stream} onClick={() => onFullscreenStream(rs.stream)} />
      </div>
      <strong className="call-label" id={idx === 0 ? "demo-call-person" : undefined}>
        {memberDisplayName(peerMember, t("call.peer.fallback"))}
        {remoteVideoStreams.length > 1 ? ` · ${formatCoreMessage(t, "call.stream.number", { number: idx + 1 })}` : ""}
        {remoteSpeaking ? ` · ${t("call.participant.speakingLower")}` : ""}
      </strong>
    </div>
  );

  const surfaceContent = (
    <section id="call-surface" className="modal">
      <header
        className="modal-head"
        onPointerDown={handlePipPointerDown}
        onPointerMove={handlePipPointerMove}
        onPointerUp={e => handlePipPointerUp(e)}
        onPointerCancel={e => handlePipPointerUp(e,true)}
        onLostPointerCapture={e => handlePipPointerUp(e,true)}
      >
        <div className="modal-heading">
          <span className="item-icon" id="call-heading-icon">
            <TIcon id={hasAnyVideo ? "video" : "phone"} />
          </span>
          <div>
            <h3 id="demo-call-dialog-heading">
              <span id="demo-call-title">{callTitle}</span>
            </h3>
            <p>
              <span className="call-full-description" id="call-scope-caption">{scopeCaption}</span>
              <span className="call-compact-description">
                {isVoiceRoom ? `SFU · ${voiceParticipants.length || 1}` : "P2P"}
              </span>
            </p>
          </div>
        </div>
        <div className="call-topline">
          <div className="call-session">
            <span className="call-stage-label" id="call-stage-label" role="status">
              {stageLabel}
            </span>
            {callStatus === "connected" && (
              <time className="call-clock" id="call-clock" role="timer" aria-label={t("call.duration")}>
                {formatClock(elapsedSec)}
              </time>
            )}
          </div>
          <button
            type="button"
            className="x call-dock-toggle"
            id="call-stats-toggle"
            aria-label={t("call.header.stats")}
            aria-pressed={showTelemetryHud}
            title={showTelemetryHud ? t("call.header.statsHide") : t("call.header.statsShow")}
            onClick={() => setTelemetryOpen((prev) => !prev)}
            style={showTelemetryHud ? { background: "rgba(255,255,255,0.14)", color: "var(--ink)" } : undefined}
          >
            <TIcon id="activity" />
          </button>
          {showFloating && onHidePip && (
            <button
              type="button"
              className="x call-dock-toggle"
              id="call-pip-hide"
              aria-label={t("call.header.hidePip")}
              title={t("call.header.hidePip")}
              onClick={onHidePip}
            >
              <TIcon id="minus" />
            </button>
          )}
          <button
            type="button"
            className="x call-dock-toggle"
            id="call-dock-toggle"
            aria-label={showInline ? t("call.header.detach") : t("call.header.returnToChat")}
            title={showInline ? t("call.header.detach") : t("call.header.returnToChat")}
            onClick={showInline ? onToggleDetached : onReturnToChat}
          >
            <TIcon id="call-pip-icon" />
          </button>
          <button
            type="button"
            className="pip-grip"
            id="pip-grip"
            aria-label={t("call.header.move")}
            title={t("call.header.moveHint")}
            onKeyDown={handlePipGripKeyDown}
          >
            <TIcon id="call-pip-grip-icon" />
          </button>
        </div>
      </header>

      <div className="modal-body call-layout">
        {pendingFileP2PConnect && (
          <div
            data-testid="p2p-connect-consent"
            role="alertdialog"
            aria-label={t("call.p2pConsent.label")}
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "10px",
              flexWrap: "wrap",
              padding: "9px 12px",
              marginBottom: "8px",
              borderRadius: "10px",
              background: "rgba(96, 165, 250, 0.14)",
              border: "1px solid rgba(96, 165, 250, 0.38)",
              fontSize: "12.5px",
            }}
          >
            <span style={{ flex: "1 1 200px", minWidth: 0 }}>
              <strong>
                {memberDisplayName(members.find((m) => m.user_id === pendingFileP2PConnect.fromUserId))}
              </strong>{" "}
              {t("call.p2pConsent.body")}
            </span>
            <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
              <button
                type="button"
                id="p2p-connect-accept"
                className="primary"
                style={{ padding: "5px 10px", fontSize: "12px" }}
                onClick={onAcceptFileP2PConnect}
              >
                {t("call.p2pConsent.accept")}
              </button>
              <button
                type="button"
                id="p2p-connect-reject"
                className="secondary"
                style={{ padding: "5px 10px", fontSize: "12px" }}
                onClick={onRejectFileP2PConnect}
              >
                {t("call.common.decline")}
              </button>
            </div>
          </div>
        )}
        <div
          className="call-media"
          id="call-media"
          data-video={String(hasAnyVideo)}
          data-screen={String(Boolean(localPresentation))}
          data-presentation={String(presentation)}
          data-presentation-side={String(presentationSide)}
          data-group={String(isVoiceRoom)}
        >
          {primaryRemote && renderRemoteVideo(primaryRemote, 0)}
          <div className="call-presentation-participants" id="call-presentation-participants">
            {!isVoiceRoom && remoteVideoStreams.map((rs, idx) =>
              rs.id === primaryRemote?.id ? null : renderRemoteVideo(rs, idx))}
            {!isVoiceRoom && remoteVideoStreams.length === 0 && (
              <div className={`call-tile${remoteSpeaking ? " is-speaking" : ""}`} id="call-person-tile" {...(peerMember && participantContextProps?.(peerMember.user_id))}>
                <div className="call-portrait" id="demo-call-avatar">
                  <TemplateAvatar member={peerMember} className="dm-avatar" speaking={remoteSpeaking} />
                </div>
                <strong className="call-label" id="demo-call-person">
                  {memberDisplayName(peerMember, t("call.peer.fallback"))}
                </strong>
                <small id="call-peer-caption">
                  {remoteSpeaking
                    ? t("call.participant.speaking")
                    : callTopology === "sfu"
                      ? "SFU"
                      : t("call.peer.directP2p")}
                </small>
                <div
                  id="call-p2p-self-indicator"
                  className={`call-self-chip${localSpeaking ? " is-speaking" : ""}`}
                  data-speaking={String(localSpeaking)}
                >
                  <TemplateAvatar member={selfMember} className="voice-avatar" speaking={localSpeaking} />
                  <span>
                    {!micOn ? t("call.self.micOff") : localSpeaking ? t("call.self.speaking") : t("call.self.micOn")}
                  </span>
                </div>
              </div>
            )}

            {/* Group SFU Voice Room tiles */}
            {isVoiceRoom && (
              <div className="call-group-tiles" id="call-group-tiles">
                {voiceParticipants.map((p) => {
                  const mem = members.find((m) => m.user_id === p.user_id);
                  const isSelf = selfMember && p.user_id === selfMember.user_id;
                  const matchingVideo = !isSelf
                    ? remoteStreams.find((r) => {
                        const meta = remoteStreamMeta[r.id];
                        const matchesUser = meta?.userId === p.user_id || r.id === p.user_id;
                        return matchesUser && r.stream.getVideoTracks().some((t) => t.readyState === "live");
                      })
                    : null;
                  const participantSpeaking = isSelf ? localSpeaking || p.speaking : p.speaking;
                  return (
                    <div
                      key={p.device_id}
                      {...participantContextProps?.(p.user_id)}
                      className={`call-group-member${matchingVideo ? " has-video" : ""}`}
                      style={
                        participantSpeaking
                          ? { boxShadow: "inset 0 0 0 1.5px #4cc38a" }
                          : undefined
                      }
                    >
                      {matchingVideo ? (
                        <div className="call-group-video">
                          <StreamVideo
                            stream={matchingVideo.stream}
                            onClick={() => onFullscreenStream(matchingVideo.stream)}
                          />
                        </div>
                      ) : (
                        <TemplateAvatar member={mem} className="voice-avatar" speaking={participantSpeaking} />
                      )}
                      <span>
                        {isSelf
                          ? formatCoreMessage(t, "dialogs.voiceRoom.self", { name: memberDisplayName(mem, p.user_id.slice(0, 8)) })
                          : memberDisplayName(mem, p.user_id.slice(0, 8))}
                      </span>
                      <span style={{ marginLeft: "auto", fontSize: "10px", opacity: 0.72, display: "flex", gap: "4px" }}>
                        {p.muted && <span title={t("workspace.nav.microphoneOff")}>🔇</span>}
                        {p.deafened && <span title={t("workspace.nav.soundOff")}>🔕</span>}
                        {p.screen_on && <span title={t("workspace.nav.screenSharing")}>🖥️</span>}
                      </span>
                    </div>
                  );
                })}
                {voiceParticipants.length === 0 && (
                  <div
                    className="call-group-member"
                    style={localSpeaking ? { boxShadow: "inset 0 0 0 1.5px #4cc38a" } : undefined}
                  >
                    <TemplateAvatar member={selfMember} className="voice-avatar" speaking={localSpeaking} />
                    <span>{formatCoreMessage(t, "dialogs.voiceRoom.self", { name: memberDisplayName(selfMember, t("call.self.label")) })}</span>
                  </div>
                )}
              </div>
            )}

            {/* Local Camera Tile (kept visible alongside remote video / screenshare) */}
            {camOn && localStream && localStream.getVideoTracks().length > 0 && (
              <div className={`call-tile${localSpeaking ? " is-speaking" : ""}`} id="call-local">
                <div className="call-video-frame">
                  <StreamVideo stream={localStream} muted mirror onClick={() => onFullscreenStream(localStream)} />
                </div>
                <strong className="call-label">{localSpeaking ? t("call.self.speaking") : t("call.self.label")}</strong>
              </div>
            )}

          </div>
          {/* Screen Share Tile */}
          {localPresentation && (
            <div className="call-tile call-screen-tile" id="call-screen">
              <div className="call-video-frame">
                <StreamVideo stream={localPresentation} muted onClick={() => onFullscreenStream(localPresentation)} />
              </div>
              <strong className="call-label">{t("call.screen.title")}</strong>
              <small>{t("call.screen.fullscreenHint")}</small>
            </div>
          )}
        </div>

        {/* Live Telemetry HUD (visible to both broadcasters and viewers in inline & floating modes) */}
        {showTelemetryHud && (
          <div className="call-telemetry-hud" id="call-telemetry-hud" data-testid="call-telemetry-hud">
            <span className="call-telemetry-item">
              {t("call.telemetry.ping")} <strong>{streamStats.rttMs !== null ? formatCoreMessage(t, "call.units.ms", { value: streamStats.rttMs }) : "—"}</strong>
            </span>
            <span className="call-telemetry-item">
              {t("call.telemetry.loss")} <strong>{packetLossPct}%</strong>
            </span>
            <span className="call-telemetry-item">
              {t("call.telemetry.bitrate")}{" "}
              <strong>
                ↑{formatRate(streamStats.outBitrateMbps)} / ↓{formatRate(streamStats.inBitrateMbps)}
              </strong>
            </span>
            {(streamStats.outFps > 0 || streamStats.inFps > 0 || hasAnyVideo) && (
              <span className="call-telemetry-item">
                FPS: <strong>↑{streamStats.outFps} / ↓{streamStats.inFps}</strong>
              </span>
            )}
            {(streamStats.outRes || streamStats.inRes) && (
              <span className="call-telemetry-item">
                {t("call.telemetry.resolution")}{" "}
                <strong>
                  {streamStats.outRes ? `↑${streamStats.outRes}` : ""}
                  {streamStats.outRes && streamStats.inRes ? " · " : ""}
                  {streamStats.inRes ? `↓${streamStats.inRes}` : ""}
                </strong>
              </span>
            )}
            {(streamStats.outCodec || streamStats.inCodec) && (
              <span className="call-telemetry-item">
                {t("call.telemetry.codec")}{" "}
                <strong>
                  {streamStats.outCodec && streamStats.inCodec && streamStats.outCodec !== streamStats.inCodec
                    ? `${streamStats.outCodec}/${streamStats.inCodec}`
                    : streamStats.outCodec || streamStats.inCodec}
                </strong>
              </span>
            )}
            {isVoiceRoom && audioDiagnostics?.sfuSelectedPair && (
              <span className="call-telemetry-item" data-testid="telemetry-sfu-pair">
                SFU:{" "}
                <strong>
                  {audioDiagnostics.sfuSelectedPair}
                  {audioDiagnostics.sfuDirectMux ? " · Mux" : ""}
                </strong>
              </span>
            )}
            {mediaE2eeActive && audioDiagnostics && (
              <span className="call-telemetry-item" data-testid="telemetry-e2ee-counts">
                E2EE:{" "}
                <strong>
                  ↑{audioDiagnostics.e2eeEncodeOK ?? 0} / ↓{audioDiagnostics.e2eeDecodeOK ?? 0}
                </strong>
              </span>
            )}
          </div>
        )}

        {/* Inline In-Call Settings Popover (devices, quality, per-stream volume) */}
        {settingsPopoverOpen && (
          <div className="call-settings-popover" id="call-settings-popover" data-testid="call-settings-popover">
            <div className="call-settings-popover-head">
              <span>{t("call.popover.title")}</span>
              <div style={{ display: "flex", gap: "6px" }}>
                <button
                  type="button"
                  className="call-hidden-btn"
                  onClick={() => {
                    toggleSettingsPopover();
                    onOpenStreamSettings();
                  }}
                >
                  {t("call.popover.allSettings")}
                </button>
                <button
                  type="button"
                  className="call-hidden-btn"
                  aria-label={t("call.popover.close")}
                  onClick={toggleSettingsPopover}
                >
                  ×
                </button>
              </div>
            </div>
            {callDeviceError && <div style={{ color: "#f69da1", fontSize: "11px" }}>{callDeviceError}</div>}
            <div className="call-settings-grid">
              <div className="call-settings-field">
                <label htmlFor="call-set-mic">{t("call.controls.mic")}</label>
                <select
                  id="call-set-mic"
                  value={clientSettings?.audioInputId || ""}
                  onChange={(e) => {
                    const id = e.target.value;
                    if (onChangeCallInputDevice) onChangeCallInputDevice("audioinput", id);
                    else applyCallQualityChange({ audioInputId: id });
                  }}
                >
                  <option value="">{t("settings.media.device.default")}</option>
                  {audioInputDevices.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || formatNumberedDeviceLabel(t, "settings.media.device.microphone", idx + 1)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="call-settings-field">
                <label htmlFor="call-set-cam">{t("call.controls.camera")}</label>
                <select
                  id="call-set-cam"
                  value={clientSettings?.videoInputId || ""}
                  onChange={(e) => {
                    const id = e.target.value;
                    if (onChangeCallInputDevice) onChangeCallInputDevice("videoinput", id);
                    else applyCallQualityChange({ videoInputId: id });
                  }}
                >
                  <option value="">{t("settings.media.device.default")}</option>
                  {videoInputDevices.map((d, idx) => (
                    <option key={d.deviceId || idx} value={d.deviceId}>
                      {d.label || formatNumberedDeviceLabel(t, "settings.media.device.camera", idx + 1)}
                    </option>
                  ))}
                </select>
              </div>
              {audioOutputDevices.length > 0 && (
                <div className="call-settings-field">
                  <label htmlFor="call-set-out">{t("call.popover.audioOutput")}</label>
                  <select
                    id="call-set-out"
                    value={clientSettings?.audioOutputId || ""}
                    onChange={(e) => applyCallQualityChange({ audioOutputId: e.target.value })}
                  >
                    <option value="">{t("settings.media.device.default")}</option>
                    {audioOutputDevices.map((d, idx) => (
                      <option key={d.deviceId || idx} value={d.deviceId}>
                        {d.label || formatCoreMessage(t, "call.popover.speakerNumber", { number: idx + 1 })}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {clientSettings && (
                <>
                  <div className="call-settings-field">
                    <label htmlFor="call-set-scr-res">{t("call.popover.screenRes")}</label>
                    <select
                      id="call-set-scr-res"
                      value={clientSettings.screenResolution}
                      onChange={(e) =>
                        applyCallQualityChange({
                          screenResolution: e.target.value as ClientSettings["screenResolution"],
                        })
                      }
                    >
                      <option value="720p">720p</option>
                      <option value="1080p">1080p</option>
                      <option value="1440p">1440p</option>
                      <option value="4k">4K</option>
                    </select>
                  </div>
                  <div className="call-settings-field">
                    <label htmlFor="call-set-scr-fps">{t("call.popover.screenFps")}</label>
                    <select
                      id="call-set-scr-fps"
                      value={clientSettings.screenFps}
                      onChange={(e) =>
                        applyCallQualityChange({
                          screenFps: e.target.value as ClientSettings["screenFps"],
                        })
                      }
                    >
                      <option value="15">15 fps</option>
                      <option value="30">30 fps</option>
                      <option value="60">60 fps</option>
                      <option value="120">120 fps</option>
                    </select>
                  </div>
                  <div className="call-settings-field">
                    <label htmlFor="call-set-scr-br">{t("call.popover.videoBitrate")}</label>
                    <select
                      id="call-set-scr-br"
                      value={clientSettings.screenBitrateKbps}
                      onChange={(e) =>
                        applyCallQualityChange({
                          screenBitrateKbps: e.target.value as ClientSettings["screenBitrateKbps"],
                        })
                      }
                    >
                      <option value="2500">{formatCoreMessage(t, "call.units.mbps", { value: "2.5" })}</option>
                      <option value="6000">{formatCoreMessage(t, "call.units.mbps", { value: "6" })}</option>
                      <option value="15000">{formatCoreMessage(t, "call.units.mbps", { value: "15" })}</option>
                      <option value="30000">{formatCoreMessage(t, "call.units.mbps", { value: "30" })}</option>
                    </select>
                  </div>
                  <div className="call-settings-field">
                    <label htmlFor="call-set-cam-res">{t("call.popover.cameraRes")}</label>
                    <select
                      id="call-set-cam-res"
                      value={clientSettings.cameraResolution}
                      onChange={(e) =>
                        applyCallQualityChange({
                          cameraResolution: e.target.value as ClientSettings["cameraResolution"],
                        })
                      }
                    >
                      <option value="480p">480p</option>
                      <option value="720p">720p</option>
                      <option value="1080p">1080p</option>
                      <option value="1440p">1440p</option>
                    </select>
                  </div>
                  <div className="call-settings-field">
                    <label htmlFor="call-set-audio-br">{t("call.popover.audioBitrate")}</label>
                    <select
                      id="call-set-audio-br"
                      value={clientSettings.audioBitrateKbps}
                      onChange={(e) =>
                        applyCallQualityChange({
                          audioBitrateKbps: e.target.value as ClientSettings["audioBitrateKbps"],
                        })
                      }
                    >
                      <option value="32">{formatCoreMessage(t, "call.units.kbps", { value: "32" })}</option>
                      <option value="64">{formatCoreMessage(t, "call.units.kbps", { value: "64" })}</option>
                      <option value="128">{formatCoreMessage(t, "call.units.kbps", { value: "128" })}</option>
                      <option value="256">{formatCoreMessage(t, "call.units.kbps", { value: "256" })}</option>
                    </select>
                  </div>
                </>
              )}
            </div>
            {remoteStreams.length > 0 && setStreamAudioPrefs && (
              <div style={{ display: "grid", gap: "5px", borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: "7px" }}>
                <span style={{ fontSize: "11px", color: "var(--sub)" }}>{t("call.popover.peerVolume")}</span>
                {remoteStreams.map((rs, idx) => {
                  const meta = remoteStreamMeta[rs.id];
                  const m = meta?.userId ? members.find((mem) => mem.user_id === meta.userId) : peerMember;
                  const label = memberDisplayName(m, formatCoreMessage(t, "call.stream.number", { number: idx + 1 }));
                  const pref = streamAudioPrefs[rs.id] || { volume: 1, muted: false };
                  return (
                    <div key={`vol-${rs.id}`} className="call-volume-row">
                      <span style={{ minWidth: "78px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {label}
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        disabled={audioStreamOwners !== undefined && (!audioStreamOwners.has(rs.id) || peerAudioPrefs?.get(audioStreamOwners.get(rs.id)!)?.muted === true)}
                        value={Math.round((pref.muted ? 0 : pref.volume) * 100)}
                        onChange={(e) => {
                          const v = Number(e.target.value) / 100;
                          setStreamAudioPrefs((prev) => ({
                            ...prev,
                            [rs.id]: { volume: v, muted: v === 0 },
                          }));
                        }}
                      />
                      <span style={{ width: "32px", textAlign: "right" }}>
                        {Math.round((pref.muted ? 0 : pref.volume) * 100)}%
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="call-controls" aria-label={t("call.controls.label")}>
          <button
            type="button"
            className="call-action"
            id="call-mute"
            data-muted={String(!micOn)}
            aria-label={micOn ? t("call.controls.muteMic") : t("call.controls.unmuteMic")}
            aria-pressed={!micOn}
            title={micOn ? t("call.controls.muteMic") : t("call.controls.unmuteMic")}
            onClick={onToggleMic}
          >
            <span className="call-key">
              <CallActivityMeter mode="level" sources={micMeterSources} enabled={callStatus === "connected" && micOn && !deafened}/>
              <svg aria-hidden="true" viewBox="0 0 24 24">
                <use href="#mic" />
                <path className="call-mute-mark" d="M4.5 4.5l15 15" />
              </svg>
            </span>
            <span>{t("call.controls.mic")}</span>
          </button>

          {isVoiceRoom && (
            <button
              type="button"
              className="call-action"
              aria-label={deafened ? t("call.controls.unmuteRoom") : t("call.controls.muteRoom")}
              aria-pressed={deafened}
              title={deafened ? t("call.controls.unmuteSound") : t("call.controls.muteSound")}
              onClick={onToggleDeafen}
            >
              <span className="call-key">
                <TIcon id="bell" />
              </span>
              <span>{deafened ? t("call.controls.deafened") : t("call.controls.sound")}</span>
            </button>
          )}

          <button
            type="button"
            className="call-action"
            id="call-camera"
            aria-label={t("call.controls.camera")}
            aria-pressed={camOn}
            title={camOn ? t("call.controls.camOff") : t("call.controls.camOn")}
            onClick={onToggleCam}
          >
            <span className="call-key">
              <TIcon id="video" />
            </span>
            <span>{t("call.controls.camera")}</span>
          </button>

          <button
            type="button"
            className="call-action"
            id="call-share"
            aria-label={t("call.controls.screenShare")}
            aria-pressed={screenOn}
            title={screenOn ? t("call.controls.screenStop") : t("call.controls.screenStart")}
            onClick={onToggleScreen}
          >
            <span className="call-key">
              <TIcon id="call-screen-icon" />
            </span>
            <span>{t("call.controls.screen")}</span>
          </button>

          <button
            type="button"
            className="call-action"
            id="call-transfer"
            aria-label={t("call.controls.p2pFiles")}
            title={t("call.controls.p2pFiles")}
            onClick={() => setTransferOpen(true)}
          >
            <span className="call-key">
              <TIcon id="clip" />
            </span>
            <span>{t("workspace.nav.files")}</span>
          </button>

          {moduleCallActions.map((action) => (
            <button
              key={`${action.moduleId}:${action.id}`}
              type="button"
              className="call-action"
              aria-label={action.title}
              title={action.title}
              onClick={action.onRun}
            >
              <span className="call-key">
                <TIcon id={action.icon} />
              </span>
              <span>{action.label}</span>
            </button>
          ))}

          <button
            type="button"
            className="call-action"
            id="call-settings-toggle"
            aria-label={t("call.controls.settings")}
            aria-pressed={settingsPopoverOpen}
            title={t("call.controls.settingsTitle")}
            onClick={toggleSettingsPopover}
          >
            <span className="call-key">
              <TIcon id="tune" />
            </span>
            <span>{t("call.controls.quality")}</span>
          </button>

          <button
            type="button"
            className="call-action call-finish"
            id="call-finish"
            onClick={onFinish}
          >
            <span className="call-key">
              <TIcon id="phone" />
            </span>
            <span>{isVoiceRoom ? t("call.controls.leave") : t("call.controls.end")}</span>
          </button>
        </div>
        {audioDiagnosticNotice && (
          <div
            id="call-audio-diagnostic"
            role="status"
            aria-live="polite"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "8px",
              padding: "6px 10px",
              borderRadius: "8px",
              fontSize: "12px",
              background:
                audioDiagnosticNotice.kind === "blocked" || audioDiagnosticNotice.kind === "warn"
                  ? "rgba(220, 120, 60, 0.16)"
                  : "rgba(255, 255, 255, 0.06)",
              border:
                audioDiagnosticNotice.kind === "blocked" || audioDiagnosticNotice.kind === "warn"
                  ? "1px solid rgba(235, 160, 95, 0.35)"
                  : "1px solid rgba(255, 255, 255, 0.08)",
              color: "#f0f0f0",
            }}
          >
            <span>{audioDiagnosticNotice.text}</span>
            {audioDiagnosticNotice.kind === "blocked" && (
              <button
                type="button"
                id="call-unlock-audio"
                className="primary"
                style={{ flexShrink: 0, padding: "4px 10px", fontSize: "12px" }}
                onClick={handleUnlockAudio}
              >
                {t("call.controls.unmuteSound")}
              </button>
            )}
          </div>
        )}
      </div>

      <footer className="modal-foot">
        <p>
          {mediaE2eeActive
            ? t("call.footer.e2eeActive")
            : t("call.footer.dtlsSrtp")}
          {audioDiagnostics && audioDiagnostics.inboundAudioPackets > 0
            ? ` · RTP ↑${audioDiagnostics.outboundAudioPackets}/↓${audioDiagnostics.inboundAudioPackets}`
            : ""}
          {packetLossPct > 0 ? ` · ${formatCoreMessage(t, "call.footer.packetLoss", { percent: packetLossPct })}` : ""}
        </p>
        <div className="actions">
          {!showInline && (
            <button type="button" className="secondary" id="call-chat" onClick={onReturnToChat}>
              {t("call.footer.returnToChat")}
            </button>
          )}
        </div>
      </footer>
    </section>
  );

  const floatingOverlays = (
    <>
      {/* Detached magnetic draggable PiP dialog */}
      <dialog
        ref={pipDialogRef}
        id="demo-call-dialog"
        className="studio-window example-dialog studio-compact"
        data-theme="graphite"
        data-call-state={callStatus === "connected" ? "connected" : "calling"}
        aria-labelledby="demo-call-dialog-heading"
      >
        {showFloating ? surfaceContent : null}
      </dialog>

      {/* The existing call stays alive while another participant rings. */}
      {incomingCall && <TemplateIncomingCall key={incomingCall.callId} call={incomingCall} placementAccountId={placementAccountId}
        member={members.find(m => m.user_id === incomingCall.fromUserId)}
        inVoiceRoom={isVoiceRoom} active={isActive}
        onAccept={onAcceptIncoming} onDecline={onRejectIncoming}/>}
      {/* Unexpected P2P disconnect recovery banner with one-click reconnect */}
      {!isActive && !incomingCall && disconnectedCallPeer && onReconnectCall && (
        <div
          className="studio-window studio-compact"
          data-theme="graphite"
          data-testid="p2p-reconnect-banner"
          style={{
            position: "fixed",
            right: "18px",
            bottom: "18px",
            zIndex: 88,
            width: "min(390px, calc(100vw - 24px))",
            maxWidth: "calc(100vw - 24px)",
          }}
        >
          <section className="modal" style={{ width: "100%", maxWidth: "100%", minWidth: 0 }}>
            <header className="modal-head">
              <div className="modal-heading">
                <span className="item-icon">
                  <TIcon id="phone" />
                </span>
                <div>
                  <h3>{t("call.reconnect.title")}</h3>
                  <p>
                    {memberDisplayName(
                      members.find((m) => m.user_id === disconnectedCallPeer.userId),
                      t("call.peer.fallback"),
                    )}
                  </p>
                </div>
              </div>
            </header>
            <div className="modal-body" style={{ fontSize: "12px", color: "var(--sub)" }}>
              {t("call.reconnect.body")}
            </div>
            <footer className="modal-foot">
              <p>{disconnectedCallPeer.mediaE2EE ? "Media E2EE v4" : t("call.reconnect.p2pCall")}</p>
              <div className="actions">
                {onDismissReconnect && (
                  <button type="button" className="secondary" onClick={onDismissReconnect}>
                    {t("call.common.hide")}
                  </button>
                )}
                <button type="button" className="primary" onClick={onReconnectCall}>
                  {t("call.reconnect.action")}
                </button>
              </div>
            </footer>
          </section>
        </div>
      )}

      {/* Real P2P File Transfer Dialog */}
      <dialog
        ref={transferDialogRef}
        id="transfer-dialog"
        className="studio-window example-dialog"
        data-theme="graphite"
        aria-labelledby="transfer-dialog-heading"
        onClose={() => setTransferOpen(false)}
      >
        <section className="modal">
          <header className="modal-head">
            <div className="modal-heading">
              <span className="item-icon">
                <TIcon id="clip" />
              </span>
              <div>
                <h3 id="transfer-dialog-heading">{t("call.controls.p2pFiles")}</h3>
                <p>{t("call.transfer.description")}</p>
              </div>
            </div>
            <button type="button" className="x" aria-label={t("call.transfer.close")} onClick={() => setTransferOpen(false)}>
              <TIcon id="studio-x" />
            </button>
          </header>
          <div className="modal-body transfer-body">
            {isVoiceRoom ? (
              <div style={{ marginBottom: "8px" }}>
                <label className="field" style={{ gap: "4px" }}>
                  <span>{t("call.transfer.recipientGroup")}</span>
                  {otherVoiceParticipants.length === 0 ? (
                    <p className="empty" style={{ margin: "2px 0 0" }}>
                      {t("call.transfer.noRecipients")}
                    </p>
                  ) : (
                    <select
                      id="transfer-recipient"
                      className="control-select"
                      aria-label={t("call.transfer.recipientSelect")}
                      value={selectedRecipientDeviceId}
                      onChange={(e) => setSelectedRecipientDeviceId(e.target.value)}
                    >
                      {otherVoiceParticipants.map((p) => {
                        const mem = members.find((m) => m.user_id === p.user_id);
                        return (
                          <option key={p.device_id} value={p.device_id}>
                            {memberDisplayName(mem, p.user_id.slice(0, 8))}
                          </option>
                        );
                      })}
                    </select>
                  )}
                </label>
              </div>
            ) : (
              <p style={{ margin: "0 0 8px", fontSize: "12px", color: "var(--sub)" }}>
                {t("call.transfer.recipient")} <strong>{memberDisplayName(peerMember, t("call.peer.fallback"))}</strong>
              </p>
            )}
            <input
              ref={transferInputRef}
              id="transfer-input"
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const picked = e.target.files ? Array.from(e.target.files) : [];
                if (picked.length > 0) setSelectedFiles(picked);
                e.target.value = "";
              }}
            />
            <div id="transfer-list" aria-label={t("call.transfer.selectedFiles")}>
              {p2pPendingOffer && (
                <div className="transfer-row" style={{ flexWrap: "wrap", gap: "8px", borderColor: "rgba(126,184,231,.4)" }}>
                  <span>
                    {t("call.transfer.incomingFile")} <strong>{p2pPendingOffer.name}</strong> ({formatCoreMessage(t, "units.bytes.kib", { value: (p2pPendingOffer.size / 1024).toFixed(1) })})
                  </span>
                  <div style={{ display: "flex", gap: "6px" }}>
                    <button type="button" className="primary" onClick={() => onP2PDecision?.(true)}>
                      {t("call.transfer.accept")}
                    </button>
                    <button type="button" className="secondary" onClick={() => onP2PDecision?.(false)}>
                      {t("call.common.decline")}
                    </button>
                  </div>
                </div>
              )}
              {p2pReceivedFiles.map((rf) => (
                <div key={rf.id} className="transfer-row">
                  <a href={rf.url} download={rf.name} style={{ color: "#9dc4ef", textDecoration: "underline" }}>
                    {rf.name} ({formatCoreMessage(t, "units.bytes.kib", { value: (rf.size / 1024).toFixed(1) })})
                  </a>
                  <button type="button" className="secondary" onClick={() => onRemoveP2PFile?.(rf.id)}>
                    {t("call.common.hide")}
                  </button>
                </div>
              ))}
              {selectedFiles.map((f, idx) => (
                <div key={`${f.name}-${idx}`} className="transfer-row">
                  <span>{f.name}</span>
                  <small>{formatCoreMessage(t, "units.bytes.kib", { value: (f.size / 1024).toFixed(1) })}</small>
                </div>
              ))}
              {selectedFiles.length === 0 && !p2pSendProgress && !p2pRecvProgress && !p2pPendingOffer && p2pReceivedFiles.length === 0 && (
                <p className="empty">{t("call.transfer.empty")}</p>
              )}
            </div>
            {(p2pSendProgress || p2pRecvProgress) && (
              <>
                <progress
                  id="transfer-progress"
                  max={100}
                  value={p2pSendProgress?.pct ?? p2pRecvProgress?.pct ?? 0}
                />
                <p id="transfer-status" role="status">
                  {p2pSendProgress
                    ? formatCoreMessage(t, "call.transfer.sending", { name: p2pSendProgress.name, percent: p2pSendProgress.pct })
                    : formatCoreMessage(t, "call.transfer.receiving", { name: p2pRecvProgress?.name ?? "", percent: p2pRecvProgress?.pct ?? 0 })}
                </p>
              </>
            )}
            {p2pStatus && !p2pSendProgress && !p2pRecvProgress && (
              <p id="transfer-status" role="status" style={{ fontSize: "12px", color: "var(--sub)", margin: "6px 0 0" }}>
                {p2pStatus}
              </p>
            )}
          </div>
          <footer className="modal-foot">
            <p>End-to-End P2P DataChannel</p>
            <div className="actions">
              <button
                type="button"
                className="secondary"
                id="transfer-pick"
                onClick={() => transferInputRef.current?.click()}
              >
                {t("call.transfer.pickFiles")}
              </button>
              {(p2pSendProgress || p2pRecvProgress) && (
                <button type="button" className="secondary" id="transfer-cancel" onClick={onCancelP2P}>
                  {t("call.transfer.stop")}
                </button>
              )}
              <button
                type="button"
                className="primary"
                id="transfer-send"
                disabled={
                  sendingGroupFiles ||
                  selectedFiles.length === 0 ||
                  (isVoiceRoom && !otherVoiceParticipants.some((p) => p.device_id === selectedRecipientDeviceId))
                }
                onClick={async () => {
                  const filesToSend = [...selectedFiles];
                  setSelectedFiles([]);
                  if (isVoiceRoom) {
                    const target = otherVoiceParticipants.find((p) => p.device_id === selectedRecipientDeviceId);
                    if (!target || !onSendGroupP2PFile) return;
                    setSendingGroupFiles(true);
                    try {
                      for (const f of filesToSend) {
                        await onSendGroupP2PFile(target.user_id, target.device_id, f);
                      }
                    } finally {
                      setSendingGroupFiles(false);
                    }
                  } else {
                    for (const f of filesToSend) onSendP2PFile(f);
                  }
                }}
              >
                {sendingGroupFiles ? t("call.stage.connecting") : t("call.transfer.send")}
              </button>
            </div>
          </footer>
        </section>
      </dialog>
    </>
  );

  return (
    <>
      {/* Hidden audio playback elements for all remote streams respecting per-peer volume & deafen */}
      {isActive &&
        remoteStreams.map((rs) => {
          const pref = streamAudioPrefs[rs.id];
          return (
            <RemoteAudioElement
              key={`audio-${rs.id}`}
              streamId={rs.id}
              stream={rs.stream}
              muted={deafened || Boolean(pref?.muted)}
              volume={pref?.volume ?? 1}
              audioOutputId={audioOutputId}
              registerElement={registerAudioElement}
              onPlaybackState={handleAudioPlaybackState}
            />
          );
        })}

      {/* Compact call island when the active conversation is not inline and PiP was not requested. */}
      {showHiddenBar && (
        <TemplateCallIsland placement={islandPlacement}
          onPlacementCommit={position => saveFloatingPlacement(placementAccountId,"island",position)}
          title={isVoiceRoom ? voiceChannel?.name || t("call.title.voiceChannel") : memberDisplayName(peerMember, callTitle)}
          clock={callStatus === "connected" ? formatClock(elapsedSec) : stageLabel}
          details={(mediaE2eeActive ? " · E2EE v4" : "") + (streamStats.rttMs !== null ? ` · ${formatCoreMessage(t, "call.units.ms", { value: streamStats.rttMs })}` : "")}
          connected={callStatus === "connected"} remoteActivity={remoteActivity} micOn={micOn}
          micSources={micMeterSources} peerSources={peerMeterSources} deafened={deafened}
          label={t("call.hiddenBar.region")} jumpLabel={t("call.hiddenBar.jump")} moveLabel={t("call.hiddenBar.move")}
          micLabel={micOn ? t("call.controls.muteMic") : t("call.controls.unmuteMic")}
          micStateLabel={micOn ? t("call.hiddenBar.micShort") : t("call.hiddenBar.mutedShort")}
          expandLabel={t("call.hiddenBar.showPip")} endLabel={isVoiceRoom ? t("call.hiddenBar.leaveChannel") : t("call.hiddenBar.endCall")}
          endShortLabel={isVoiceRoom ? t("call.controls.leave") : t("call.controls.end")}
          onReturn={onReturnFromHiddenBar || onReturnToChat} onToggleMic={onToggleMic}
          onExpand={onShowPip} onFinish={onFinish}/>
      )}

      {/* Inline docked call surface (rendered inside stage when showInline) */}
      <section
        id="call-inline"
        className="studio-window call-inline"
        data-theme="graphite"
        data-call-state={callStatus === "connected" ? "connected" : "calling"}
        aria-labelledby="demo-call-dialog-heading"
        hidden={!showInline}
      >
        {showInline ? surfaceContent : null}
      </section>

      {portalReady && typeof document !== "undefined" ? createPortal(floatingOverlays, document.body) : floatingOverlays}
    </>
  );
}
