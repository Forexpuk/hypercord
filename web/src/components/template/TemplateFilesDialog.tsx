"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChatMessage, Member } from "@/lib/chat-types";
import type { Channel } from "@/lib/app-types";
import { ATTACHMENT_THUMBNAIL_MAX_BYTES, useVisibleAttachmentThumbnails } from "@/hooks/useVisibleAttachmentThumbnails";
import { isMessageExpired, nextMessageExpiryDelay } from "@/lib/message-expiry";
import { isImageName } from "@/lib/app-types";
import type { FileTransferProgress } from "@/lib/file-transfer-v3";
import { FileTransferBar } from "@/components/chat/MediaAttachments";
import { memberDisplayName } from "./TemplateAvatar";
import { StudioDialog } from "./TemplateDialogs";
import { TIcon } from "./TemplateIcons";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, formatCoreBytes, formatCoreMessage, LEGACY_RUSSIAN, type CoreMessageLookup } from "@/lib/localization/core-messages";

// Search retains the original labels independently of the display locale.
const legacyFileLabels = createCoreMessageLookup("ru", {ru: LEGACY_RUSSIAN});

export type FileCategoryFilter = "all" | "image" | "document" | "archive";
export type FileSortMode = "recent" | "name" | "size";

const ARCHIVE_RE = /\.(zip|tar|gz|tgz|rar|7z|bz2|xz)$/i;
const TEXT_PREVIEW_RE = /\.(txt|md|markdown|json|yaml|yml|toml|ini|log|csv|ts|tsx|js|jsx|go|py|rs|sh|css|html|xml)$/i;

export function classifyFileCategory(fileName?: string): "image" | "document" | "archive" {
  if (isImageName(fileName)) return "image";
  if (fileName && ARCHIVE_RE.test(fileName)) return "archive";
  return "document";
}

export interface TemplateFilesDialogProps {
  open: boolean;
  onClose: () => void;
  messages: ChatMessage[];
  channels: Channel[];
  members: Member[];
  selfUserId?: string;
  activeChannelId: string;
  initialChannelFilter?: string | null;
  initialSelectedMessageId?: string | null;
  fileTransfers?: Record<string, FileTransferProgress>;
  allFilesDeleted?: boolean;
  deletedBlobIds?: Set<string>;
  onFetchDecryptedFile?: (msg: ChatMessage, maxBytes?: number, trackProgress?: boolean, signal?: AbortSignal) => Promise<Uint8Array | null>;
  onFetchThumbnail?: TemplateFilesDialogProps["onFetchDecryptedFile"];
  suspendThumbnails?: boolean;
  authorityScope?: string;
  onLoadAllFiles?: (channelFilter?: string | null) => Promise<ChatMessage[]>;
  onSaveFileAs: (msg: ChatMessage) => Promise<void> | void;
  onJumpToMessage: (msg: ChatMessage) => void;
  onUploadFile: (file: File, caption?: string) => Promise<unknown>;
  onOpenMediaViewer?: (media: { url: string; name: string }) => void;
  onReleaseMediaViewer?: (url: string) => void;
}

export function TemplateFilesDialog({
  open,
  onClose,
  messages,
  channels,
  members,
  selfUserId,
  activeChannelId,
  initialChannelFilter,
  initialSelectedMessageId,
  fileTransfers,
  allFilesDeleted = false,
  deletedBlobIds,
  onFetchDecryptedFile,
  onFetchThumbnail,
  suspendThumbnails = false,
  authorityScope,
  onLoadAllFiles,
  onSaveFileAs,
  onJumpToMessage,
  onUploadFile,
  onOpenMediaViewer,
  onReleaseMediaViewer,
}: TemplateFilesDialogProps) {
  const t = useCoreMessages();
  const dateLocale = Intl.DateTimeFormat.supportedLocalesOf([t.locale]).length ? t.locale : "en";
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<FileCategoryFilter>("all");
  const [sortBy, setSortBy] = useState<FileSortMode>("recent");
  const [channelFilter, setChannelFilter] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [crossChannelFiles, setCrossChannelFiles] = useState<ChatMessage[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [expiryClock, setExpiryClock] = useState(Date.now);

  // Decrypted preview state for selected file
  const [previewState, setPreviewState] = useState<{
    messageId: string;
    source?: ChatMessage;
    status: "idle" | "loading" | "image" | "text" | "binary" | "deleted" | "error";
    imageUrl?: string;
    textSnippet?: string;
    errorText?: string;
    errorKey?: "dialogs.files.preview.decryptError" | "dialogs.files.preview.error";
  }>({ messageId: "", status: "idle" });

  const releaseMediaRef = useRef(onReleaseMediaViewer);
  useLayoutEffect(() => { releaseMediaRef.current = onReleaseMediaViewer; }, [onReleaseMediaViewer]);
  const fileListRef = useRef<HTMLDivElement | null>(null);
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const modalContentRef = useRef<HTMLElement | null>(null);
  const compactViewportRef = useRef(false);
  const [compactViewport, setCompactViewport] = useState(false);

  // The narrow gallery starts in browse mode: don't spend a decrypt request
  // on the default desktop selection or let its detail pane displace the
  // grouped list. ResizeObserver follows both viewport changes and the
  // user's resizable dialog width.
  useLayoutEffect(() => {
    if (!open) return;
    const node = modalContentRef.current;
    if (!node) return;
    const media = window.matchMedia("(max-width: 520px)");
    const update = () => {
      const width = node.getBoundingClientRect().width;
      // StudioDialog opens in a passive effect, after this component's layout
      // effect. A closed native dialog reports zero width; don't interpret
      // that transient state as a compact window.
      const next = width > 0 ? width <= 520 : media.matches;
      compactViewportRef.current = next;
      setCompactViewport(current => current === next ? current : next);
    };
    update();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    observer?.observe(node);
    media.addEventListener("change", update);
    window.addEventListener("resize", update);
    return () => {
      observer?.disconnect();
      media.removeEventListener("change", update);
      window.removeEventListener("resize", update);
    };
  }, [open]);

  // Mark the current opening as initialized only after its filters and
  // selection have been reset. No request may use a previous opening's
  // selected ID during that intermediate commit.
  const [initializedOpening, setInitializedOpening] = useState<{
    channel: string | null;
    selected: string | null;
    loader: typeof onLoadAllFiles;
    scope?: string;
  } | null>(null);
  const openingReady = open && initializedOpening !== null &&
    initializedOpening.channel === (initialChannelFilter ?? null) &&
    initializedOpening.selected === (initialSelectedMessageId ?? null) &&
    initializedOpening.loader === onLoadAllFiles &&
    initializedOpening.scope === authorityScope;

  useLayoutEffect(() => {
    if (!open) {
      setInitializedOpening(null);
      setCrossChannelFiles(old=>old.length?[]:old);
      return;
    }
    setCrossChannelFiles(old=>old.length?[]:old);
    setExpiryClock(Date.now());
    setSearch("");
    setCategory("all");
    setSortBy("recent");
    setChannelFilter(initialChannelFilter ?? null);
    setSelectedId(initialSelectedMessageId ?? null);
    setInitializedOpening({
      channel: initialChannelFilter ?? null, selected: initialSelectedMessageId ?? null, loader: onLoadAllFiles, scope: authorityScope,
    });
  }, [open, initialChannelFilter, initialSelectedMessageId, onLoadAllFiles, authorityScope]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      if (!compactViewportRef.current) searchInputRef.current?.focus({ preventScroll: true });
    }, 25);
    let alive = true;
    if (onLoadAllFiles) {
      setLoadingFiles(true);
      void onLoadAllFiles(null)
        .then(list => { if (alive) setCrossChannelFiles(list); })
        .catch(() => { if (alive) setCrossChannelFiles([]); })
        .finally(() => { if (alive) setLoadingFiles(false); });
    }
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, initialChannelFilter, initialSelectedMessageId, onLoadAllFiles, authorityScope]);

  const channelLabel = (channelId: string, lookup: CoreMessageLookup = legacyFileLabels): string => {
    const ch = channels.find((c) => c.channel_id === channelId);
    if (!ch) return channelId === activeChannelId ? lookup("dialogs.files.channel.current") : channelId;
    if (ch.kind === "dm") {
      const candidateIds: string[] = [];
      if (Array.isArray(ch.allowed_users)) candidateIds.push(...ch.allowed_users);
      if (ch.dm_peer_key) candidateIds.push(...ch.dm_peer_key.split(":").filter(Boolean));
      const peerId = selfUserId
        ? candidateIds.find((uid) => uid && uid !== selfUserId)
        : undefined;
      const peer = peerId ? members.find((m) => m.user_id === peerId) : undefined;
      if (peer) {
        return formatCoreMessage(lookup, "dialogs.files.channel.dm", {name: memberDisplayName(peer, peer.username || ch.name)});
      }
      if (ch.name && ch.name.toLowerCase() !== "dm") {
        return formatCoreMessage(lookup, "dialogs.files.channel.dm", {name: ch.name});
      }
      const fallbackPeerId = candidateIds.find(Boolean);
      const fallbackPeer = fallbackPeerId ? members.find((m) => m.user_id === fallbackPeerId) : undefined;
      if (fallbackPeer) {
        return formatCoreMessage(lookup, "dialogs.files.channel.dm", {name: memberDisplayName(fallbackPeer, fallbackPeer.username || ch.name)});
      }
      return formatCoreMessage(lookup, "dialogs.files.channel.dm", {name: lookup("dialogs.files.channel.private")});
    }
    return `# ${ch.name}`;
  };

  const allAvailableFileMessages = useMemo(() => {
    const byId = new Map<string, ChatMessage>();
    for (const m of crossChannelFiles) {
      if (m.file_blob_id && m.file_name) byId.set(m.message_id, m);
    }
    for (const m of messages) {
      if (m.file_blob_id && m.file_name) byId.set(m.message_id, m);
    }
    return Array.from(byId.values());
  }, [crossChannelFiles, messages]);

  // Expiry removes the row and its preview ownership even when the
  // manager remains open without new message updates.
  useEffect(()=>{
    if(!open)return;
    const now=Date.now();
    const delay=nextMessageExpiryDelay(allAvailableFileMessages.filter(m=>!isMessageExpired(m,now)),now);
    if(delay===undefined)return;
    const timer=setTimeout(()=>setExpiryClock(Date.now()),delay);
    return ()=>clearTimeout(timer);
  },[open,allAvailableFileMessages,expiryClock]);

  const fileMessages = useMemo(() => {
    const q = search.trim().toLocaleLowerCase("ru");
    const now = Math.max(expiryClock,Date.now());
    const list = allAvailableFileMessages.filter((m) => {
      if (!m.file_blob_id || !m.file_name || m.deleted || isMessageExpired(m,now)) return false;
      if (channelFilter && m.channel_id !== channelFilter) return false;
      if (category !== "all" && classifyFileCategory(m.file_name) !== category) return false;
      if (q) {
        const author = memberDisplayName(members.find((u) => u.user_id === m.sender_user_id), "");
        const room = channelLabel(m.channel_id);
        const hay = `${m.file_name} ${author} ${room}`.toLocaleLowerCase("ru");
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const sorted = [...list];
    if (sortBy === "name") {
      sorted.sort((a, b) => (a.file_name || "").localeCompare(b.file_name || "", "ru"));
    } else if (sortBy === "size") {
      sorted.sort((a, b) => (b.file_size || 0) - (a.file_size || 0));
    } else {
      sorted.sort((a, b) => b.created_at - a.created_at);
    }
    return sorted;
  }, [allAvailableFileMessages, channelFilter, category, search, sortBy, members, channels, activeChannelId, expiryClock]);

  const fileGroups = useMemo(() => {
    const groups: Record<Exclude<FileCategoryFilter,"all">,ChatMessage[]> = {image:[],document:[],archive:[]};
    for (const message of fileMessages) groups[classifyFileCategory(message.file_name)].push(message);
    return groups;
  }, [fileMessages]);
  const selectedFile = useMemo(() => {
    if (fileMessages.length === 0) return null;
    if (selectedId) {
      const hit = fileMessages.find((m) => m.message_id === selectedId);
      if (hit) return hit;
      if (compactViewport) return null;
    }
    return compactViewport ? null : fileMessages[0];
  }, [fileMessages, selectedId, compactViewport]);

  const thumbnailCandidates = useMemo(() => fileGroups.image.filter(m =>
    m !== selectedFile && !allFilesDeleted && !!m.file_blob_id && !deletedBlobIds?.has(m.file_blob_id) &&
    Number.isSafeInteger(m.file_size) && (m.file_size ?? 0)>0 && m.file_size!<=ATTACHMENT_THUMBNAIL_MAX_BYTES),
    [fileGroups,selectedFile,allFilesDeleted,deletedBlobIds]);
  const thumbnailUrls = useVisibleAttachmentThumbnails(fileListRef,openingReady&&!suspendThumbnails,thumbnailCandidates,onFetchThumbnail);

  // Every selected-file preview owns its request and object URL. Cleanup
  // runs before a changed selection can be painted; a late completion
  // cannot publish a URL for a retired selection.
  const selectedIsDeleted = Boolean(selectedFile && (allFilesDeleted ||
    (selectedFile.file_blob_id && deletedBlobIds?.has(selectedFile.file_blob_id))));
  useLayoutEffect(() => {
    if (!openingReady || !selectedFile || (compactViewportRef.current && !selectedId)) {
      setPreviewState({ messageId: "", status: "idle" });
      return;
    }
    const identity = { messageId: selectedFile.message_id, source: selectedFile };
    if (selectedIsDeleted) {
      setPreviewState({ ...identity, status: "deleted" });
      return;
    }
    const name = selectedFile.file_name || "";
    const isImg = isImageName(name), isText = TEXT_PREVIEW_RE.test(name);
    if ((!isImg && !isText) || !onFetchDecryptedFile) {
      setPreviewState({ ...identity, status: "binary" });
      return;
    }

    const controller = new AbortController();
    const maxBytes = isText ? 64 * 1024 : 15 * 1024 * 1024;
    let ownedUrl: string | null = null;
    setPreviewState({ ...identity, status: "loading" });

    void (async () => {
      try {
        const bytes = await onFetchDecryptedFile(selectedFile, maxBytes, false, controller.signal);
        if (controller.signal.aborted) return;
        if (!bytes || bytes.byteLength > maxBytes) {
          setPreviewState({ ...identity, status: "error", errorKey: "dialogs.files.preview.decryptError" });
          return;
        }
        if (isImg) {
          ownedUrl = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
          setPreviewState({ ...identity, status: "image", imageUrl: ownedUrl });
        } else {
          const snippet = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 16 * 1024));
          setPreviewState({ ...identity, status: "text", textSnippet: bytes.length > 16 * 1024 ? `${snippet}\n…` : snippet });
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setPreviewState({ ...identity, status: "error",
            ...(err instanceof Error ? {errorText: err.message} : {errorKey: "dialogs.files.preview.error" as const}) });
        }
      }
    })();

    return () => {
      controller.abort();
      if (ownedUrl) {
        const url = ownedUrl;
        ownedUrl = null;
        releaseMediaRef.current?.(url);
        URL.revokeObjectURL(url);
      }
    };
  }, [openingReady, selectedFile, selectedId, compactViewport, selectedIsDeleted, onFetchDecryptedFile]);

  // Never associate a retired preview with a new filename or source.
  const visiblePreview: typeof previewState = previewState.source === selectedFile && openingReady && !selectedIsDeleted
    ? previewState
    : {messageId: selectedFile?.message_id ?? "", status: selectedIsDeleted ? "deleted" : "loading"};

  const selectedAuthor = selectedFile
    ? memberDisplayName(members.find((u) => u.user_id === selectedFile.sender_user_id), t("dialogs.search.member"))
    : "";
  const selectedTransfer = selectedFile ? fileTransfers?.[selectedFile.message_id] : undefined;

  return (
    <StudioDialog id="files-dialog" open={open} onClose={onClose} labelledBy="files-title">
      <section ref={modalContentRef} className="modal" data-testid="files-drawer">
        <header className="modal-head">
          <div className="modal-heading">
            <span className="item-icon">
              <TIcon id="folder" />
            </span>
            <div>
              <h3 id="files-title">{t("dialogs.files.title")}</h3>
              <p>
                {channelFilter
                  ? formatCoreMessage(t, "dialogs.files.description.filtered", {channel: channelLabel(channelFilter, t)})
                  : loadingFiles
                    ? t("dialogs.files.description.loading")
                    : t("dialogs.files.description")}
              </p>
            </div>
          </div>
          <button type="button" className="x" aria-label={t("dialogs.files.close")} onClick={onClose}>
            <TIcon id="studio-x" />
          </button>
        </header>

        <div className="modal-body">
          <div className="attachment-search">
            <label className="pattern">
              <TIcon id="search" />
              <input
                ref={searchInputRef}
                id="file-search"
                data-testid="files-search-input"
                type="search"
                aria-label={t("dialogs.files.search")}
                placeholder={t("dialogs.files.placeholder")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>

            <label className="attachment-sort" title={t(`dialogs.files.sort.${sortBy}`)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h13M4 11h9M4 16h6m4 0 3 3 3-3m-3 3V9" /></svg>
              <select
                className="control-select"
                id="file-sort"
                aria-label={t("dialogs.files.sort")}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as FileSortMode)}
              >
                <option value="recent">{t("dialogs.files.sort.recent")}</option>
                <option value="name">{t("dialogs.files.sort.name")}</option>
                <option value="size">{t("dialogs.files.sort.size")}</option>
              </select>
            </label>
          </div>

          <div className="filter-row" aria-label={t("dialogs.files.filter")}>
            {(
              [
                ["all", t("dialogs.files.filter.all")],
                ["image", t("dialogs.files.filter.image")],
                ["document", t("dialogs.files.filter.document")],
                ["archive", t("dialogs.files.filter.archive")],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className="filter-pill"
                data-kind={k}
                aria-pressed={category === k}
                onClick={() => setCategory(k)}
              >
                {label}
              </button>
            ))}
            <select
              id="file-channel-filter"
              data-testid="file-channel-filter"
              className="file-channel-select"
              aria-label={t("dialogs.files.channel")}
              value={channelFilter || ""}
              onChange={(e) => setChannelFilter(e.target.value || null)}
            >
              <option value="">{t("dialogs.files.allChannels")}</option>
              {channels
                .filter((c) => c.kind !== "voice")
                .map((c) => (
                  <option key={c.channel_id} value={c.channel_id}>
                    {channelLabel(c.channel_id, t)}
                  </option>
                ))}
            </select>
            {channelFilter && (
              <button
                type="button"
                className="filter-pill"
                aria-pressed={true}
                onClick={() => setChannelFilter(null)}
                title={t("dialogs.files.clearChannel")}
              >
                {channelLabel(channelFilter, t)} ×
              </button>
            )}
          </div>

          <div className="files-split">
            <section aria-label={t("dialogs.files.list")}>
              <div ref={fileListRef} className="attachment-list" id="file-list"
                onKeyDown={event=>{
                  if(!["ArrowDown","ArrowUp","ArrowLeft","ArrowRight","Home","End"].includes(event.key))return;
                  const controls=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
                  const i=controls.indexOf(document.activeElement as HTMLButtonElement);
                  if(i<0)return;
                  event.preventDefault();
                  const next=event.key==="Home"?0:event.key==="End"?controls.length-1:
                    Math.max(0,Math.min(controls.length-1,i+(["ArrowDown","ArrowRight"].includes(event.key)?1:-1)));
                  controls[next]?.focus();
                }}>
                {fileMessages.length === 0 ? (
                  <p className="empty">{t("dialogs.files.empty")}</p>
                ) : (["image","document","archive"] as const).map(kind=>{
                  const group=fileGroups[kind];
                  if(!group.length)return null;
                  return <section key={kind} className="attachment-group" data-type={kind} aria-labelledby={`attachments-${kind}`}>
                    <h4 id={`attachments-${kind}`}>{t(`dialogs.files.filter.${kind}`)}</h4>
                    <div className="attachment-items">{group.map(fm=>{
                      const isSelected=selectedFile?.message_id===fm.message_id;
                      const isDel=allFilesDeleted||Boolean(fm.file_blob_id&&deletedBlobIds?.has(fm.file_blob_id));
                      const author=memberDisplayName(members.find(u=>u.user_id===fm.sender_user_id),t("dialogs.search.member"));
                      const dateStr=new Date(fm.created_at*1000).toLocaleDateString(dateLocale,{day:"2-digit",month:"short"});
                      const source=`${channelFilter?"":channelLabel(fm.channel_id,t)+" · "}${author} · ${dateStr}${isDel?t("dialogs.files.deletedSuffix"):""}`;
                      const image=kind==="image";
                      const thumbnail=!isDel&&(isSelected?visiblePreview.imageUrl:thumbnailUrls.get(fm));
                      return <div key={fm.message_id} className={`attachment-entry${image?" attachment-image":""}`} data-file-id={fm.message_id}>
                        <button type="button" data-testid="files-list-item" className="attachment-open" aria-pressed={isSelected}
                          title={fm.file_name} onClick={() => setSelectedId(current =>
                            compactViewport && current === fm.message_id ? null : fm.message_id
                          )}>
                          <span className={image?"attachment-thumb":"attachment-glyph"} aria-hidden="true"
                            data-attachment-thumbnail={image?fm.message_id:undefined}>
                            {thumbnail?<img src={thumbnail} alt="" draggable={false}/>:
                              <TIcon id={image?"studio-photo":kind==="archive"?"folder":"file"}/>}
                          </span>
                          <span className="attachment-copy">
                            <strong className="attachment-name">{fm.file_name}</strong>
                            <small className="attachment-source" title={source}>{source}</small>
                          </span>
                        </button>
                        {!image&&<span className="attachment-size">{formatCoreBytes(t,fm.file_size)}</span>}
                        <span className="attachment-row-actions">
                          <button type="button" className="attachment-jump" aria-label={`${t("dialogs.files.jump")}: ${fm.file_name}`} title={t("dialogs.files.jump")}
                            onClick={()=>{onClose();onJumpToMessage(fm);}}>
                            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2v3l4-3h2m2-3h6m-2.5-3 3 3-3 3"/></svg>
                          </button>
                          <button type="button" className="attachment-download" disabled={isDel}
                            aria-label={`${t("dialogs.files.download")}: ${fm.file_name}`} title={t("dialogs.files.download")}
                            onClick={()=>void onSaveFileAs(fm)}>
                            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m-4-4 4 4 4-4M5 16v4h14v-4"/></svg>
                          </button>
                        </span>
                      </div>;
                    })}</div>
                  </section>;
                })}
              </div>
            </section>

            <aside className={selectedFile ? "sample-file-detail" : "sample-file-detail is-empty"} aria-label={t("dialogs.files.preview.label")} id="file-detail">
              <p className="group-caption">{t("dialogs.files.preview.title")}</p>
              {!selectedFile ? (
                <div className="file-preview-box">
                  <p className="empty" style={{ margin: "auto" }}>
                    {t("dialogs.files.preview.select")}
                  </p>
                </div>
              ) : (
                <div className="file-doc">
                  <h4>{selectedFile.file_name}</h4>
                  <div className="file-preview-box">
                    {visiblePreview.status === "deleted" && (
                      <p className="empty" style={{ color: "#f3a8aa", margin: "auto" }}>
                        {t("dialogs.files.preview.deleted")}
                      </p>
                    )}
                    {visiblePreview.status === "loading" && (
                      <p className="empty" style={{ margin: "auto" }}>
                        {t("dialogs.files.preview.loading")}
                      </p>
                    )}
                    {visiblePreview.status === "image" && visiblePreview.imageUrl && (
                      <button type="button" className="file-preview-open"
                        aria-label={formatCoreMessage(t, "workspace.message.openImage", {name: selectedFile.file_name || t("dialogs.files.preview.image")})}
                        disabled={!onOpenMediaViewer}
                        onClick={() => onOpenMediaViewer?.({
                          url: visiblePreview.imageUrl!,
                          name: selectedFile.file_name || legacyFileLabels("dialogs.files.preview.image"),
                        })}>
                        <img src={visiblePreview.imageUrl} alt={selectedFile.file_name || t("dialogs.files.preview.image")}
                          className="file-preview-img" draggable={false} />
                      </button>
                    )}
                    {visiblePreview.status === "text" && (
                      <pre className="file-preview-text">{visiblePreview.textSnippet}</pre>
                    )}
                    {visiblePreview.status === "binary" && (
                      <div className="file-thumb">
                        <TIcon id={classifyFileCategory(selectedFile.file_name) === "archive" ? "folder" : "file"} />
                        <strong>{selectedFile.file_name}</strong>
                        <small style={{ color: "var(--sub)", fontSize: "11px" }}>
                          {t("dialogs.files.preview.binary")}
                        </small>
                      </div>
                    )}
                    {visiblePreview.status === "error" && (
                      <p className="empty" style={{ color: "#f3a8aa", margin: "auto" }}>
                        {visiblePreview.errorText || t(visiblePreview.errorKey || "dialogs.files.preview.loadError")}
                      </p>
                    )}
                  </div>

                  {selectedTransfer && selectedTransfer.phase !== "done" && (
                    <FileTransferBar transfer={selectedTransfer} />
                  )}

                  <p className="file-meta">
                    {formatCoreBytes(t, selectedFile.file_size)} · {selectedAuthor} ·{" "}
                    {new Date(selectedFile.created_at * 1000).toLocaleString(dateLocale, {
                      day: "2-digit",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>

                  <div className="file-preview-actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => {
                        onClose();
                        onJumpToMessage(selectedFile);
                      }}
                    >
                      {t("dialogs.files.jump")}
                    </button>
                    {!selectedIsDeleted && (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => void onSaveFileAs(selectedFile)}
                      >
                        {selectedTransfer &&
                        selectedTransfer.phase !== "done" &&
                        selectedTransfer.phase !== "error"
                          ? formatCoreMessage(t, "dialogs.files.downloading", {percent: selectedTransfer.percent})
                          : t("dialogs.files.save")}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </aside>
          </div>

          <input
            ref={filePickerRef}
            id="file-picker"
            type="file"
            multiple
            hidden
            onChange={async (e) => {
              const picked = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              if (picked.length === 0) return;
              setUploading(true);
              try {
                for (const f of picked) {
                  await onUploadFile(f);
                }
              } finally {
                setUploading(false);
              }
            }}
          />
        </div>

        <footer className="modal-foot">
          <p id="file-count" role="status">
            {formatCoreMessage(t, "dialogs.files.count", {count: fileMessages.length})}
          </p>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              id="file-add"
              disabled={uploading}
              onClick={() => filePickerRef.current?.click()}
            >
              {t(uploading ? "dialogs.files.uploading" : "dialogs.files.add")}
            </button>
            <button type="button" className="secondary modal-close-mobile" onClick={onClose}>
              {t("dialogs.files.dismiss")}
            </button>
            <button
              type="button"
              className="primary"
              id="file-download"
              disabled={!selectedFile || selectedIsDeleted}
              onClick={() => {
                if (selectedFile && !selectedIsDeleted) void onSaveFileAs(selectedFile);
              }}
            >
              {t("dialogs.files.download")}
            </button>
          </div>
        </footer>
      </section>
    </StudioDialog>
  );
}
