"use client";

import {useLayoutEffect, useRef, useState} from "react";
import {isMessageExpired} from "@/lib/message-expiry";
import type {ChatMessage} from "@/lib/chat-types";

export const ATTACHMENT_THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;
export const ATTACHMENT_THUMBNAIL_MAX_VISIBLE = 6;
export const ATTACHMENT_THUMBNAIL_CONCURRENCY = 2;

type FetchPreview = (message: ChatMessage, maxBytes?: number, trackProgress?: boolean, signal?: AbortSignal) => Promise<Uint8Array | null>;
type Entry = {controller: AbortController; url?: string};

// Retain only a small, static raster, rather than a full-resolution
// decoded image or an animated GIF. Unsupported decoders keep the glyph.
async function makeThumbnail(bytes: Uint8Array, signal: AbortSignal): Promise<Blob | null> {
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)]));
  try {
    if (signal.aborted || !bitmap.width || !bitmap.height ||
        bitmap.width * bitmap.height > 16_000_000) return null;
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 116;
    const context = canvas.getContext("2d");
    if (!context) return null;
    const scale = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height);
    const width = canvas.width / scale, height = canvas.height / scale;
    context.drawImage(bitmap,(bitmap.width-width)/2,(bitmap.height-height)/2,width,height,0,0,canvas.width,canvas.height);
    return await new Promise<Blob | null>(resolve=>canvas.toBlob(resolve,"image/png"));
  } finally {
    bitmap.close();
  }
}

// Only intersecting, eligible rows may own a thumbnail. In-flight slots
// survive observer generations until the actual promise settles, even if a
// provider ignores cancellation. No offscreen cache or eager fallback.
export function useVisibleAttachmentThumbnails(
  listRef: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
  candidates: readonly ChatMessage[],
  fetchPreview?: FetchPreview,
): ReadonlyMap<ChatMessage, string> {
  const [urls, setUrls] = useState<ReadonlyMap<ChatMessage, string>>(() => new Map());
  const active = useRef(new Set<AbortController>());
  const wake = useRef<() => void>(() => {});
  const sync = useRef<(messages: readonly ChatMessage[]) => void>(()=>{});
  useLayoutEffect(() => {
    const list = listRef.current;
    setUrls(old => old.size ? new Map() : old);
    if (!enabled || !list || !fetchPreview || typeof IntersectionObserver === "undefined" ||
        typeof createImageBitmap === "undefined") return;
    let alive = true;
    const entries = new Map<ChatMessage, Entry>();
    const visible = new Set<ChatMessage>();
    let ordered: readonly ChatMessage[] = [];
    let targets = new Map<Element, ChatMessage>();
    const publish = () => {
      if (alive) setUrls(new Map([...entries].flatMap(([m,e])=>e.url ? [[m,e.url] as const] : [])));
    };
    const retire = (message: ChatMessage, entry: Entry) => {
      entries.delete(message);
      entry.controller.abort();
      if (entry.url) URL.revokeObjectURL(entry.url);
    };
    const drain = () => {
      if (!alive) return;
      const desired = new Set(ordered.filter(m => visible.has(m) && !m.deleted && !isMessageExpired(m)).slice(0,ATTACHMENT_THUMBNAIL_MAX_VISIBLE));
      let changed = false;
      for (const [m,e] of entries) {
        if (!desired.has(m)) {
          retire(m,e);
          changed ||= Boolean(e.url);
        }
      }
      if (changed) publish();
      for (const m of desired) {
        if (active.current.size >= ATTACHMENT_THUMBNAIL_CONCURRENCY) break;
        if (entries.has(m)) continue;
        const controller = new AbortController();
        const entry: Entry = {controller};
        entries.set(m,entry);
        active.current.add(controller);
        void (async () => {
          try {
            const bytes = await fetchPreview(m,ATTACHMENT_THUMBNAIL_MAX_BYTES,false,controller.signal);
            if (!alive || controller.signal.aborted || entries.get(m)!==entry ||
                isMessageExpired(m) || !bytes || bytes.byteLength>ATTACHMENT_THUMBNAIL_MAX_BYTES) return;
            const blob = await makeThumbnail(bytes,controller.signal);
            if (!alive || controller.signal.aborted || entries.get(m)!==entry || isMessageExpired(m) || !blob ||
                blob.size>ATTACHMENT_THUMBNAIL_MAX_BYTES) return;
            entry.url = URL.createObjectURL(blob);
            publish();
          } catch {
            // The row keeps its file-type glyph. Do not retry in a loop.
          } finally {
            active.current.delete(controller);
            wake.current();
          }
        })();
      }
    };
    wake.current = drain;
    const updateVisibility = (records: IntersectionObserverEntry[]) => {
      for (const record of records) {
        const message = targets.get(record.target);
        if (!message) continue;
        if (record.isIntersecting && record.intersectionRatio > 0) visible.add(message);
        else visible.delete(message);
      }
    };
    const observer = new IntersectionObserver(records => {
      if (!alive) return;
      updateVisibility(records);
      drain();
    }, {threshold:0});
    sync.current = messages => {
      if (!alive) return;
      updateVisibility(observer.takeRecords());
      ordered = messages;
      const byId = new Map(messages.map(m => [m.message_id,m]));
      const next = new Map<Element,ChatMessage>();
      for (const target of list.querySelectorAll("[data-attachment-thumbnail]")) {
        const message = byId.get(target.getAttribute("data-attachment-thumbnail") || "");
        if (message) next.set(target,message);
      }
      for (const [target,message] of targets) {
        if (next.get(target)!==message) {
          visible.delete(message);
          observer.unobserve(target);
        }
      }
      for (const [target,message] of next) {
        if (targets.get(target)!==message) observer.observe(target);
      }
      targets = next;
      drain();
    };
    return () => {
      alive = false;
      observer.disconnect();
      wake.current = () => {};
      sync.current = () => {};
      for (const [m,e] of entries) retire(m,e);
    };
  },[listRef,enabled,fetchPreview]);
  useLayoutEffect(()=>sync.current(candidates),[candidates,enabled,fetchPreview]);
  return urls;
}
