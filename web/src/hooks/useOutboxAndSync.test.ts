import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useRef: (current: unknown) => ({ current }),
}));

import { useOutboxAndSync } from "./useOutboxAndSync";
import type { ChatMessage } from "@/lib/chat-types";
import type { OutboxItem, SessionData } from "@/lib/app-types";
import { b64uEncode, decryptMessage, encryptMessage } from "@/lib/crypto";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial));
  return {
    get length() {
      return values.size;
    },
    clear() {
      values.clear();
    },
    getItem(key: string) {
      return values.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(values.keys())[index] ?? null;
    },
    removeItem(key: string) {
      values.delete(key);
    },
    setItem(key: string, value: string) {
      values.set(key, value);
    },
  };
}

function createOutboxHarness(userId = "u1", deviceId = "d1") {
  let messages: ChatMessage[] = [];
  const setMessages = (update: SetStateAction<ChatMessage[]>) => {
    messages = typeof update === "function" ? update(messages) : update;
  };
  const sessionRef = {
    current: {
      userId,
      deviceId,
      bundle: { room_keys: {} },
    } as unknown as SessionData | null,
  } as MutableRefObject<SessionData | null>;
  const outbox = useOutboxAndSync({
    wsRef: { current: null } as MutableRefObject<WebSocket | null>,
    forceReconnectRef: { current: null } as MutableRefObject<(() => void) | null>,
    setMessages: setMessages as Dispatch<SetStateAction<ChatMessage[]>>,
    sessionRef,
  });
  return {
    outbox,
    sessionRef,
    get messages() {
      return messages;
    },
  };
}

function pendingItem(overrides: Partial<OutboxItem> = {}): OutboxItem {
  return {
    message_id: "pending-1",
    channel_id: "general",
    key_epoch: 99,
    ciphertext: "opaque-ciphertext",
    nonce: "opaque-nonce",
    silent: false,
    created_at: 1_800_000_000,
    sender_user_id: "u1",
    sender_device_id: "d1",
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useOutboxAndSync session-bound restoration", () => {
  it("retains pending ciphertext when its room-key epoch is not loaded yet", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    const item = pendingItem();
    storage.setItem("hc_outbox_v1", JSON.stringify([item]));
    const harness = createOutboxHarness();

    harness.outbox.restoreOutboxForUser("u1", "d1");

    expect(JSON.parse(storage.getItem("hc_outbox_v1") || "[]")).toEqual([item]);
    expect(harness.messages).toHaveLength(1);
    expect(harness.messages[0]).toMatchObject({
      message_id: item.message_id,
      text: "[Encrypted pending message]",
      delivery_status: "failed",
    });
    expect(harness.messages[0]).not.toHaveProperty("ciphertext");
  });

  it("does not read or mutate persisted outbox for a stale user/device restore request", () => {
    const storage = createMemoryStorage({ hc_outbox_v1: JSON.stringify([pendingItem()]) });
    const getItem = vi.spyOn(storage, "getItem");
    const setItem = vi.spyOn(storage, "setItem");
    vi.stubGlobal("localStorage", storage);
    const harness = createOutboxHarness("u2", "d2");

    harness.outbox.restoreOutboxForUser("u1", "d1");

    expect(getItem).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(harness.messages).toEqual([]);
    expect(storage.getItem("hc_outbox_v1")).toBe(JSON.stringify([pendingItem()]));
  });

  it("re-encrypts a rejected stale-epoch outbox message under the latest synchronized key", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    const oldKey = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const currentKey = Uint8Array.from({ length: 32 }, (_, index) => 255 - index);
    const body = { text: "preserved queued text", reply_to: "root-message", poll: { question: "q", options: ["a", "b"] } };
    const encrypted = encryptMessage(oldKey, "pending-1", "d1", 1, body);
    const item = pendingItem({
      key_epoch: 1,
      ciphertext: encrypted.ciphertext,
      nonce: encrypted.nonce,
    });
    const harness = createOutboxHarness();
    harness.sessionRef.current = {
      token: "session-token",
      userId: "u1",
      username: "user",
      role: "member",
      deviceId: "d1",
      kekB64: b64uEncode(new Uint8Array(32).fill(7)),
      bundleVersion: 2,
      bundleRevision: 2,
      bundleRevisionGeneration: "0123456789abcdef0123456789abcdef",
      bundle: {
        v: 2,
        auth_seed: b64uEncode(new Uint8Array(32).fill(3)),
        identity_seed: b64uEncode(new Uint8Array(32).fill(4)),
        room_keys: { "1": b64uEncode(oldKey), "2": b64uEncode(currentKey) },
      },
    } as SessionData;
    harness.outbox.persistOutbox([item]);
    harness.outbox.restoreOutboxForUser("u1", "d1");

    const rebased = harness.outbox.rebaseOutboxMessage(item.message_id);

    expect(rebased).toMatchObject({
      message_id: item.message_id,
      key_epoch: 2,
      sender_user_id: "u1",
      sender_device_id: "d1",
    });
    expect(rebased?.ciphertext).not.toBe(item.ciphertext);
    expect(rebased?.nonce).not.toBe(item.nonce);
    expect(decryptMessage(
      currentKey,
      item.message_id,
      "d1",
      2,
      rebased!.ciphertext,
      rebased!.nonce,
    )).toEqual(body);
    expect(JSON.parse(storage.getItem("hc_outbox_v1") || "[]")).toEqual([rebased]);
    expect(harness.messages[0]).toMatchObject({
      key_epoch: 2,
      text: body.text,
      delivery_status: "failed",
    });
    expect(decryptMessage(
      oldKey,
      item.message_id,
      "d1",
      1,
      item.ciphertext,
      item.nonce,
    )).toEqual(body);
  });

  it("does not transmit an outbox item owned by another device", () => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    const harness = createOutboxHarness("u1", "d1");
    const send = vi.fn();
    const socket = { readyState: 1, send } as unknown as WebSocket;

    harness.outbox.sendOutboxItemOverWs(socket, pendingItem({ sender_device_id: "d2" }));

    expect(send).not.toHaveBeenCalled();
    expect(harness.messages).toEqual([]);
  });
});
