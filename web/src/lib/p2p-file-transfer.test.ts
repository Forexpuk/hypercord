import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { describe, expect, it } from "vitest";
import {
  MAX_P2P_CHUNK_BYTES,
  MAX_P2P_FILE_BYTES,
  isP2PChunkWithinLimits,
  isP2PTransferComplete,
  hasP2PRoomKeyChanged,
  encodeP2PChunk,
  decodeP2PChunk,
  parseP2PFileMetadata,
  sanitizeP2PFilename,
  P2PTransferReplayGuard,
  P2PIncomingOfferRateLimiter,
  P2PTransferSlot,
  retainP2PReceivedFiles,
  MAX_P2P_RETAINED_DOWNLOADS,
  MAX_P2P_RETAINED_DOWNLOAD_BYTES,
  isKnownP2PControlType,
  isValidP2PCompletionAck,
  MAX_P2P_CONTROL_MESSAGE_BYTES,
  isP2PControlMessageWithinLimits,
} from "./p2p-file-transfer";

describe("P2P file-transfer input limits", () => {
  it("rejects invalid, non-integral, negative, and oversized file metadata", () => {
    for (const size of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      MAX_P2P_FILE_BYTES + 1,
    ]) {
      expect(
        parseP2PFileMetadata({
          type: "file.meta",
          version: 2,
          key_epoch: 4,
          id: "transfer-1",
          name: "video.mp4",
          size,
          mime: "video/mp4",
        }),
      ).toBeNull();
    }
    expect(parseP2PFileMetadata(null)).toBeNull();
    expect(
      parseP2PFileMetadata({
        kind: "file.meta",
        version: 2,
        key_epoch: 4,
        id: "transfer-1",
        name: "video.mp4",
        size: 42,
      }),
    ).toBeNull();
    expect(
      parseP2PFileMetadata({
        type: "file.meta",
        version: 2,
        id: "transfer-1",
        name: "video.mp4",
        size: 42,
      }),
    ).toBeNull();
    expect(
      parseP2PFileMetadata({
        type: "file.meta",
        version: 2,
        key_epoch: 0,
        id: "transfer-1",
        name: "video.mp4",
        size: 42,
      }),
    ).toBeNull();
    expect(
      parseP2PFileMetadata({
        type: "file.meta",
        version: 2,
        key_epoch: Number.MAX_SAFE_INTEGER + 1,
        id: "transfer-1",
        name: "video.mp4",
        size: 42,
      }),
    ).toBeNull();
    expect(
      parseP2PFileMetadata({
        type: "file.meta",
        version: 2,
        key_epoch: 4,
        id: "transfer-1",
        name: "video.mp4",
        size: 42,
        mime: null,
      }),
    ).toBeNull();
    expect(
      parseP2PFileMetadata({
        type: "file.meta",
        id: "transfer-1",
        name: "video.mp4",
        size: 42,
      }),
    ).toBeNull();
    expect(
      parseP2PFileMetadata({
        type: "file.meta",
        id: "transfer-1",
        name: "video.mp4",
        size: "42",
      }),
    ).toBeNull();
  });

  it("accepts zero-byte and bounded integer file metadata", () => {
    expect(
      parseP2PFileMetadata({
        type: "file.meta",
        version: 2,
        key_epoch: 4,
        id: "transfer-1",
        name: "empty.txt",
        size: 0,
      }),
    ).toEqual({
      id: "transfer-1",
      name: "empty.txt",
      size: 0,
      mime: "application/octet-stream",
      version: 2,
      keyEpoch: 4,
    });
    expect(
      parseP2PFileMetadata({
        type: "file.meta",
        version: 2,
        key_epoch: 4,
        id: "transfer-2",
        name: "video.mp4",
        size: MAX_P2P_FILE_BYTES,
        mime: "video/mp4",
      }),
    ).toEqual({
      id: "transfer-2",
      name: "video.mp4",
      size: MAX_P2P_FILE_BYTES,
      mime: "video/mp4",
      version: 2,
      keyEpoch: 4,
    });
  });

  it("normalizes Unix and Windows path components and reserved filenames", () => {
    expect(sanitizeP2PFilename("../../private/report.txt")).toBe("report.txt");
    expect(sanitizeP2PFilename(String.raw`..\..\private\report.txt`)).toBe(
      "report.txt",
    );
    expect(sanitizeP2PFilename("../.. ")).toBe("download.bin");
    expect(sanitizeP2PFilename("CON.txt")).toBe("_CON.txt");
    expect(sanitizeP2PFilename("a".repeat(239) + ".x")).toBe("a".repeat(239));
    expect(sanitizeP2PFilename("CON .txt")).toBe("_CON .txt");
    expect(sanitizeP2PFilename("CONIN$.txt")).toBe("_CONIN$.txt");
    expect(sanitizeP2PFilename("CONOUT$.txt")).toBe("_CONOUT$.txt");
    expect(sanitizeP2PFilename("CLOCK$.txt")).toBe("_CLOCK$.txt");
    expect(sanitizeP2PFilename("COM¹.txt")).toBe("_COM¹.txt");
    expect(sanitizeP2PFilename("report\u202Egpj.exe")).toBe("report_gpj.exe");
    expect(sanitizeP2PFilename("😀".repeat(200)).length).toBe(240);
  });

  it("bounds individual chunks and prevents a transfer from exceeding its declared size", () => {
    expect(MAX_P2P_CHUNK_BYTES).toBe(48 * 1024);
    expect(isP2PChunkWithinLimits(100_000, 0, 48 * 1024)).toBe(true);
    expect(isP2PChunkWithinLimits(100_000, 48 * 1024, 48 * 1024)).toBe(true);
    expect(isP2PChunkWithinLimits(100_000, 96 * 1024, 1_696)).toBe(true);
    expect(isP2PChunkWithinLimits(100_000, 48 * 1024, 48_000)).toBe(false);
    expect(isP2PChunkWithinLimits(100_000, 1, 1)).toBe(false);
    expect(isP2PChunkWithinLimits(100_000, 48 * 1024, 49_153)).toBe(false);
    expect(isP2PChunkWithinLimits(100_000, 0, 48 * 1024 + 1)).toBe(false);
    expect(isP2PChunkWithinLimits(100_000, 0, 0)).toBe(false);
    expect(isP2PChunkWithinLimits(100_000, -1, 1)).toBe(false);
  });

  it("only completes when received bytes exactly match the declared size", () => {
    expect(isP2PTransferComplete(0, 0)).toBe(true);
    expect(isP2PTransferComplete(100, 100)).toBe(true);
    expect(isP2PTransferComplete(100, 99)).toBe(false);
    expect(isP2PTransferComplete(100, 101)).toBe(false);
    expect(
      isP2PTransferComplete(MAX_P2P_FILE_BYTES + 1, MAX_P2P_FILE_BYTES + 1),
    ).toBe(false);
  });
});

describe("P2P encrypted chunk interoperability", () => {
  it("decrypts the shared Flutter/Web P2P XChaCha20-Poly1305 vector", () => {
    const key = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const nonce = Uint8Array.from({ length: 24 }, (_, index) => index + 33);
    const plain = new TextEncoder().encode("HyperCord P2P chunk interop");
    const transferId = "native-transfer-interop";
    const aad = new TextEncoder().encode(`p2p|${transferId}|0`);
    const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plain);
    const generated = new Uint8Array(8 + nonce.length + ciphertext.length);
    new DataView(generated.buffer).setBigUint64(0, 0n, false);
    generated.set(nonce, 8);
    generated.set(ciphertext, 32);
    const vector =
      "00000000000000002122232425262728292a2b2c2d2e2f3031323334353637388ef96eed590edaaf3a7bb5af3d60d83372e688801ea8390b1b764394bd6918e813f1825771500906f6f88b";
    expect(
      Array.from(generated, (byte) => byte.toString(16).padStart(2, "0")).join(
        "",
      ),
    ).toBe(vector);
    const decoded = decodeP2PChunk(key, transferId, generated, 0, plain.length);
    expect(decoded).toEqual(plain);
    key.fill(0);
    generated.fill(0);
    decoded.fill(0);
  });

  it("round-trips offset-bound XChaCha packets", () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const first = Uint8Array.from({ length: 48 * 1024 }, (_, i) => i & 0xff);
    const second = Uint8Array.from([10, 20, 30, 40]);
    const firstPacket = encodeP2PChunk(key, "transfer-1", 0, first);
    const secondPacket = encodeP2PChunk(
      key,
      "transfer-1",
      first.length,
      second,
    );

    expect(firstPacket.byteLength).toBe(8 + 24 + first.length + 16);
    expect(
      decodeP2PChunk(
        key,
        "transfer-1",
        firstPacket,
        0,
        first.length + second.length,
      ),
    ).toEqual(first);
    expect(
      decodeP2PChunk(
        key,
        "transfer-1",
        secondPacket,
        first.length,
        first.length + second.length,
      ),
    ).toEqual(second);
  });

  it("rejects replayed, reordered, tampered, truncated and oversized chunks", () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const plain = Uint8Array.from([1, 2, 3, 4]);
    const packet = encodeP2PChunk(key, "transfer-1", 0, plain);

    expect(() => decodeP2PChunk(key, "transfer-1", packet, 4, 8)).toThrow(
      /offset/,
    );
    expect(() => decodeP2PChunk(key, "transfer-2", packet, 0, 4)).toThrow();
    expect(() => decodeP2PChunk(key, "transfer-1", packet, 0, 3)).toThrow(
      /declared/,
    );
    expect(() =>
      decodeP2PChunk(key, "transfer-1", packet.subarray(0, 47), 0, 4),
    ).toThrow(/size/);
    const tampered = packet.slice();
    tampered[tampered.length - 1] ^= 1;
    expect(() => decodeP2PChunk(key, "transfer-1", tampered, 0, 4)).toThrow();
    expect(() =>
      encodeP2PChunk(key, "transfer-1", 0, new Uint8Array(48 * 1024 + 1)),
    ).toThrow(/bounds/);
    expect(() => encodeP2PChunk(key, "transfer-1", 1, plain)).toThrow(/bounds/);
    expect(() => decodeP2PChunk(key, "transfer-1", packet, 0, 5)).toThrow(
      /declared/,
    );
    expect(() => decodeP2PChunk(key, "transfer-1", packet, 1, 5)).toThrow(
      /offset/,
    );
  });
});

describe("P2P transfer replay guard", () => {
  it("fails closed at capacity without evicting a previously seen transfer ID", () => {
    const guard = new P2PTransferReplayGuard(2);
    expect(guard.isFull).toBe(false);
    expect(guard.remember("transfer-1")).toBe(true);
    expect(guard.remember("transfer-1")).toBe(false);
    expect(guard.remember("transfer-2")).toBe(true);
    expect(guard.isFull).toBe(true);
    expect(guard.remember("transfer-3")).toBe(false);
    expect(guard.remember("transfer-1")).toBe(false);
    expect(guard.has("transfer-1")).toBe(true);
    expect(guard.remember("../bad")).toBe(false);
  });

  it("resets replay history after a room-key rotation", () => {
    const guard = new P2PTransferReplayGuard(2);
    expect(guard.remember("transfer-1")).toBe(true);
    expect(guard.remember("transfer-2")).toBe(true);
    expect(guard.isFull).toBe(true);
    expect(guard.remember("transfer-3")).toBe(false);

    guard.resetForNewRoomKey();
    expect(guard.isFull).toBe(false);
    expect(guard.has("transfer-1")).toBe(false);
    expect(guard.remember("transfer-1")).toBe(true);
    expect(guard.remember("transfer-2")).toBe(true);
    expect(guard.remember("transfer-1")).toBe(false);
  });
});

describe("P2P control-message limits", () => {
  it("accepts the exact protocol boundary and rejects oversized or invalid lengths", () => {
    expect(MAX_P2P_CONTROL_MESSAGE_BYTES).toBe(4096);
    expect(isP2PControlMessageWithinLimits(0)).toBe(true);
    expect(isP2PControlMessageWithinLimits(4096)).toBe(true);
    expect(isP2PControlMessageWithinLimits(4097)).toBe(false);
    expect(isP2PControlMessageWithinLimits(-1)).toBe(false);
    expect(isP2PControlMessageWithinLimits(1.5)).toBe(false);
    const encoder = new TextEncoder();
    expect(
      isP2PControlMessageWithinLimits(
        encoder.encode("😀".repeat(1024)).byteLength,
      ),
    ).toBe(true);
    expect(
      isP2PControlMessageWithinLimits(
        encoder.encode("😀".repeat(1025)).byteLength,
      ),
    ).toBe(false);
  });
});

describe("P2P transfer slot", () => {
  it("allows one incoming or outgoing transfer and releases only its owner", () => {
    const slot = new P2PTransferSlot();
    expect(slot.activeTransferId).toBeNull();
    expect(slot.reserve("outgoing-1")).toBe(true);
    expect(slot.activeTransferId).toBe("outgoing-1");
    expect(slot.reserve("incoming-1")).toBe(false);
    expect(slot.release("incoming-1")).toBe(false);
    expect(slot.activeTransferId).toBe("outgoing-1");
    expect(slot.release("outgoing-1")).toBe(true);
    expect(slot.reserve("incoming-1")).toBe(true);
    expect(slot.release("incoming-1")).toBe(true);
    expect(slot.activeTransferId).toBeNull();
  });

  it("rejects malformed transfer IDs without changing the active reservation", () => {
    const slot = new P2PTransferSlot();
    expect(slot.reserve("../bad")).toBe(false);
    expect(slot.reserve("x".repeat(65))).toBe(false);
    expect(slot.activeTransferId).toBeNull();
  });
});

describe("P2P received-download retention", () => {
  it("keeps multiple pending downloads and evicts only the oldest bounded entry", () => {
    const files = Array.from(
      { length: MAX_P2P_RETAINED_DOWNLOADS + 1 },
      (_, index) => ({
        id: `transfer-${index + 1}`,
        name: `file-${index + 1}.bin`,
        size: index,
        url: `blob:test-${index + 1}`,
      }),
    );
    let retained = [] as typeof files;
    for (const file of files) retained = retainP2PReceivedFiles(retained, file);

    expect(retained).toHaveLength(MAX_P2P_RETAINED_DOWNLOADS);
    expect(retained[0]).toEqual(files.at(-1));
    expect(retained.at(-1)).toEqual(files[1]);
    expect(retainP2PReceivedFiles(retained, files.at(-1)!)).toHaveLength(
      MAX_P2P_RETAINED_DOWNLOADS,
    );
  });

  it("keeps retained Blob memory within one maximum-sized file", () => {
    const older = {
      id: "older",
      name: "older.bin",
      size: MAX_P2P_RETAINED_DOWNLOAD_BYTES / 2,
      url: "blob:older",
    };
    const newer = {
      id: "newer",
      name: "newer.bin",
      size: MAX_P2P_RETAINED_DOWNLOAD_BYTES / 2,
      url: "blob:newer",
    };
    const incoming = {
      id: "incoming",
      name: "incoming.bin",
      size: 1,
      url: "blob:incoming",
    };
    const retained = retainP2PReceivedFiles([newer, older], incoming);
    expect(retained.map((file) => file.id)).toEqual(["incoming", "newer"]);
    expect(
      retained.reduce((sum, file) => sum + file.size, 0),
    ).toBeLessThanOrEqual(MAX_P2P_RETAINED_DOWNLOAD_BYTES);
  });

  it("rejects malformed records and unbounded retention settings", () => {
    expect(() =>
      retainP2PReceivedFiles([], {
        id: "../bad",
        name: "x",
        size: 1,
        url: "blob:x",
      }),
    ).toThrow();
    expect(() =>
      retainP2PReceivedFiles([], {
        id: "valid",
        name: "x",
        size: -1,
        url: "blob:x",
      }),
    ).toThrow();
    expect(() =>
      retainP2PReceivedFiles(
        [],
        { id: "valid", name: "x", size: 1, url: "blob:x" },
        0,
      ),
    ).toThrow();
  });
});

describe("P2P control-message allowlist", () => {
  it("accepts only version-2 file transfer control types", () => {
    expect(isKnownP2PControlType("file.meta")).toBe(true);
    expect(isKnownP2PControlType("file.complete")).toBe(true);
    expect(isKnownP2PControlType("call.offer")).toBe(false);
    expect(isKnownP2PControlType("file.legacy")).toBe(false);
    expect(isKnownP2PControlType(null)).toBe(false);
  });
});

describe("P2P completion acknowledgement", () => {
  it("requires the matching transfer ID, success flag and exact byte count", () => {
    const valid = {
      type: "file.complete",
      id: "transfer-1",
      ok: true,
      size: 42,
    };
    expect(isValidP2PCompletionAck(valid, "transfer-1", 42)).toBe(true);
    expect(
      isValidP2PCompletionAck({ ...valid, size: 41 }, "transfer-1", 42),
    ).toBe(false);
    expect(
      isValidP2PCompletionAck({ ...valid, id: "transfer-2" }, "transfer-1", 42),
    ).toBe(false);
    expect(
      isValidP2PCompletionAck({ ...valid, ok: false }, "transfer-1", 42),
    ).toBe(false);
    expect(
      isValidP2PCompletionAck({ ...valid, size: "42" }, "transfer-1", 42),
    ).toBe(false);
    expect(isValidP2PCompletionAck(null, "transfer-1", 42)).toBe(false);
  });
});

describe("P2P room-key rotation detection", () => {
  it("detects epoch changes, same-epoch key replacement and logout", () => {
    const first = {
      epoch: 4,
      key: Uint8Array.from({ length: 32 }, (_, i) => i + 1),
    };
    const same = {
      epoch: 4,
      key: Uint8Array.from({ length: 32 }, (_, i) => i + 1),
    };
    const replaced = {
      epoch: 4,
      key: Uint8Array.from({ length: 32 }, (_, i) => 255 - i),
    };
    const nextEpoch = { epoch: 5, key: first.key.slice() };

    expect(hasP2PRoomKeyChanged(null, first)).toBe(false);
    expect(hasP2PRoomKeyChanged(first, same)).toBe(false);
    expect(hasP2PRoomKeyChanged(first, replaced)).toBe(true);
    expect(hasP2PRoomKeyChanged(first, nextEpoch)).toBe(true);
    expect(hasP2PRoomKeyChanged(first, null)).toBe(true);
  });
});

describe("P2P incoming offer rate limit", () => {
  it("bounds consent prompts per peer session and recovers after the window", () => {
    const limiter = new P2PIncomingOfferRateLimiter(2, 60_000);
    expect(limiter.allow(0)).toBe(true);
    expect(limiter.allow(1)).toBe(true);
    expect(limiter.allow(2)).toBe(false);
    expect(limiter.allow(59_999)).toBe(false);
    expect(limiter.allow(60_000)).toBe(true);
  });

  it("accepts fractional performance.now timestamps and rejects invalid/backwards time", () => {
    const limiter = new P2PIncomingOfferRateLimiter();
    expect(limiter.allow(-1)).toBe(false);
    expect(limiter.allow(Number.NaN)).toBe(false);
    expect(limiter.allow(100.25)).toBe(true);
    expect(limiter.allow(100.75)).toBe(true);
    expect(limiter.allow(100.5)).toBe(false);
  });
});
