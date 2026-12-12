import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { runModuleContributionFlow } from "./module-contributions";
import { runCryptoWireExchange, type WireFixture } from "./crypto-wire-exchange";
import { runModuleCatalogRoutingFlow } from "./module-catalog-routing";
import { runModuleCallContributionsFlow } from "./module-call-contributions";
import { runModuleWidgetSlotFlow } from "./module-widget-slot";
import { runWidgetPresentationFlow } from "./widget-presentation";
import { runWidgetPresentationCapabilityFlow } from "./widget-presentation-capability";
import { runWidgetPresentationSessionFlow } from "./widget-presentation-session";
import { runSignedWidgetPackageFlow } from "./widget-package-verification";
import { runSignedWidgetInstallationFlow } from "./widget-package-installation";
import { runSignedWidgetInstallerUIFlow } from "./widget-package-installer-ui";
import { runNotificationLocalizationFlow } from "./notification-localization";
import { runSecurityV2LocalizationFlow } from "./security-v2-localization";
import { runPasskeyRegistrationFlow } from "./passkey-registration";
import { runMonitorLocalizationFlow } from "./monitor-localization";
import { runLayoutGripLocalizationFlow } from "./layout-grip-localization";
import { runShortcutsLocalizationFlow } from "./shortcuts-localization";
import { runProfileLocalizationFlow, runUnifiedProfileFlow } from "./profile-localization";
import { runSearchLocalizationFlow } from "./search-localization";
import { runPaletteLocalizationFlow } from "./palette-localization";
import { runWorkspacePaletteLocalizationFlow } from "./workspace-palette-localization";
import { runThreadLocalizationFlow } from "./thread-localization";
import { runMediaViewerLocalizationFlow } from "./media-viewer-localization";
import { runStudioDialogCloseFlow } from "./studio-dialog-close";
import { runVoiceRoomLocalizationFlow } from "./voice-room-localization";
import { runCreateChannelLocalizationFlow } from "./create-channel-localization";
import { runGifLocalizationFlow } from "./gif-localization";
import { runFilesToolbarLocalizationFlow } from "./files-toolbar-localization";
import { mountRC9AttachmentGallery } from "./rc9-attachment-gallery";
import { mountRC9AttachmentViewer, runRC9AttachmentViewerFlow, runRC9AttachmentTransportAbortFlow } from "./rc9-attachment-viewer";
import { runFilesPreviewLocalizationFlow } from "./files-preview-localization";
import { runTransferLocalizationFlow } from "./transfer-localization";
import { runWorkspaceAttachmentLocalizationFlow } from "./workspace-attachment-localization";
import { runWorkspaceComposerLocalizationFlow } from "./workspace-composer-localization";
import { runWorkspaceDmLocalizationFlow } from "./workspace-dm-localization";
import { runWorkspaceSlashLocalizationFlow } from "./workspace-slash-localization";
import { runWorkspaceRosterLocalizationFlow } from "./workspace-roster-localization";
import { runRC9ParticipantAudioFlow } from "./rc9-participant-audio";
import { runRC9PeerContextFlow } from "./rc9-peer-context";
import { runRC9ColdPreviewFlow, runRC9PreviewDeadlineFlow } from "./rc9-cold-previews";
import { runRC9LatestHistoryFlow } from "./rc9-latest-history";
import { runScrollPreferencesFlow, mountRC9WheelBoundaryFixture } from "./scroll-preferences";
import { runWorkspaceHistoryLocalizationFlow } from "./workspace-history-localization";
import { runWorkspaceReceiptLocalizationFlow } from "./workspace-receipt-localization";
import { runWorkspaceReplyMediaLocalizationFlow } from "./workspace-reply-media-localization";
import { runWorkspaceBodyLocalizationFlow } from "./workspace-body-localization";
import { runMarkdownLocalizationFlow } from "./markdown-localization";
import { runMessageMenuLocalizationFlow } from "./message-menu-localization";
import { runChannelMenuLocalizationFlow } from "./channel-menu-localization";
import { runConfirmationLocalizationFlow, mountRC9VisualConfirmation } from "./confirmation-localization";
import { runNavigationLocalizationFlow } from "./navigation-localization";
import { runHeaderLocalizationFlow } from "./header-localization";
import { runRailLocalizationFlow } from "./rail-localization";
import { runTransientLocalizationFlow } from "./transient-localization";
import { runRC9PresentationFlow } from "./rc9-presentation";
import { mountRC9Transfer } from "./rc9-transfer";
import { mountRC9VisualPickers, runRC9PickerFlow } from "./rc9-pickers";
import { mountRC9VisualWorkspace } from "./rc9-visual-workspace";
import { runRC9StudioLayoutFlow, mountRC9StudioResizeFixture, mountRC9VisualDialogs, mountRC9VisualPlugins } from "./rc9-studio-layout";
import { runRC9ComposerLayoutFlow } from "./rc9-composer-layout";
import { runRC9IncomingCallFlow, mountRC9IncomingDragFixture } from "./rc9-incoming-call";
import { runRC9CallIslandFlow, mountRC9IslandDragFixture } from "./rc9-call-island";
import { runCallSurfaceLocalizationFlow } from "./call-surface-localization";

import { TypingIndicatorBar } from "../../src/components/chat/TypingIndicatorBar";
import { CallDurationTimer } from "../../src/components/call/CallDurationTimer";
import { ChatComposer, type ChatComposerHandle } from "../../src/components/chat/ChatComposer";
import { runLocalManifestRetentionFlow } from "./local-manifest-retention";
import { runClientManifestAdmissionFlow } from "./client-manifest-admission";
import {
  clearDecryptedImageCache,
  getCachedImageUrl,
  getDecryptedImageCacheSize,
  setCachedImageUrl,
} from "../../src/lib/decrypted-image-cache";
import { clearSessionClientStorage } from "../../src/lib/session-cleanup";

declare global {
  interface Window {
    runClientFlowsE2E?: () => Promise<{ ok: boolean; checks: string[]; cryptoWireResponse: WireFixture }>;
    runRC9ScrollPreferencesE2E?: () => Promise<string[]>;
    mountRC9WheelBoundaryFixture?: () => void;
    runRC9LatestHistoryE2E?: () => Promise<string[]>;
    runRC9ColdPreviewE2E?: () => Promise<string[]>;
    runRC9PreviewDeadlineE2E?: typeof runRC9PreviewDeadlineFlow;
    runRC9PeerContextE2E?: () => Promise<string[]>;
    runRC9ParticipantAudioE2E?: () => Promise<string[]>;
    runRC9CallIslandE2E?: () => Promise<string[]>;
    runRC9IncomingCallE2E?: () => Promise<string[]>;
    mountRC9IncomingDragFixture?: (accountId?: string) => Promise<void>;
    runRC9ComposerLayoutE2E?: (fallback?: boolean, noDynamicViewport?: boolean, constrainedCall?: boolean) => Promise<string[]>;
    runRC9PresentationE2E?: (pointerFixture?: boolean, restoreSaved?: boolean) => Promise<string[]>;
    runRC9StudioLayoutE2E?: (savedHeight?: boolean) => Promise<string[]>;
    mountRC9Transfer?: typeof mountRC9Transfer;
    mountRC9VisualPickers?: typeof mountRC9VisualPickers;
    runRC9PickerE2E?: typeof runRC9PickerFlow;
    mountRC9VisualWorkspace?: typeof mountRC9VisualWorkspace;
    mountRC9VisualConfirmation?: typeof mountRC9VisualConfirmation;
    mountRC9VisualPlugins?: typeof mountRC9VisualPlugins;
    mountRC9AttachmentGallery?: typeof mountRC9AttachmentGallery;
    mountRC9AttachmentViewer?: typeof mountRC9AttachmentViewer;
    runRC9AttachmentTransportAbortE2E?: typeof runRC9AttachmentTransportAbortFlow;
    runRC9AttachmentViewerE2E?: typeof runRC9AttachmentViewerFlow;
    mountRC9VisualDialogs?: typeof mountRC9VisualDialogs;
    mountRC9StudioResizeFixture?: () => Promise<void>;
    mountRC9IslandDragFixture?: (accountId?: string, team?: boolean) => Promise<void>;
    unmountClientFlowsFixture?: () => void;
  }
}

const members = [
  { user_id: "u1", username: "alice", role: "admin", identity_pubkey: "k1", online: true, status_text: "", status_color: "#5865F2", online_device_ids: ["dev-1"] },
  { user_id: "u2", username: "bob", role: "member", identity_pubkey: "k2", online: true, status_text: "", status_color: "#5865F2", online_device_ids: ["dev-2"] },
];
const memberMap = Object.fromEntries(members.map((m) => [m.user_id, m]));

function App() {
  const [channelId, setChannelId] = useState("general");
  const [typingNames, setTypingNames] = useState<string[]>([]);
  const [callConnectedAt, setCallConnectedAt] = useState<number | null>(null);
  const [sentTexts, setSentTexts] = useState<string[]>([]);
  const [typingEvents, setTypingEvents] = useState<Array<{ channelId: string; active: boolean }>>([]);
  const composerRef = useRef<ChatComposerHandle | null>(null);

  const stateRef = useRef({
    channelId,
    typingNames,
    sentTexts,
    typingEvents,
    setChannelId,
    setTypingNames,
    setCallConnectedAt,
    composerRef,
  });
  stateRef.current = {
    channelId,
    typingNames,
    sentTexts,
    typingEvents,
    setChannelId,
    setTypingNames,
    setCallConnectedAt,
    composerRef,
  };

  useEffect(() => {
    const waitFor = async (cond: () => boolean, label: string) => {
      const deadline = Date.now() + 6_000;
      while (Date.now() < deadline) {
        if (cond()) return;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Timed out waiting for ${label}`);
    };

    window.runRC9ScrollPreferencesE2E = runScrollPreferencesFlow;
    window.mountRC9WheelBoundaryFixture = mountRC9WheelBoundaryFixture;
    window.runRC9LatestHistoryE2E = runRC9LatestHistoryFlow;
    window.runRC9ColdPreviewE2E = runRC9ColdPreviewFlow;
    window.runRC9PreviewDeadlineE2E = runRC9PreviewDeadlineFlow;
    window.runRC9PeerContextE2E = runRC9PeerContextFlow;
    window.runRC9ParticipantAudioE2E = runRC9ParticipantAudioFlow;
    window.runRC9CallIslandE2E = runRC9CallIslandFlow;
    window.runRC9IncomingCallE2E = runRC9IncomingCallFlow;
    window.mountRC9IncomingDragFixture = mountRC9IncomingDragFixture;
    window.runRC9ComposerLayoutE2E = runRC9ComposerLayoutFlow;
    window.runRC9PresentationE2E = runRC9PresentationFlow;
    window.runRC9StudioLayoutE2E = runRC9StudioLayoutFlow;
    window.mountRC9Transfer = mountRC9Transfer;
    window.mountRC9VisualPickers = mountRC9VisualPickers;
    window.runRC9PickerE2E = runRC9PickerFlow;
    window.mountRC9VisualWorkspace = mountRC9VisualWorkspace;
    window.mountRC9VisualConfirmation = mountRC9VisualConfirmation;
    window.mountRC9VisualPlugins = mountRC9VisualPlugins;
    window.mountRC9AttachmentGallery = mountRC9AttachmentGallery;
    window.mountRC9AttachmentViewer = mountRC9AttachmentViewer;
    window.runRC9AttachmentTransportAbortE2E = runRC9AttachmentTransportAbortFlow;
    window.runRC9AttachmentViewerE2E = runRC9AttachmentViewerFlow;
    window.mountRC9VisualDialogs = mountRC9VisualDialogs;
    window.mountRC9StudioResizeFixture = mountRC9StudioResizeFixture;
    window.mountRC9IslandDragFixture = mountRC9IslandDragFixture;
    window.runClientFlowsE2E = async () => {
      const { checks, response: cryptoWireResponse } = await runCryptoWireExchange();
      checks.push(...await runModuleContributionFlow());
      checks.push(...await runModuleCatalogRoutingFlow());
      checks.push(...await runModuleCallContributionsFlow());
      checks.push(...await runModuleWidgetSlotFlow());
      checks.push(...await runWidgetPresentationFlow());
      checks.push(...await runWidgetPresentationCapabilityFlow());
      checks.push(...await runWidgetPresentationSessionFlow());
      checks.push(...await runSignedWidgetPackageFlow());
      checks.push(...await runSignedWidgetInstallationFlow());
      checks.push(...await runSignedWidgetInstallerUIFlow());
      checks.push(...await runNotificationLocalizationFlow());
      checks.push(...await runSecurityV2LocalizationFlow());
      checks.push(...await runPasskeyRegistrationFlow());
      checks.push(...await runMonitorLocalizationFlow());
      checks.push(...await runLayoutGripLocalizationFlow());
      checks.push(...await runShortcutsLocalizationFlow());
      checks.push(...await runProfileLocalizationFlow());
      checks.push(...await runUnifiedProfileFlow());
      checks.push(...await runSearchLocalizationFlow());
      checks.push(...await runPaletteLocalizationFlow());
      checks.push(...await runWorkspacePaletteLocalizationFlow());
      checks.push(...await runThreadLocalizationFlow());
      checks.push(...await runMediaViewerLocalizationFlow());
      checks.push(...await runStudioDialogCloseFlow());
      checks.push(...await runVoiceRoomLocalizationFlow());
      checks.push(...await runCreateChannelLocalizationFlow());
      checks.push(...await runGifLocalizationFlow());
      checks.push(...await runRC9PickerFlow());
      checks.push(...await runFilesToolbarLocalizationFlow());
      checks.push(...await runFilesPreviewLocalizationFlow());
      checks.push(...await runRC9AttachmentViewerFlow());
      checks.push(...await runTransferLocalizationFlow());
      checks.push(...await runWorkspaceAttachmentLocalizationFlow());
      checks.push(...await runWorkspaceComposerLocalizationFlow());
      checks.push(...await runWorkspaceDmLocalizationFlow());
      checks.push(...await runWorkspaceSlashLocalizationFlow());
      checks.push(...await runWorkspaceRosterLocalizationFlow());
      checks.push(...await runWorkspaceHistoryLocalizationFlow());
      checks.push(...await runScrollPreferencesFlow());
      checks.push(...await runRC9LatestHistoryFlow());
      checks.push(...await runRC9ColdPreviewFlow());
      checks.push(...await runRC9PeerContextFlow());
      checks.push(...await runRC9ParticipantAudioFlow());
      checks.push(...await runWorkspaceReceiptLocalizationFlow());
      checks.push(...await runWorkspaceReplyMediaLocalizationFlow());
      checks.push(...await runWorkspaceBodyLocalizationFlow());
      checks.push(...await runMarkdownLocalizationFlow());
      checks.push(...await runMessageMenuLocalizationFlow());
      checks.push(...await runChannelMenuLocalizationFlow());
      checks.push(...await runConfirmationLocalizationFlow());
      checks.push(...await runNavigationLocalizationFlow());
      checks.push(...await runHeaderLocalizationFlow());
      checks.push(...await runRailLocalizationFlow());
      checks.push(...await runTransientLocalizationFlow());
      checks.push(...await runCallSurfaceLocalizationFlow());
      checks.push(...await runRC9CallIslandFlow());
      checks.push(...await runRC9IncomingCallFlow());
      checks.push(...await runRC9ComposerLayoutFlow());
      checks.push(...await runRC9StudioLayoutFlow());
      checks.push(...await runRC9PresentationFlow());

      // 1. Typing indicator bar renders active typers and hides when cleared
      stateRef.current.setTypingNames(["alice"]);
      await waitFor(
        () => (document.querySelector('[data-testid="typing-indicator"]')?.textContent || "").includes("alice печатает"),
        "typing indicator alice",
      );
      checks.push("typing-indicator-bar-active");

      stateRef.current.setTypingNames([]);
      await waitFor(
        () => (document.querySelector('[data-testid="typing-indicator"]')?.textContent || "").trim() === "",
        "typing indicator cleared",
      );
      checks.push("typing-indicator-bar-cleared");

      // 2. ChatComposer typing emits channel-scoped events & slash command suggestion & send
      const textarea = document.querySelector<HTMLTextAreaElement>('textarea[data-testid="message-input"]');
      if (!textarea) throw new Error("ChatComposer textarea missing");
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
      nativeSetter?.call(textarea, "/");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      await waitFor(() => document.body.innerText.includes("/shrug"), "slash autocomplete");
      checks.push("composer-slash-autocomplete");

      nativeSetter?.call(textarea, "hello modular world");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      await waitFor(() => stateRef.current.typingEvents.some((e) => e.channelId === "general" && e.active), "typing active event");
      checks.push("composer-emits-channel-typing");

      const sendBtn = document.querySelector<HTMLButtonElement>('button[data-testid="composer-send-btn"]');
      if (!sendBtn) throw new Error("composer-send-btn missing");
      sendBtn.click();
      await waitFor(() => stateRef.current.sentTexts.includes("hello modular world"), "composer sent text");
      checks.push("composer-send-message");

      // 3. CallDurationTimer mounts and ticks locally
      stateRef.current.setCallConnectedAt(Date.now() - 2500);
      await waitFor(() => Boolean(document.querySelector('[data-testid="call-timer"]')), "call timer rendered");
      checks.push("call-duration-timer");
      checks.push(...await runLocalManifestRetentionFlow());
      checks.push(...await runClientManifestAdmissionFlow());

      // 4. Logout clears decrypted image cache and account localStorage keys
      localStorage.setItem("hc_web_session", JSON.stringify({ token: "secret" }));
      localStorage.setItem("hc_draft_general", "draft");
      localStorage.setItem("hc_client_settings", JSON.stringify({ fontSize: "md" }));
      const blobUrl = URL.createObjectURL(new Blob(["test"], { type: "image/png" }));
      setCachedImageUrl("blob-x", blobUrl);
      if (getDecryptedImageCacheSize() !== 1) throw new Error("expected cached image");
      clearDecryptedImageCache();
      clearSessionClientStorage(localStorage);
      if (getCachedImageUrl("blob-x") !== null || getDecryptedImageCacheSize() !== 0) {
        throw new Error("decrypted image cache was not cleared");
      }
      if (localStorage.getItem("hc_web_session") !== null || localStorage.getItem("hc_draft_general") !== null) {
        throw new Error("session storage keys not cleared");
      }
      if (localStorage.getItem("hc_client_settings") === null) {
        throw new Error("hc_client_settings should be preserved");
      }
      checks.push("logout-cache-storage-wipe");

      return { ok: true, checks, cryptoWireResponse };
    };
  }, []);

  return (
    <div style={{ padding: 16 }}>
      <CallDurationTimer callStatus={callConnectedAt ? "connected" : "idle"} callConnectedAt={callConnectedAt} />
      <TypingIndicatorBar typingNames={typingNames} />
      <ChatComposer
        ref={composerRef}
        sessionUserId="u1"
        token="synthetic-token"
        activeChannelId={channelId}
        members={members}
        memberMap={memberMap}
        replyingTo={null}
        editingMsg={null}
        uploadingFile={false}
        silentSend={false}
        onToggleSilentSend={() => {}}
        onCancelReplyEdit={() => {}}
        onSendText={async (text) => {
          setSentTexts((prev) => [...prev, text]);
        }}
        onUploadFile={async () => true}
        onSendTyping={(ch, active) => {
          setTypingEvents((prev) => [...prev, { channelId: ch, active }]);
          return true;
        }}
        onOpenSoundpad={() => {}}
      />
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
root.render(<App />);
window.unmountClientFlowsFixture = () => root.unmount();
