import { describe, expect, it } from "vitest";
import { deriveSubkey } from "./crypto";
import {
  decodeP2PChunk,
  encodeP2PChunk,
  isP2PTransferComplete,
  parseP2PFileMetadata,
  MAX_P2P_CHUNK_BYTES,
} from "./p2p-file-transfer";

describe("P2P file transfer v2 integration", () => {
  it("transfers encrypted multi-chunk data only after a valid version-2 offer", () => {
    const roomKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const transferId = "transfer-interop-1";
    const transferSalt = new TextEncoder().encode(transferId);
    const senderKey = deriveSubkey(roomKey, "hc_p2p01", 4, transferSalt);
    const receiverKey = deriveSubkey(roomKey, "hc_p2p01", 4, transferSalt);
    const source = Uint8Array.from({ length: MAX_P2P_CHUNK_BYTES * 2 + 137 }, (_, i) => (i * 31) & 0xff);
    const offer = parseP2PFileMetadata({
      type: "file.meta",
      version: 2,
      key_epoch: 4,
      id: transferId,
      name: "../../records/archive.bin",
      size: source.length,
      mime: "application/octet-stream",
    });

    expect(offer).not.toBeNull();
    expect(offer?.name).toBe("archive.bin");
    expect(parseP2PFileMetadata({ type: "file.meta", id: "legacy", name: "x", size: 1 })).toBeNull();

    const received: number[] = [];
    for (let offset = 0; offset < source.length; offset += MAX_P2P_CHUNK_BYTES) {
      const end = Math.min(source.length, offset + MAX_P2P_CHUNK_BYTES);
      const packet = encodeP2PChunk(senderKey, offer!.id, offset, source.subarray(offset, end));
      const plain = decodeP2PChunk(receiverKey, offer!.id, packet, offset, source.length);
      received.push(...plain);
    }

    expect(isP2PTransferComplete(source.length, received.length)).toBe(true);
    expect(Uint8Array.from(received)).toEqual(source);
  });

  it("does not complete or acknowledge a truncated transfer", () => {
    expect(isP2PTransferComplete(1024, 512)).toBe(false);
    expect(isP2PTransferComplete(1024, 1025)).toBe(false);
  });
});
