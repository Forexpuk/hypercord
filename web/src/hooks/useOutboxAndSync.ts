"use client";

import { useCallback, useRef } from "react";
import type { ChatMessage } from "@/lib/chat-types";
import type { OutboxItem, SessionData } from "@/lib/app-types";
import { b64uDecode, decryptMessage, encryptMessage } from "@/lib/crypto";
import { upsertOrderedChatMessage } from "@/lib/chat-message-order";
import { filterOutboxForSession } from "@/lib/session-cleanup";

const OUTBOX_ACK_TIMEOUT_MS = 15000;

function sanitizeOutboxItems(value: unknown): OutboxItem[] {
  if (!Array.isArray(value)) return [];
  const safe: OutboxItem[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    if (
      typeof item.message_id !== "string" || !item.message_id ||
      typeof item.channel_id !== "string" || !item.channel_id ||
      !Number.isSafeInteger(item.key_epoch) || Number(item.key_epoch) < 1 ||
      typeof item.ciphertext !== "string" || !item.ciphertext ||
      typeof item.nonce !== "string" || !item.nonce ||
      typeof item.silent !== "boolean" ||
      typeof item.created_at !== "number" || !Number.isFinite(item.created_at) ||
      typeof item.sender_user_id !== "string" || !item.sender_user_id ||
      typeof item.sender_device_id !== "string"
    ) continue;
    safe.push({
      message_id: item.message_id,
      channel_id: item.channel_id,
      key_epoch: Number(item.key_epoch),
      ciphertext: item.ciphertext,
      nonce: item.nonce,
      silent: item.silent,
      created_at: item.created_at,
      sender_user_id: item.sender_user_id,
      sender_device_id: item.sender_device_id,
    });
  }
  return safe;
}

export interface UseOutboxAndSyncParams {
  wsRef: React.MutableRefObject<WebSocket | null>;
  forceReconnectRef: React.MutableRefObject<(() => void) | null>;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  sessionRef: React.MutableRefObject<SessionData | null>;
}

/**
 * Manages persisted encrypted outbox queue, ACK delivery timers, and retries.
 *
 * Fixes false "failed" status (Kanban 198899c6):
 * - Always clears ACK timer & removes from outbox on ACK, even when seq is 0 or arrives
 *   before React commits the optimistic message state.
 * - Tracks deliveredIdsRef so a late timeout or stale outbox entry can never flip an
 *   already-persisted message back to "failed".
 * - Reconciles outbox against server-loaded / synced messages via reconcileDeliveredMessages.
 */
export function useOutboxAndSync({
  wsRef,
  forceReconnectRef,
  setMessages,
  sessionRef,
}: UseOutboxAndSyncParams) {
  const outboxRef = useRef<OutboxItem[]>([]);
  const ackTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const deliveredIdsRef = useRef<Set<string>>(new Set());

  const persistOutbox = useCallback((items: OutboxItem[]) => {
    const safeItems = sanitizeOutboxItems(items);
    outboxRef.current = safeItems;
    try {
      localStorage.setItem("hc_outbox_v1", JSON.stringify(safeItems));
    } catch {}
  }, []);

  const clearOutbox = useCallback(() => {
    for (const timer of Object.values(ackTimersRef.current)) {
      clearTimeout(timer);
    }
    ackTimersRef.current = {};
    outboxRef.current = [];
    deliveredIdsRef.current.clear();
  }, []);

  const markMessageDelivered = useCallback(
    (msgId: string, seq?: number) => {
      if (!msgId) return;
      deliveredIdsRef.current.add(msgId);
      if (deliveredIdsRef.current.size > 500) {
        const first = deliveredIdsRef.current.values().next().value;
        if (first) deliveredIdsRef.current.delete(first);
      }
      if (ackTimersRef.current[msgId]) {
        clearTimeout(ackTimersRef.current[msgId]);
        delete ackTimersRef.current[msgId];
      }
      const nextOutbox = outboxRef.current.filter((it) => it.message_id !== msgId);
      if (nextOutbox.length !== outboxRef.current.length) {
        persistOutbox(nextOutbox);
      }
      setMessages((prev) => {
        const message = prev.find((item) => item.message_id === msgId);
        if (!message) return prev;
        const resolvedSeq = seq && seq > 0 ? seq : message.seq;
        if (resolvedSeq && resolvedSeq > 0) {
          return upsertOrderedChatMessage(prev, {
            ...message,
            seq: resolvedSeq,
            delivery_status: "sent",
          });
        }
        return prev.map((item) =>
          item.message_id === msgId ? { ...item, delivery_status: "sent" } : item,
        );
      });
    },
    [persistOutbox, setMessages],
  );

  const reconcileDeliveredMessages = useCallback(
    (persisted: Array<{ message_id: string; seq?: number }>) => {
      if (!persisted || persisted.length === 0) return;
      const deliveredMap = new Map<string, number>();
      for (const m of persisted) {
        if (m.message_id) {
          deliveredMap.set(m.message_id, m.seq ?? 0);
          deliveredIdsRef.current.add(m.message_id);
          if (ackTimersRef.current[m.message_id]) {
            clearTimeout(ackTimersRef.current[m.message_id]);
            delete ackTimersRef.current[m.message_id];
          }
        }
      }
      const nextOutbox = outboxRef.current.filter((it) => !deliveredMap.has(it.message_id));
      if (nextOutbox.length !== outboxRef.current.length) {
        persistOutbox(nextOutbox);
      }
      setMessages((prev) => {
        let changed = false;
        const next = prev.map((m) => {
          const serverSeq = deliveredMap.get(m.message_id);
          if (serverSeq === undefined) return m;
          if (m.delivery_status !== "sent" || (serverSeq > 0 && m.seq !== serverSeq)) {
            changed = true;
            return {
              ...m,
              seq: serverSeq > 0 ? serverSeq : m.seq,
              delivery_status: "sent" as const,
            };
          }
          return m;
        });
        return changed ? next : prev;
      });
    },
    [persistOutbox, setMessages],
  );

  const markMessageFailed = useCallback(
    (msgId: string) => {
      if (deliveredIdsRef.current.has(msgId)) return;
      if (ackTimersRef.current[msgId]) {
        clearTimeout(ackTimersRef.current[msgId]);
        delete ackTimersRef.current[msgId];
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.message_id === msgId && m.delivery_status !== "sent"
            ? { ...m, delivery_status: "failed" }
            : m,
        ),
      );
    },
    [setMessages],
  );

  const rebaseOutboxMessage = useCallback(
    (msgId: string): OutboxItem | null => {
      const activeSession = sessionRef.current;
      const item = outboxRef.current.find((entry) => entry.message_id === msgId);
      if (
        !activeSession || !item ||
        activeSession.userId !== item.sender_user_id ||
        activeSession.deviceId !== item.sender_device_id
      ) return null;

      const latestEpoch = Object.keys(activeSession.bundle.room_keys)
        .map(Number)
        .filter((epoch) => Number.isSafeInteger(epoch) && epoch > 0)
        .reduce((latest, epoch) => Math.max(latest, epoch), 0);
      if (latestEpoch <= item.key_epoch) return null;

      const previousKey = activeSession.bundle.room_keys[String(item.key_epoch)];
      const latestKey = activeSession.bundle.room_keys[String(latestEpoch)];
      if (!previousKey || !latestKey) return null;

      try {
        const body = decryptMessage(
          b64uDecode(previousKey),
          item.message_id,
          item.sender_device_id,
          item.key_epoch,
          item.ciphertext,
          item.nonce,
        );
        const encrypted = encryptMessage(
          b64uDecode(latestKey),
          item.message_id,
          item.sender_device_id,
          latestEpoch,
          body,
        );
        const rebased: OutboxItem = {
          ...item,
          key_epoch: latestEpoch,
          ciphertext: encrypted.ciphertext,
          nonce: encrypted.nonce,
        };
        persistOutbox(outboxRef.current.map((entry) => entry.message_id === msgId ? rebased : entry));
        setMessages((prev) => prev.map((message) => message.message_id === msgId
          ? {
              ...message,
              key_epoch: latestEpoch,
              ...(typeof body.text === "string" ? { text: body.text } : {}),
              delivery_status: "failed",
            }
          : message));
        return rebased;
      } catch {
        return null;
      }
    },
    [persistOutbox, sessionRef, setMessages],
  );

  const sendOutboxItemOverWs = useCallback(
    (ws: WebSocket | null, item: OutboxItem) => {
      const activeSession = sessionRef.current;
      if (
        !activeSession ||
        activeSession.userId !== item.sender_user_id ||
        activeSession.deviceId !== item.sender_device_id
      ) {
        if (ackTimersRef.current[item.message_id]) {
          clearTimeout(ackTimersRef.current[item.message_id]);
          delete ackTimersRef.current[item.message_id];
        }
        const cleaned = outboxRef.current.filter((it) => it.message_id !== item.message_id);
        if (cleaned.length !== outboxRef.current.length) persistOutbox(cleaned);
        return;
      }
      if (deliveredIdsRef.current.has(item.message_id)) {
        const cleaned = outboxRef.current.filter((it) => it.message_id !== item.message_id);
        if (cleaned.length !== outboxRef.current.length) persistOutbox(cleaned);
        return;
      }
      if (ackTimersRef.current[item.message_id]) {
        clearTimeout(ackTimersRef.current[item.message_id]);
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.message_id === item.message_id && m.delivery_status !== "sent"
            ? { ...m, delivery_status: "sending" }
            : m,
        ),
      );
      ackTimersRef.current[item.message_id] = setTimeout(() => {
        delete ackTimersRef.current[item.message_id];
        if (deliveredIdsRef.current.has(item.message_id)) return;
        if (outboxRef.current.some((x) => x.message_id === item.message_id)) {
          setMessages((prev) =>
            prev.map((m) =>
              m.message_id === item.message_id && m.delivery_status === "sending" && (!m.seq || m.seq <= 0)
                ? { ...m, delivery_status: "failed" }
                : m,
            ),
          );
        }
      }, OUTBOX_ACK_TIMEOUT_MS);
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(
            JSON.stringify({
              t: "msg.send",
              id: item.message_id,
              ts: Math.floor(Date.now() / 1000),
              payload: {
                message_id: item.message_id,
                channel_id: item.channel_id,
                key_epoch: item.key_epoch,
                ciphertext: item.ciphertext,
                nonce: item.nonce,
                silent: item.silent,
              },
            }),
          );
        } catch {
          // Leave in outbox; timer or reconnect will handle retry
        }
      }
    },
    [persistOutbox, sessionRef, setMessages],
  );

  const flushOutbox = useCallback(
    (ws: WebSocket | null) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      for (const item of outboxRef.current) {
        sendOutboxItemOverWs(ws, item);
      }
    },
    [sendOutboxItemOverWs],
  );

  const retryOutboxMessage = useCallback(
    (msgId: string) => {
      if (deliveredIdsRef.current.has(msgId)) return;
      const item = outboxRef.current.find((x) => x.message_id === msgId);
      if (!item) return;
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        forceReconnectRef.current?.();
      }
      sendOutboxItemOverWs(ws, item);
    },
    [forceReconnectRef, sendOutboxItemOverWs, wsRef],
  );

  const deleteOutboxMessage = useCallback(
    (msgId: string) => {
      if (ackTimersRef.current[msgId]) {
        clearTimeout(ackTimersRef.current[msgId]);
        delete ackTimersRef.current[msgId];
      }
      persistOutbox(outboxRef.current.filter((x) => x.message_id !== msgId));
      setMessages((prev) => prev.filter((m) => m.message_id !== msgId));
    },
    [persistOutbox, setMessages],
  );

  const restoreOutboxForUser = useCallback(
    (userId: string, deviceId: string) => {
      const activeSession = sessionRef.current;
      if (
        !activeSession ||
        activeSession.userId !== userId ||
        activeSession.deviceId !== deviceId
      ) {
        return;
      }
      try {
        const raw = localStorage.getItem("hc_outbox_v1");
        if (!raw) return;
        const parsed = JSON.parse(raw);
        const filtered = filterOutboxForSession(
          sanitizeOutboxItems(parsed),
          userId,
          deviceId,
        );
        persistOutbox(filtered);
        if (filtered.length > 0) {
          setMessages((prev) => {
            const existing = new Set(prev.map((m) => m.message_id));
            const restored: ChatMessage[] = [];
            for (const item of filtered) {
              if (existing.has(item.message_id) || deliveredIdsRef.current.has(item.message_id)) continue;
              let text = "[Encrypted pending message]";
              let replyTo: string | undefined;
              const roomKeyB64 = activeSession.bundle.room_keys[String(item.key_epoch)];
              if (roomKeyB64) {
                try {
                  const body = decryptMessage(
                    b64uDecode(roomKeyB64),
                    item.message_id,
                    item.sender_device_id,
                    item.key_epoch,
                    item.ciphertext,
                    item.nonce,
                  );
                  text = String(body.text || "");
                  if (typeof body.reply_to === "string") replyTo = body.reply_to;
                } catch {
                  // Keep the ciphertext queued; never fall back to persisted plaintext.
                }
              }
              restored.push({
                seq: 0,
                message_id: item.message_id,
                channel_id: item.channel_id,
                sender_user_id: item.sender_user_id,
                sender_device_id: item.sender_device_id || "",
                key_epoch: item.key_epoch,
                created_at: item.created_at,
                text,
                reply_to: replyTo,
                delivery_status: "failed",
              });
            }
            return restored.length > 0 ? [...prev, ...restored] : prev;
          });
        }
      } catch {
        persistOutbox([]);
      }
    },
    [persistOutbox, setMessages, sessionRef],
  );

  return {
    outboxRef,
    ackTimersRef,
    deliveredIdsRef,
    persistOutbox,
    clearOutbox,
    markMessageDelivered,
    reconcileDeliveredMessages,
    markMessageFailed,
    rebaseOutboxMessage,
    sendOutboxItemOverWs,
    flushOutbox,
    retryOutboxMessage,
    deleteOutboxMessage,
    restoreOutboxForUser,
  };
}
