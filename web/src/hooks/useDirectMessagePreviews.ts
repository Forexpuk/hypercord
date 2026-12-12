"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Channel, SessionData } from "@/lib/app-types";
import type { ChatMessage } from "@/lib/chat-types";
import type { UserKeyBundle } from "@/lib/crypto";
import { isMessageExpired } from "@/lib/message-expiry";
import { createDirectPreviewLoader, decodeDirectPreviewResponse, directPreviewChannelIds, type DirectPreview, type PreviewInvalidation } from "@/lib/direct-message-previews";

const EMPTY: ReadonlyMap<string, DirectPreview> = new Map();
const sessionScope = (session: SessionData | null) => session
  ? JSON.stringify([session.userId, session.deviceId, session.token]) : null;

export function useDirectMessagePreviews({
  session, sessionRef, channels, wsConnected, apiFetch, decodeWireMessage,
}: {
  session: SessionData | null;
  sessionRef: { current: SessionData | null };
  channels: readonly Channel[];
  wsConnected: boolean;
  apiFetch: (path: string, opts?: RequestInit, token?: string) => Promise<Record<string, unknown>>;
  decodeWireMessage: (raw: Record<string, unknown>, bundle: UserKeyBundle) => ChatMessage | null;
}) {
  const scope = sessionScope(session);
  const idsKey = useMemo(() => JSON.stringify(directPreviewChannelIds(channels, session?.userId ?? "")), [channels, session?.userId]);
  const [snapshot, setSnapshot] = useState<{ scope: string; idsKey: string; values: ReadonlyMap<string, DirectPreview> } | null>(null);
  const loaderRef = useRef<{scope: string; idsKey: string; loader: ReturnType<typeof createDirectPreviewLoader>} | null>(null);
  const snapshotRef = useRef(snapshot);
  const activeToken = session?.token;
  const bundle = session?.bundle;
  useEffect(() => {
    if (!scope || !activeToken) { snapshotRef.current = null; setSnapshot(null); return; }
    const ids: string[] = JSON.parse(idsKey);
    const previous = snapshotRef.current;
    const authorized = new Set(ids);
    const retained = previous?.scope === scope
      ? new Map([...previous.values].filter(([id, value]) => authorized.has(id) && value.status !== "unavailable" &&
          (value.status !== "ready" || !isMessageExpired(value.message))))
      : new Map<string, DirectPreview>();
    const publish = (values: ReadonlyMap<string, DirectPreview>) => {
      if (sessionScope(sessionRef.current) !== scope) return;
      const next = { scope, idsKey, values };
      snapshotRef.current = next;
      setSnapshot(next);
    };
    const loader = createDirectPreviewLoader({
      channelIds: ids,
      initialSnapshots: retained,
      async load(channelId, signal) {
        if (signal.aborted || sessionScope(sessionRef.current) !== scope) return { status: "unavailable" };
        try {
          const response = await apiFetch(`/api/messages?channel_id=${encodeURIComponent(channelId)}&before_seq=0&limit=1`, { signal }, activeToken);
          const current = sessionRef.current;
          if (signal.aborted || !current || sessionScope(current) !== scope) return { status: "unavailable" };
          return decodeDirectPreviewResponse(response, channelId, raw => decodeWireMessage(raw, current.bundle));
        } catch (error) {
          const status = (error as { status?: number } | null)?.status;
          return { status: status === 401 || status === 403 || status === 404 ? "denied" : "unavailable" };
        }
      },
      onChange: publish,
    });
    loaderRef.current = {scope, idsKey, loader};
    publish(retained);
    loader.start();
    // Timers can be throttled while a tab or native WebView is backgrounded.
    document.addEventListener("visibilitychange", loader.expire);
    window.addEventListener("focus", loader.expire);
    return () => {
      document.removeEventListener("visibilitychange", loader.expire);
      window.removeEventListener("focus", loader.expire);
      loader.close();
      if (loaderRef.current?.loader === loader) loaderRef.current = null;
    };
  }, [scope, idsKey, activeToken, bundle, wsConnected, apiFetch, decodeWireMessage, sessionRef]);
  const invalidateDirectPreview = useCallback((event: PreviewInvalidation) => {
    const current = loaderRef.current;
    if (current && current.scope === scope && current.idsKey === idsKey && sessionScope(sessionRef.current) === scope) {
      current.loader.invalidate(event);
    }
  }, [scope, idsKey, sessionRef]);
  const beginDirectPreviewHistory = useCallback((channelId: string) => {
    const current = loaderRef.current;
    if (current && current.scope === scope && current.idsKey === idsKey && sessionScope(sessionRef.current) === scope) {
      const commit = current.loader.beginHistory(channelId);
      return (result: DirectPreview) => {
        if (loaderRef.current === current && sessionScope(sessionRef.current) === scope) commit(result);
      };
    }
    return (_result: DirectPreview) => {};
  }, [scope, idsKey, sessionRef]);
  const values = useMemo(() => {
    if (!snapshot || snapshot.scope !== scope) return EMPTY;
    if (snapshot.idsKey === idsKey) return snapshot.values;
    const ids = new Set<string>(JSON.parse(idsKey));
    return new Map([...snapshot.values].filter(([id]) => ids.has(id)));
  }, [snapshot, scope, idsKey]);
  return { directMessagePreviews: values, invalidateDirectPreview, beginDirectPreviewHistory };
}
