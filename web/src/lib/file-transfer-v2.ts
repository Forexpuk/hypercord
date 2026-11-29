import { decryptAeadBytes, encryptAeadBytes } from "./crypto";
import { createFileAeadWorkerSession } from "./file-aead-worker-client";

/**
 * File format v2 is shared byte-for-byte with client/lib/services/file_transfer_v2.dart.
 * Each independently authenticated AEAD packet is one server upload chunk.
 */
export const FILE_V2_VERSION = 2;
export const FILE_V2_AEAD_OVERHEAD_BYTES = 40; // XChaCha nonce (24) + Poly1305 tag (16).
export const FILE_V2_MAX_ENCRYPTED_CHUNK_BYTES = 4 * 1024 * 1024;
export const FILE_V2_PLAIN_CHUNK_BYTES =
  FILE_V2_MAX_ENCRYPTED_CHUNK_BYTES - FILE_V2_AEAD_OVERHEAD_BYTES;
export const FILE_V2_MAX_PREVIEW_BYTES = 15 * 1024 * 1024;
const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidFileTransferBlobId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}
const encoder = new TextEncoder();

export interface FileTransferV2Metadata {
  fileId: string;
  fileSize: number;
  chunkCount: number;
  chunkSize: number;
}

export function fileV2ChunkCount(fileSize: number): number {
  if (
    !Number.isSafeInteger(fileSize) ||
    fileSize < 0 ||
    fileSize > MAX_SAFE_INTEGER
  ) {
    throw new RangeError("Invalid file size for encrypted transfer.");
  }
  return fileSize === 0 ? 1 : Math.ceil(fileSize / FILE_V2_PLAIN_CHUNK_BYTES);
}

export function fileV2EncryptedSize(fileSize: number): number {
  const count = fileV2ChunkCount(fileSize);
  const encryptedSize = fileSize + count * FILE_V2_AEAD_OVERHEAD_BYTES;
  if (!Number.isSafeInteger(encryptedSize)) {
    throw new RangeError("Encrypted file size exceeds the safe integer range.");
  }
  return encryptedSize;
}

export function fileV2PlainChunkSize(
  fileSize: number,
  chunkIndex: number,
): number {
  const count = fileV2ChunkCount(fileSize);
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= count) {
    throw new RangeError("Invalid encrypted file chunk index.");
  }
  if (fileSize === 0) return 0;
  return Math.min(
    FILE_V2_PLAIN_CHUNK_BYTES,
    fileSize - chunkIndex * FILE_V2_PLAIN_CHUNK_BYTES,
  );
}

export function fileV2ChunkAad(
  metadata: FileTransferV2Metadata,
  chunkIndex: number,
): Uint8Array {
  validateFileV2Metadata(metadata);
  if (
    !Number.isInteger(chunkIndex) ||
    chunkIndex < 0 ||
    chunkIndex >= metadata.chunkCount
  ) {
    throw new RangeError("Invalid encrypted file chunk index.");
  }
  return encoder.encode(
    `hypercord-file-v2|${metadata.fileId}|${chunkIndex}|${metadata.fileSize}|${metadata.chunkCount}|${FILE_V2_PLAIN_CHUNK_BYTES}`,
  );
}

export function validateFileV2Metadata(metadata: FileTransferV2Metadata): void {
  if (!UUID_PATTERN.test(metadata.fileId))
    throw new Error("Invalid encrypted file id.");
  if (metadata.chunkSize !== FILE_V2_PLAIN_CHUNK_BYTES) {
    throw new Error("Unsupported encrypted file chunk size.");
  }
  if (metadata.chunkCount !== fileV2ChunkCount(metadata.fileSize)) {
    throw new Error("Encrypted file metadata is inconsistent.");
  }
  fileV2EncryptedSize(metadata.fileSize);
}

export async function* encryptFileV2Chunks(
  file: Blob,
  key: Uint8Array,
  fileId: string,
): AsyncGenerator<Uint8Array> {
  if (key.length !== 32)
    throw new Error("File encryption key must be 32 bytes.");
  const metadata: FileTransferV2Metadata = {
    fileId,
    fileSize: file.size,
    chunkCount: fileV2ChunkCount(file.size),
    chunkSize: FILE_V2_PLAIN_CHUNK_BYTES,
  };
  validateFileV2Metadata(metadata);

  const worker = await createFileAeadWorkerSession(key);
  try {
    for (let index = 0; index < metadata.chunkCount; index++) {
      const plainSize = fileV2PlainChunkSize(metadata.fileSize, index);
      const start = index * FILE_V2_PLAIN_CHUNK_BYTES;
      const plain = new Uint8Array(
        await file.slice(start, start + plainSize).arrayBuffer(),
      );
      if (plain.length !== plainSize) {
        plain.fill(0);
        throw new Error("Source file changed while it was being encrypted.");
      }
      const aad = fileV2ChunkAad(metadata, index);
      let packet: Uint8Array;
      if (worker) {
        packet = await worker.encrypt(plain, aad);
      } else {
        try {
          packet = encryptAeadBytes(key, plain, aad);
        } finally {
          plain.fill(0);
          aad.fill(0);
        }
      }
      if (
        packet.length !== plainSize + FILE_V2_AEAD_OVERHEAD_BYTES ||
        packet.length > FILE_V2_MAX_ENCRYPTED_CHUNK_BYTES
      ) {
        packet.fill(0);
        throw new Error("Encrypted file chunk has an invalid size.");
      }
      yield packet;
    }
  } finally {
    await worker?.close();
  }
}

export async function uploadFileV2Chunks(
  file: Blob,
  key: Uint8Array,
  fileId: string,
  uploadChunk: (index: number, packet: Uint8Array) => Promise<void>,
): Promise<{ encryptedSize: number; chunkCount: number }> {
  const chunkCount = fileV2ChunkCount(file.size);
  const encryptedSize = fileV2EncryptedSize(file.size);
  let sentBytes = 0;
  let sentChunks = 0;
  for await (const packet of encryptFileV2Chunks(file, key, fileId)) {
    const expectedSize =
      fileV2PlainChunkSize(file.size, sentChunks) + FILE_V2_AEAD_OVERHEAD_BYTES;
    if (
      packet.length !== expectedSize ||
      packet.length > FILE_V2_MAX_ENCRYPTED_CHUNK_BYTES
    ) {
      packet.fill(0);
      throw new Error("Encrypted file chunk has an invalid size.");
    }
    try {
      await uploadChunk(sentChunks, packet);
    } finally {
      packet.fill(0);
    }
    sentBytes += expectedSize;
    sentChunks++;
  }
  if (sentChunks !== chunkCount || sentBytes !== encryptedSize) {
    throw new Error("Encrypted file stream ended before the declared size.");
  }
  return { encryptedSize, chunkCount };
}

class ByteStreamReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private current: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
  private offset = 0;
  private done = false;

  constructor(source: ReadableStream<Uint8Array>) {
    this.reader = source.getReader();
  }

  async readExact(length: number): Promise<Uint8Array> {
    if (!Number.isSafeInteger(length) || length < 0)
      throw new RangeError("Invalid stream read length.");
    const output = new Uint8Array(length);
    let written = 0;
    try {
      while (written < length) {
        if (this.offset >= this.current.length) {
          const next = await this.reader.read();
          if (next.done)
            throw new Error("Encrypted file stream ended unexpectedly.");
          this.current = next.value;
          this.offset = 0;
          if (this.current.length === 0) continue;
        }
        const take = Math.min(
          this.current.length - this.offset,
          length - written,
        );
        output.set(
          this.current.subarray(this.offset, this.offset + take),
          written,
        );
        written += take;
        this.offset += take;
      }
      return output;
    } catch (error) {
      output.fill(0);
      throw error;
    }
  }

  async ensureEnd(): Promise<void> {
    if (this.offset < this.current.length)
      throw new Error("Encrypted file stream contains trailing bytes.");
    while (true) {
      const next = await this.reader.read();
      if (next.done) {
        this.done = true;
        return;
      }
      if (next.value.length !== 0)
        throw new Error("Encrypted file stream contains trailing bytes.");
    }
  }

  async cancel(): Promise<void> {
    try {
      if (!this.done) await this.reader.cancel();
    } catch {
      // Cancellation must not mask the original authentication or I/O error.
    } finally {
      this.reader.releaseLock();
    }
  }
}

export async function* decryptFileV2Stream(
  source: ReadableStream<Uint8Array>,
  key: Uint8Array,
  metadata: FileTransferV2Metadata,
): AsyncGenerator<Uint8Array> {
  const reader = new ByteStreamReader(source);
  let totalPlainBytes = 0;
  let worker: Awaited<ReturnType<typeof createFileAeadWorkerSession>> = null;
  try {
    if (key.length !== 32)
      throw new Error("File decryption key must be 32 bytes.");
    validateFileV2Metadata(metadata);
    worker = await createFileAeadWorkerSession(key);
    for (let index = 0; index < metadata.chunkCount; index++) {
      const plainSize = fileV2PlainChunkSize(metadata.fileSize, index);
      const packet = await reader.readExact(
        plainSize + FILE_V2_AEAD_OVERHEAD_BYTES,
      );
      const aad = fileV2ChunkAad(metadata, index);
      let plain: Uint8Array;
      if (worker) {
        plain = await worker.decrypt(packet, aad);
      } else {
        try {
          plain = decryptAeadBytes(key, packet, aad);
        } finally {
          packet.fill(0);
          aad.fill(0);
        }
      }
      if (plain.length !== plainSize) {
        plain.fill(0);
        throw new Error("Decrypted file chunk has an invalid size.");
      }
      totalPlainBytes += plain.length;
      yield plain;
    }
    if (totalPlainBytes !== metadata.fileSize)
      throw new Error("Decrypted file size does not match metadata.");
    await reader.ensureEnd();
  } finally {
    await worker?.close();
    await reader.cancel();
  }
}

export async function decryptFileV2ToBytes(
  source: ReadableStream<Uint8Array>,
  key: Uint8Array,
  metadata: FileTransferV2Metadata,
  maxBytes = FILE_V2_MAX_PREVIEW_BYTES,
): Promise<Uint8Array> {
  try {
    if (
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 0 ||
      !Number.isSafeInteger(metadata.fileSize) ||
      metadata.fileSize < 0 ||
      metadata.fileSize > maxBytes
    ) {
      throw new Error("File is too large for an in-memory preview.");
    }
    if (key.length !== 32) {
      throw new Error("File decryption key must be 32 bytes.");
    }
    validateFileV2Metadata(metadata);
  } catch (error) {
    try {
      await source.cancel();
    } catch {}
    throw error;
  }
  let output: Uint8Array;
  try {
    output = new Uint8Array(metadata.fileSize);
  } catch (error) {
    try {
      await source.cancel();
    } catch {}
    throw error;
  }
  let offset = 0;
  try {
    for await (const plain of decryptFileV2Stream(source, key, metadata)) {
      if (plain.length > output.length - offset) {
        plain.fill(0);
        throw new Error("Decrypted file exceeds its declared size.");
      }
      output.set(plain, offset);
      offset += plain.length;
      plain.fill(0);
    }
    if (offset !== metadata.fileSize)
      throw new Error("Decrypted file is truncated.");
    return output;
  } catch (error) {
    output.fill(0);
    throw error;
  }
}

/** Collects legacy single-packet ciphertext only under an explicit hard limit. */
export async function readReadableStreamBounded(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
  expectedBytes?: number,
): Promise<Uint8Array> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    try {
      await source.cancel();
    } catch {}
    throw new RangeError("Invalid stream size limit.");
  }
  if (
    expectedBytes !== undefined &&
    (!Number.isSafeInteger(expectedBytes) ||
      expectedBytes < 0 ||
      expectedBytes > maxBytes)
  ) {
    try {
      await source.cancel();
    } catch {}
    throw new RangeError("Invalid expected stream size.");
  }
  if (expectedBytes !== undefined) {
    // Allocate before locking; explicitly cancel if allocation fails.
    let output: Uint8Array;
    try {
      output = new Uint8Array(expectedBytes);
    } catch (error) {
      try {
        await source.cancel();
      } catch {}
      throw error;
    }
    const reader = source.getReader();
    let done = false;
    let offset = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) {
          done = true;
          break;
        }
        if (
          next.value.length > maxBytes - offset ||
          next.value.length > expectedBytes - offset
        ) {
          throw new Error(
            "Encrypted file exceeds its declared size or in-memory limit.",
          );
        }
        output.set(next.value, offset);
        offset += next.value.length;
      }
      if (offset !== expectedBytes)
        throw new Error("Encrypted file size does not match metadata.");
      return output;
    } catch (error) {
      output.fill(0);
      throw error;
    } finally {
      try {
        if (!done) await reader.cancel();
      } catch {
        // Preserve the primary read/validation error.
      } finally {
        reader.releaseLock();
      }
    }
  }

  const chunks: Uint8Array[] = [];
  const reader = source.getReader();
  let done = false;
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        done = true;
        break;
      }
      if (next.value.length > maxBytes - total) {
        throw new Error(
          "Encrypted file exceeds the in-memory compatibility limit.",
        );
      }
      total += next.value.length;
      chunks.push(next.value.slice());
    }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.length;
      chunk.fill(0);
    }
    return output;
  } catch (error) {
    for (const chunk of chunks) chunk.fill(0);
    throw error;
  } finally {
    try {
      if (!done) await reader.cancel();
    } catch {
      // Preserve the primary read/validation error.
    } finally {
      reader.releaseLock();
    }
  }
}
