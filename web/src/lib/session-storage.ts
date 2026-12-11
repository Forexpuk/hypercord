/**
 * Browser sessions must not persist bearer tokens, decrypted key bundles, or
 * bundle-unwrapping KEKs. The active session is held only in application
 * memory; a full page reload requires authentication again.
 */
export function retirePersistedWebSession(storage: Pick<Storage, "getItem" | "removeItem">): string | null {
  let token: string | null = null;
  try {
    const raw = storage.getItem("hc_web_session");
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && "token" in parsed && typeof parsed.token === "string") {
        token = parsed.token;
      }
    }
  } catch {
    // Corrupt legacy session data is discarded, never restored.
  } finally {
    try {
      storage.removeItem("hc_web_session");
    } catch {
      // Storage can be unavailable in hardened/private browser contexts.
    }
  }
  return token;
}

export function clearPersistedWebSession(storage: Pick<Storage, "removeItem">): void {
  try {
    storage.removeItem("hc_web_session");
  } catch {
    // Storage can be unavailable in hardened/private browser contexts.
  }
}


/** Remove legacy plaintext drafts/history and strip plaintext fields from the
 * persisted outbox while preserving its already-encrypted message payloads. */
export function sanitizeLegacyChatStorage(
  storage: Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">,
): void {
  try {
    const remove: string[] = [];
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key === "hc_sent_history" || (key && key.startsWith("hc_draft_"))) remove.push(key);
    }
    for (const key of remove) storage.removeItem(key);
  } catch {}

  try {
    const raw = storage.getItem("hc_outbox_v1");
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      storage.removeItem("hc_outbox_v1");
      return;
    }
    const safe = parsed.flatMap((value) => {
      if (!value || typeof value !== "object") return [];
      const item = value as Record<string, unknown>;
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
      ) return [];
      return [{
        message_id: item.message_id,
        channel_id: item.channel_id,
        key_epoch: Number(item.key_epoch),
        ciphertext: item.ciphertext,
        nonce: item.nonce,
        silent: item.silent,
        created_at: item.created_at,
        sender_user_id: item.sender_user_id,
        sender_device_id: item.sender_device_id,
      }];
    });
    if (safe.length > 0) storage.setItem("hc_outbox_v1", JSON.stringify(safe));
    else storage.removeItem("hc_outbox_v1");
  } catch {
    try {
      storage.removeItem("hc_outbox_v1");
    } catch {}
  }
}

export function persistTabDeviceId(storage: Pick<Storage, "setItem">, deviceId?: string): void {
  if (!deviceId) return;
  try {
    storage.setItem("hc_tab_device_id", deviceId);
  } catch {
    // The tab device ID is a convenience, not a security credential.
  }
}
