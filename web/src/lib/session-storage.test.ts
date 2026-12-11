import { describe, expect, it } from "vitest";
import { clearPersistedWebSession, persistTabDeviceId, retirePersistedWebSession, sanitizeLegacyChatStorage } from "./session-storage";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    get: (key: string) => values.get(key),
    has: (key: string) => values.has(key),
    get length() { return values.size; },
    key: (index: number) => Array.from(values.keys())[index] ?? null,
  };
}

describe("web session persistence policy", () => {
  it("extracts only a legacy token for revocation and deletes the persisted secret bundle", () => {
    const storage = memoryStorage({
      hc_web_session: JSON.stringify({
        token: "legacy-bearer-token",
        bundle: { identity_seed: "private-seed", mlkem_seed: "private-pqc-seed" },
        kekB64: "plaintext-kek",
      }),
    });

    expect(retirePersistedWebSession(storage)).toBe("legacy-bearer-token");
    expect(storage.has("hc_web_session")).toBe(false);
  });

  it("discards malformed legacy data without attempting to restore it", () => {
    const storage = memoryStorage({ hc_web_session: "{broken" });
    expect(retirePersistedWebSession(storage)).toBeNull();
    expect(storage.has("hc_web_session")).toBe(false);
  });

  it("removes plaintext drafts/history and keeps only encrypted outbox fields", () => {
    const storage = memoryStorage({
      "hc_sent_history": JSON.stringify(["plaintext sent message"]),
      "hc_draft_channel-1": "plaintext draft",
      "hc_outbox_v1": JSON.stringify([{
        message_id: "m1",
        channel_id: "c1",
        key_epoch: 3,
        ciphertext: "encrypted-payload",
        nonce: "encrypted-nonce",
        silent: false,
        text: "plaintext queued message",
        reply_to: "m0",
        created_at: 123,
        sender_user_id: "u1",
        sender_device_id: "d1",
      }]),
    });

    sanitizeLegacyChatStorage(storage);

    expect(storage.has("hc_sent_history")).toBe(false);
    expect(storage.has("hc_draft_channel-1")).toBe(false);
    const outbox = JSON.parse(storage.get("hc_outbox_v1") || "[]");
    expect(outbox).toHaveLength(1);
    expect(outbox[0].ciphertext).toBe("encrypted-payload");
    expect(outbox[0]).not.toHaveProperty("text");
    expect(outbox[0]).not.toHaveProperty("reply_to");
  });

  it("clears any persisted session and stores only a non-secret tab device ID", () => {
    const local = memoryStorage({ hc_web_session: "old-session" });
    const tab = memoryStorage();
    clearPersistedWebSession(local);
    persistTabDeviceId(tab, "tab-device-id");

    expect(local.has("hc_web_session")).toBe(false);
    expect(tab.get("hc_tab_device_id")).toBe("tab-device-id");
    expect(tab.has("hc_web_session")).toBe(false);
  });
});
