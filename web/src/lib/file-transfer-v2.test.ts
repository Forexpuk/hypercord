import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { describe, expect, it } from "vitest";

import {
  decryptFileV2Stream,
  decryptFileV2ToBytes,
  encryptFileV2Chunks,
  fileV2ChunkAad,
  fileV2ChunkCount,
  fileV2EncryptedSize,
  isValidFileTransferBlobId,
  FILE_V2_MAX_ENCRYPTED_CHUNK_BYTES,
  FILE_V2_PLAIN_CHUNK_BYTES,
  readReadableStreamBounded,
  uploadFileV2Chunks,
  type FileTransferV2Metadata,
} from "./file-transfer-v2";

const fileId = "11111111-2222-4333-8444-555555555555";
const metadata = (fileSize: number): FileTransferV2Metadata => ({
  fileId,
  fileSize,
  chunkCount: fileV2ChunkCount(fileSize),
  chunkSize: FILE_V2_PLAIN_CHUNK_BYTES,
});
const pattern = (length: number, seed = 17): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (index * 31 + seed) & 0xff);
const concat = (chunks: Uint8Array[]): Uint8Array => {
  const output = new Uint8Array(
    chunks.reduce((sum, chunk) => sum + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
};
const streamFromIrregularChunks = (
  bytes: Uint8Array,
): ReadableStream<Uint8Array> => {
  let offset = 0;
  const sizes = [1, 7, 8191, 3, 65537, 997];
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      const end = Math.min(
        bytes.length,
        offset + sizes[index++ % sizes.length],
      );
      controller.enqueue(bytes.slice(offset, end));
      offset = end;
    },
  });
};

const collect = async (
  stream: AsyncIterable<Uint8Array>,
): Promise<Uint8Array[]> => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) chunks.push(chunk.slice());
  return chunks;
};

describe("versioned encrypted file transfer v2", () => {
  it("accepts only canonical UUID file blob identifiers", () => {
    expect(isValidFileTransferBlobId(fileId)).toBe(true);
    expect(isValidFileTransferBlobId("../quota")).toBe(false);
    expect(isValidFileTransferBlobId("quota")).toBe(false);
    expect(isValidFileTransferBlobId("11111111222243338444555555555555")).toBe(
      false,
    );
    expect(isValidFileTransferBlobId(null)).toBe(false);
  });

  it("matches server 4 MiB upload chunk boundaries including empty files", () => {
    for (const size of [
      0,
      1,
      FILE_V2_PLAIN_CHUNK_BYTES - 1,
      FILE_V2_PLAIN_CHUNK_BYTES,
      FILE_V2_PLAIN_CHUNK_BYTES + 1,
      FILE_V2_PLAIN_CHUNK_BYTES * 2,
    ]) {
      const count =
        size === 0 ? 1 : Math.ceil(size / FILE_V2_PLAIN_CHUNK_BYTES);
      expect(fileV2ChunkCount(size)).toBe(count);
      expect(fileV2EncryptedSize(size)).toBe(size + count * 40);
      expect(fileV2EncryptedSize(size)).toBeLessThanOrEqual(
        count * FILE_V2_MAX_ENCRYPTED_CHUNK_BYTES,
      );
      expect(
        Math.ceil(
          fileV2EncryptedSize(size) / FILE_V2_MAX_ENCRYPTED_CHUNK_BYTES,
        ),
      ).toBe(count);
    }
  });

  it("round-trips empty, one-chunk and multi-chunk files from arbitrary network boundaries", async () => {
    const key = pattern(32, 91);
    for (const size of [0, 1, FILE_V2_PLAIN_CHUNK_BYTES + 19]) {
      const plain = pattern(size, size & 0xff);
      const encrypted = await collect(
        encryptFileV2Chunks(
          new Blob([plain as unknown as BlobPart]),
          key,
          fileId,
        ),
      );
      expect(encrypted).toHaveLength(fileV2ChunkCount(size));
      expect(encrypted.reduce((sum, packet) => sum + packet.length, 0)).toBe(
        fileV2EncryptedSize(size),
      );
      expect(
        encrypted.every(
          (packet) => packet.length <= FILE_V2_MAX_ENCRYPTED_CHUNK_BYTES,
        ),
      ).toBe(true);
      const decrypted = await decryptFileV2ToBytes(
        streamFromIrregularChunks(concat(encrypted)),
        key,
        metadata(size),
        FILE_V2_PLAIN_CHUNK_BYTES + 32,
      );
      expect(decrypted).toEqual(plain);
      decrypted.fill(0);
      for (const packet of encrypted) packet.fill(0);
    }
    key.fill(0);
  }, 30_000);

  it("rejects wrong keys, tampering, reordering, metadata substitution and trailing bytes", async () => {
    const key = pattern(32, 3);
    const plain = pattern(FILE_V2_PLAIN_CHUNK_BYTES + 23);
    const encrypted = await collect(
      encryptFileV2Chunks(
        new Blob([plain as unknown as BlobPart]),
        key,
        fileId,
      ),
    );
    const decrypt = (packets: Uint8Array[], useKey = key, useFileId = fileId) =>
      decryptFileV2ToBytes(
        streamFromIrregularChunks(concat(packets)),
        useKey,
        {
          fileId: useFileId,
          fileSize: plain.length,
          chunkCount: encrypted.length,
          chunkSize: FILE_V2_PLAIN_CHUNK_BYTES,
        },
        plain.length + 1,
      );

    await expect(decrypt(encrypted, pattern(32, 4))).rejects.toThrow();
    const tampered = encrypted.map((packet) => packet.slice());
    tampered[tampered.length - 1][tampered[tampered.length - 1].length - 1] ^=
      1;
    await expect(decrypt(tampered)).rejects.toThrow();
    await expect(decrypt([...encrypted].reverse())).rejects.toThrow();
    await expect(
      decrypt(encrypted, key, "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"),
    ).rejects.toThrow();
    await expect(
      decryptFileV2ToBytes(
        streamFromIrregularChunks(concat([...encrypted, Uint8Array.of(0x42)])),
        key,
        metadata(plain.length),
        plain.length + 1,
      ),
    ).rejects.toThrow(/trailing bytes/);
    await expect(
      decryptFileV2ToBytes(
        streamFromIrregularChunks(
          concat(encrypted).subarray(0, fileV2EncryptedSize(plain.length) - 1),
        ),
        key,
        metadata(plain.length),
        plain.length + 1,
      ),
    ).rejects.toThrow(/ended unexpectedly/);
    key.fill(0);
  });

  it("uploads one authenticated chunk at a time and zeroes each packet after transport", async () => {
    const key = pattern(32, 77);
    const file = new Blob([
      pattern(FILE_V2_PLAIN_CHUNK_BYTES + 1, 9) as unknown as BlobPart,
    ]);
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const calls: number[] = [];
    const packetReferences: Uint8Array[] = [];
    const upload = uploadFileV2Chunks(
      file,
      key,
      fileId,
      async (index, packet) => {
        calls.push(index);
        packetReferences.push(packet);
        if (index === 0) {
          firstStarted();
          await gate;
        }
      },
    );
    try {
      await started;
      expect(calls).toEqual([0]);
      releaseFirst();
      const result = await upload;
      expect(calls).toEqual([0, 1]);
      expect(result).toEqual({
        encryptedSize: fileV2EncryptedSize(file.size),
        chunkCount: 2,
      });
      expect(
        packetReferences.every((packet) => packet.every((byte) => byte === 0)),
      ).toBe(true);
    } finally {
      releaseFirst();
      key.fill(0);
    }
  }, 30_000);

  it("stops and zeroes the current packet when a chunk upload fails", async () => {
    const key = pattern(32, 23);
    const file = new Blob([
      pattern(FILE_V2_PLAIN_CHUNK_BYTES + 1, 5) as unknown as BlobPart,
    ]);
    const calls: number[] = [];
    let packetReference: Uint8Array | undefined;
    await expect(
      uploadFileV2Chunks(file, key, fileId, async (index, packet) => {
        calls.push(index);
        packetReference = packet;
        throw new Error("simulated transport failure");
      }),
    ).rejects.toThrow("simulated transport failure");
    expect(calls).toEqual([0]);
    expect(packetReference?.every((byte) => byte === 0)).toBe(true);
    key.fill(0);
  }, 30_000);

  it("decrypts the first native-sized chunk before the rest of the network stream arrives", async () => {
    const key = pattern(32, 51);
    const plain = pattern(FILE_V2_PLAIN_CHUNK_BYTES + 1, 8);
    const encrypted = await collect(
      encryptFileV2Chunks(
        new Blob([plain as unknown as BlobPart]),
        key,
        fileId,
      ),
    );
    let releaseSecond!: () => void;
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let index = 0;
    const source = new ReadableStream<Uint8Array>({
      async pull(controller) {
        if (index === 0) {
          controller.enqueue(encrypted[0]);
          index++;
          return;
        }
        if (index === 1) {
          await secondGate;
          controller.enqueue(encrypted[1]);
          index++;
          return;
        }
        controller.close();
      },
    });
    const iterator = decryptFileV2Stream(source, key, metadata(plain.length))[
      Symbol.asyncIterator
    ]();
    try {
      const first = await iterator.next();
      expect(first.done).toBe(false);
      expect(first.value).toHaveLength(FILE_V2_PLAIN_CHUNK_BYTES);
      first.value!.fill(0);
      releaseSecond();
      const second = await iterator.next();
      expect(second.done).toBe(false);
      expect(second.value).toEqual(plain.slice(FILE_V2_PLAIN_CHUNK_BYTES));
      second.value!.fill(0);
      expect((await iterator.next()).done).toBe(true);
    } finally {
      releaseSecond();
      await iterator.return?.(undefined);
      key.fill(0);
      for (const packet of encrypted) packet.fill(0);
    }
  }, 30_000);

  it("bounds legacy stream collection and checks the declared byte count", async () => {
    const bytes = pattern(32);
    const actual = await readReadableStreamBounded(
      streamFromIrregularChunks(bytes),
      32,
      32,
    );
    expect(actual).toEqual(bytes);
    await expect(
      readReadableStreamBounded(streamFromIrregularChunks(bytes), 31),
    ).rejects.toThrow(/limit/);
    await expect(
      readReadableStreamBounded(streamFromIrregularChunks(bytes), 32, 31),
    ).rejects.toThrow();
  });

  it("produces the cross-client deterministic XChaCha20-Poly1305 file chunk vector", () => {
    const key = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const nonce = Uint8Array.from({ length: 24 }, (_, index) => index + 33);
    const plain = new TextEncoder().encode("HyperCord file v2 chunk interop");
    const aad = fileV2ChunkAad(
      {
        fileId,
        fileSize: plain.length,
        chunkCount: 1,
        chunkSize: FILE_V2_PLAIN_CHUNK_BYTES,
      },
      0,
    );
    const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plain);
    const packet = concat([nonce, ciphertext]);
    expect(
      Array.from(packet, (value) => value.toString(16).padStart(2, "0")).join(
        "",
      ),
    ).toBe(
      "2122232425262728292a2b2c2d2e2f3031323334353637388ef96eed590edaaf3a7b83f401259b2d35a880c802a8264e007747a3bd55513176de6084afea6922a4f38c4735a4e0",
    );
  });

  it("cancels response streams when metadata or preview bounds fail before reading", async () => {
    const key = pattern(32, 43);
    let previewCancelled = false;
    const previewSource = new ReadableStream<Uint8Array>({
      cancel() {
        previewCancelled = true;
      },
    });
    await expect(
      decryptFileV2ToBytes(
        previewSource,
        key,
        metadata(FILE_V2_PLAIN_CHUNK_BYTES + 1),
        FILE_V2_PLAIN_CHUNK_BYTES,
      ),
    ).rejects.toThrow(/too large/);
    expect(previewCancelled).toBe(true);

    let metadataCancelled = false;
    const metadataSource = new ReadableStream<Uint8Array>({
      cancel() {
        metadataCancelled = true;
      },
    });
    const iterator = decryptFileV2Stream(metadataSource, key, {
      ...metadata(1),
      fileId: "invalid",
    })[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow(/file id/);
    expect(metadataCancelled).toBe(true);

    let allocationGuardCancelled = false;
    const allocationGuardSource = new ReadableStream<Uint8Array>({
      cancel() {
        allocationGuardCancelled = true;
      },
    });
    const hugePlainSize = 8_000_000_000_000_000;
    await expect(
      decryptFileV2ToBytes(
        allocationGuardSource,
        key,
        {
          fileId: "invalid-file-id",
          fileSize: hugePlainSize,
          chunkCount: fileV2ChunkCount(hugePlainSize),
          chunkSize: FILE_V2_PLAIN_CHUNK_BYTES,
        },
        Number.MAX_SAFE_INTEGER,
      ),
    ).rejects.toThrow(/file id/i);
    expect(allocationGuardCancelled).toBe(true);
    key.fill(0);
  });

  it("cancels legacy response streams when declared bounds are invalid", async () => {
    let cancelled = false;
    const source = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    await expect(readReadableStreamBounded(source, 8, 9)).rejects.toThrow(
      /expected stream size/,
    );
    expect(cancelled).toBe(true);
  });

  it("rejects malformed metadata and oversized in-memory previews", async () => {
    expect(() => fileV2ChunkCount(-1)).toThrow();
    expect(() =>
      fileV2ChunkAad({ ...metadata(1), fileId: "bad" }, 0),
    ).toThrow();
    const tooLarge = FILE_V2_PLAIN_CHUNK_BYTES + 1;
    await expect(
      decryptFileV2ToBytes(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        }),
        pattern(32),
        metadata(tooLarge),
        FILE_V2_PLAIN_CHUNK_BYTES,
      ),
    ).rejects.toThrow(/too large/);
  });
});
