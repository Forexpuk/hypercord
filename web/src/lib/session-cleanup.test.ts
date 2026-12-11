import { describe, expect, it, vi } from "vitest";
import {
  clearDecryptedImageCache,
  getCachedImageUrl,
  getDecryptedImageCacheSize,
  setCachedImageUrl,
} from "./decrypted-image-cache";
import { clearSessionClientStorage, filterOutboxForSession, filterOutboxForUser } from "./session-cleanup";

function createMemoryStorage(initial: Record<string, string>): Storage {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

describe("session cleanup and decrypted image cache", () => {
  it("revokes and clears all cached object URLs on logout", () => {
    const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    clearDecryptedImageCache();
    setCachedImageUrl("blob-1", "blob:http://localhost/1");
    setCachedImageUrl("blob-2", "blob:http://localhost/2");
    expect(getDecryptedImageCacheSize()).toBe(2);
    expect(getCachedImageUrl("blob-1")).toBe("blob:http://localhost/1");

    revokeSpy.mockClear();
    clearDecryptedImageCache();
    expect(getDecryptedImageCacheSize()).toBe(0);
    expect(revokeSpy).toHaveBeenCalledTimes(2);
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/1");
    expect(revokeSpy).toHaveBeenCalledWith("blob:http://localhost/2");
    revokeSpy.mockRestore();
  });

  it("clears drafts, sent history, outbox, and session keys while preserving device preferences", () => {
    const storage = createMemoryStorage({
      hc_web_session: '{"token":"abc"}',
      hc_sent_history: '["secret"]',
      hc_outbox_v1: '[{"message_id":"1"}]',
      hc_last_channel_id: "general",
      hc_draft_general: "unsent draft",
      hc_scroll_general: '{"atBottom":true}',
      hc_client_settings: '{"echoCancellation":true}',
      hc_sidebar_side: "left",
    });

    clearSessionClientStorage(storage);

    expect(storage.getItem("hc_web_session")).toBeNull();
    expect(storage.getItem("hc_sent_history")).toBeNull();
    expect(storage.getItem("hc_outbox_v1")).toBeNull();
    expect(storage.getItem("hc_last_channel_id")).toBeNull();
    expect(storage.getItem("hc_draft_general")).toBeNull();
    expect(storage.getItem("hc_scroll_general")).toBeNull();
    expect(storage.getItem("hc_client_settings")).toBe('{"echoCancellation":true}');
    expect(storage.getItem("hc_sidebar_side")).toBe("left");
  });

  it("filters loaded outbox items strictly to active user", () => {
    const filtered = filterOutboxForUser(
      [
        { message_id: "m1", sender_user_id: "u1" },
        { message_id: "m2", sender_user_id: "u2" },
        { message_id: "m3" },
      ],
      "u1",
    );
    expect(filtered).toEqual([{ message_id: "m1", sender_user_id: "u1" }]);
    expect(filterOutboxForUser([{ message_id: "m1", sender_user_id: "u1" }], "")).toEqual([]);
  });

  it("binds outbox restoration to active user, device, and available key epoch", () => {
    const items = [
      { message_id: "m-match", sender_user_id: "u1", sender_device_id: "d1", key_epoch: 2 },
      { message_id: "m-sibling-device", sender_user_id: "u1", sender_device_id: "d2", key_epoch: 2 },
      { message_id: "m-other-user", sender_user_id: "u2", sender_device_id: "d1", key_epoch: 2 },
      { message_id: "m-missing-device", sender_user_id: "u1", key_epoch: 2 },
      { message_id: "m-stale-epoch", sender_user_id: "u1", sender_device_id: "d1", key_epoch: 1 },
    ];
    expect(filterOutboxForSession(items, "u1", "d1")).toEqual([
      { message_id: "m-match", sender_user_id: "u1", sender_device_id: "d1", key_epoch: 2 },
      { message_id: "m-stale-epoch", sender_user_id: "u1", sender_device_id: "d1", key_epoch: 1 },
    ]);
    expect(filterOutboxForSession(items, "u1", "d1", { "2": "k2", "3": "" })).toEqual([
      { message_id: "m-match", sender_user_id: "u1", sender_device_id: "d1", key_epoch: 2 },
    ]);
    expect(filterOutboxForSession(items, "u1", "d1", new Set([2]))).toEqual([
      { message_id: "m-match", sender_user_id: "u1", sender_device_id: "d1", key_epoch: 2 },
    ]);
    expect(filterOutboxForSession(items, "", "d1")).toEqual([]);
    expect(filterOutboxForSession(items, "u1", "")).toEqual([]);
  });
});
