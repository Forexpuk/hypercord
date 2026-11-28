import { decryptAeadBytes, encryptAeadBytes } from "./crypto";

export const MAX_P2P_FILE_BYTES = 256 * 1024 * 1024;
export const MAX_P2P_CHUNK_BYTES = 48 * 1024;
export const P2P_CONTROL_TYPES = [
  "file.meta",
  "file.accept",
  "file.reject",
  "file.done",
  "file.complete",
  "file.cancel",
] as const;
export type P2PControlType = (typeof P2P_CONTROL_TYPES)[number];
const P2P_CONTROL_TYPE_SET = new Set<string>(P2P_CONTROL_TYPES);

export function isKnownP2PControlType(value: unknown): value is P2PControlType {
  return typeof value === "string" && P2P_CONTROL_TYPE_SET.has(value);
}

export function isValidP2PCompletionAck(
  message: unknown,
  transferId: string,
  expectedSize: number,
): boolean {
  if (!message || typeof message !== "object" || Array.isArray(message))
    return false;
  const data = message as Record<string, unknown>;
  return (
    data.type === "file.complete" &&
    data.id === transferId &&
    data.ok === true &&
    Number.isSafeInteger(data.size) &&
    data.size === expectedSize
  );
}

export const P2P_CHUNK_HEADER_BYTES = 8;
export const P2P_AEAD_NONCE_BYTES = 24;
export const P2P_AEAD_TAG_BYTES = 16;
export const P2P_ENCRYPTED_CHUNK_OVERHEAD =
  P2P_CHUNK_HEADER_BYTES + P2P_AEAD_NONCE_BYTES + P2P_AEAD_TAG_BYTES;
export const MAX_P2P_CONTROL_MESSAGE_BYTES = 4096;
export const MAX_P2P_QUEUED_MESSAGES = 256;
export const MAX_P2P_SEEN_TRANSFER_IDS = 4096;
export const MAX_P2P_INCOMING_OFFERS_PER_WINDOW = 8;
export const P2P_INCOMING_OFFER_WINDOW_MS = 60_000;

export function isValidP2PTransferId(
  transferId: unknown,
): transferId is string {
  return (
    typeof transferId === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(transferId)
  );
}

/** Enforces one active incoming OR outgoing transfer across a peer session. */
export class P2PTransferSlot {
  private activeId: string | null = null;

  get activeTransferId(): string | null {
    return this.activeId;
  }

  reserve(transferId: string): boolean {
    if (!isValidP2PTransferId(transferId) || this.activeId !== null)
      return false;
    this.activeId = transferId;
    return true;
  }

  release(transferId: string): boolean {
    if (this.activeId !== transferId) return false;
    this.activeId = null;
    return true;
  }
}

/** Limits consent prompts from an authenticated but potentially hostile peer. */
export class P2PIncomingOfferRateLimiter {
  private readonly recentOffers: number[] = [];

  constructor(
    private readonly maxOffers = MAX_P2P_INCOMING_OFFERS_PER_WINDOW,
    private readonly windowMs = P2P_INCOMING_OFFER_WINDOW_MS,
  ) {
    if (
      !Number.isSafeInteger(maxOffers) ||
      maxOffers < 1 ||
      !Number.isSafeInteger(windowMs) ||
      windowMs < 1
    ) {
      throw new Error(
        "P2P offer rate-limit settings must be positive safe integers.",
      );
    }
  }

  allow(nowMs: number): boolean {
    if (!Number.isFinite(nowMs) || nowMs < 0) return false;
    const last = this.recentOffers[this.recentOffers.length - 1];
    if (last !== undefined && nowMs < last) return false;
    while (
      this.recentOffers.length > 0 &&
      nowMs - this.recentOffers[0] >= this.windowMs
    ) {
      this.recentOffers.shift();
    }
    if (this.recentOffers.length >= this.maxOffers) return false;
    this.recentOffers.push(nowMs);
    return true;
  }
}

export class P2PTransferReplayGuard {
  private readonly seen = new Set<string>();

  constructor(private readonly maxEntries = MAX_P2P_SEEN_TRANSFER_IDS) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new Error(
        "P2P replay-cache capacity must be a positive safe integer.",
      );
    }
  }

  get isFull(): boolean {
    return this.seen.size >= this.maxEntries;
  }

  has(transferId: string): boolean {
    return this.seen.has(transferId);
  }

  /** Starts a new replay domain after the room key changes. */
  resetForNewRoomKey(): void {
    this.seen.clear();
  }

  remember(transferId: string): boolean {
    if (
      !isValidP2PTransferId(transferId) ||
      this.seen.has(transferId) ||
      this.isFull
    )
      return false;
    this.seen.add(transferId);
    return true;
  }
}

export type P2PFileMetadata = {
  id: string;
  name: string;
  size: number;
  mime: string;
  version: 2;
  keyEpoch: number;
};

export type P2PReceivedFile = {
  id: string;
  name: string;
  size: number;
  url: string;
};

export const MAX_P2P_RETAINED_DOWNLOADS = 10;
export const MAX_P2P_RETAINED_DOWNLOAD_BYTES = MAX_P2P_FILE_BYTES;

export type P2PRoomKeySnapshot = { epoch: number; key: Uint8Array };

export function hasP2PRoomKeyChanged(
  previous: P2PRoomKeySnapshot | null,
  next: P2PRoomKeySnapshot | null,
): boolean {
  if (previous === null) return false;
  if (
    next === null ||
    previous.epoch !== next.epoch ||
    previous.key.byteLength !== next.key.byteLength
  ) {
    return true;
  }
  let difference = 0;
  for (let index = 0; index < previous.key.byteLength; index++) {
    difference |= previous.key[index] ^ next.key[index];
  }
  return difference !== 0;
}

export function retainP2PReceivedFiles(
  existing: readonly P2PReceivedFile[],
  incoming: P2PReceivedFile,
  maxEntries = MAX_P2P_RETAINED_DOWNLOADS,
): P2PReceivedFile[] {
  if (
    !isValidP2PTransferId(incoming.id) ||
    !Number.isSafeInteger(incoming.size) ||
    incoming.size < 0 ||
    typeof incoming.name !== "string" ||
    typeof incoming.url !== "string"
  ) {
    throw new Error("Invalid completed P2P download record.");
  }
  if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
    throw new Error(
      "P2P download retention capacity must be a positive safe integer.",
    );
  }
  if (incoming.size > MAX_P2P_RETAINED_DOWNLOAD_BYTES) {
    throw new Error(
      "Completed P2P download exceeds the retained-download memory budget.",
    );
  }
  const retained = [incoming];
  let totalBytes = incoming.size;
  for (const file of existing) {
    if (file.id === incoming.id || retained.length >= maxEntries) continue;
    if (
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      totalBytes + file.size > MAX_P2P_RETAINED_DOWNLOAD_BYTES
    )
      continue;
    retained.push(file);
    totalBytes += file.size;
  }
  return retained;
}

export function sanitizeP2PFilename(filename: string): string {
  const leaf = filename.replace(/\\/g, "/").split("/").at(-1) ?? "";
  let safe = leaf
    .replace(
      /[\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/g,
      "_",
    )
    .trim()
    .replace(/[ .]+$/g, "");
  if (!safe || safe === "." || safe === "..") return "download.bin";
  const stem = safe
    .split(".", 1)[0]
    .replace(/[ .]+$/g, "")
    .toUpperCase();
  if (
    ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$"].includes(
      stem,
    ) ||
    /^(COM|LPT)[1-9¹²³]$/.test(stem)
  ) {
    safe = `_${safe}`;
  }
  let bounded = "";
  for (const character of safe) {
    if (bounded.length + character.length > 240) break;
    bounded += character;
  }
  const trimmedBounded = bounded.replace(/[ .]+$/g, "");
  return trimmedBounded || "download.bin";
}

export function parseP2PFileMetadata(value: unknown): P2PFileMetadata | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (data.type !== "file.meta") return null;
  if (!isValidP2PTransferId(data.id)) return null;
  if (
    typeof data.name !== "string" ||
    data.name.length === 0 ||
    data.name.length > 1024
  )
    return null;
  if (
    !Number.isSafeInteger(data.size) ||
    (data.size as number) < 0 ||
    (data.size as number) > MAX_P2P_FILE_BYTES
  )
    return null;
  const mime = data.mime === undefined ? "application/octet-stream" : data.mime;
  if (
    typeof mime !== "string" ||
    mime.length > 255 ||
    /[\x00-\x1f\x7f]/.test(mime)
  )
    return null;
  if (data.version !== 2) return null;
  if (!Number.isSafeInteger(data.key_epoch) || (data.key_epoch as number) < 1)
    return null;
  const name = sanitizeP2PFilename(data.name);
  if (!name) return null;
  return {
    id: data.id,
    name,
    size: data.size as number,
    mime: mime || "application/octet-stream",
    version: 2,
    keyEpoch: data.key_epoch as number,
  };
}

export function isP2PControlMessageWithinLimits(byteLength: number): boolean {
  return (
    Number.isSafeInteger(byteLength) &&
    byteLength >= 0 &&
    byteLength <= MAX_P2P_CONTROL_MESSAGE_BYTES
  );
}

export function isP2PChunkWithinLimits(
  expected: number,
  received: number,
  chunkBytes: number,
): boolean {
  if (
    !Number.isSafeInteger(expected) ||
    expected <= 0 ||
    expected > MAX_P2P_FILE_BYTES ||
    !Number.isSafeInteger(received) ||
    received < 0 ||
    received >= expected ||
    received % MAX_P2P_CHUNK_BYTES !== 0 ||
    !Number.isSafeInteger(chunkBytes) ||
    chunkBytes < 1 ||
    chunkBytes > MAX_P2P_CHUNK_BYTES
  ) {
    return false;
  }
  return chunkBytes === Math.min(MAX_P2P_CHUNK_BYTES, expected - received);
}

export function isP2PTransferComplete(
  expected: number,
  received: number,
): boolean {
  return (
    Number.isSafeInteger(expected) &&
    expected >= 0 &&
    expected <= MAX_P2P_FILE_BYTES &&
    Number.isSafeInteger(received) &&
    received === expected
  );
}

export function encodeP2PChunk(
  fileKey: Uint8Array,
  transferId: string,
  offset: number,
  plain: Uint8Array,
): Uint8Array {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= MAX_P2P_FILE_BYTES ||
    offset % MAX_P2P_CHUNK_BYTES !== 0 ||
    !Number.isSafeInteger(plain.byteLength) ||
    plain.byteLength < 1 ||
    plain.byteLength > MAX_P2P_CHUNK_BYTES ||
    offset + plain.byteLength > MAX_P2P_FILE_BYTES
  ) {
    throw new Error("Invalid P2P chunk bounds.");
  }
  if (!isValidP2PTransferId(transferId))
    throw new Error("Invalid P2P transfer id.");
  const aad = new TextEncoder().encode(`p2p|${transferId}|${offset}`);
  const encrypted = encryptAeadBytes(fileKey, plain, aad);
  const packet = new Uint8Array(P2P_CHUNK_HEADER_BYTES + encrypted.byteLength);
  const view = new DataView(packet.buffer);
  view.setUint32(0, Math.floor(offset / 0x100000000), false);
  view.setUint32(4, offset >>> 0, false);
  packet.set(encrypted, P2P_CHUNK_HEADER_BYTES);
  return packet;
}

export function decodeP2PChunk(
  fileKey: Uint8Array,
  transferId: string,
  packet: Uint8Array,
  expectedOffset: number,
  expectedSize: number,
): Uint8Array {
  if (
    packet.byteLength < P2P_ENCRYPTED_CHUNK_OVERHEAD + 1 ||
    packet.byteLength > P2P_ENCRYPTED_CHUNK_OVERHEAD + MAX_P2P_CHUNK_BYTES
  ) {
    throw new Error("Invalid encrypted P2P chunk size.");
  }
  const view = new DataView(
    packet.buffer,
    packet.byteOffset,
    packet.byteLength,
  );
  const high = view.getUint32(0, false);
  const low = view.getUint32(4, false);
  const offset = high * 0x100000000 + low;
  if (
    !Number.isSafeInteger(offset) ||
    offset !== expectedOffset ||
    !Number.isSafeInteger(expectedSize) ||
    expectedSize < 0 ||
    expectedSize > MAX_P2P_FILE_BYTES ||
    !Number.isSafeInteger(expectedOffset) ||
    expectedOffset < 0 ||
    expectedOffset >= expectedSize ||
    expectedOffset % MAX_P2P_CHUNK_BYTES !== 0
  ) {
    throw new Error("Unexpected P2P chunk offset.");
  }
  if (!isValidP2PTransferId(transferId))
    throw new Error("Invalid P2P transfer id.");
  const plain = decryptAeadBytes(
    fileKey,
    packet.subarray(P2P_CHUNK_HEADER_BYTES),
    new TextEncoder().encode(`p2p|${transferId}|${offset}`),
  );
  const expectedPlaintextLength = Math.min(
    MAX_P2P_CHUNK_BYTES,
    expectedSize - expectedOffset,
  );
  if (plain.byteLength !== expectedPlaintextLength) {
    plain.fill(0);
    throw new Error("P2P chunk exceeds declared transfer size.");
  }
  return plain;
}
