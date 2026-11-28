import {
  decryptFileV2Stream,
  encryptFileV2Chunks,
  fileV2ChunkCount,
  fileV2EncryptedSize,
  FILE_V2_PLAIN_CHUNK_BYTES,
  uploadFileV2Chunks,
  type FileTransferV2Metadata,
} from "../../src/lib/file-transfer-v2";

const payloadSize = 8 * 1024 * 1024 + 37;
const fileId = "11111111-2222-4333-8444-555555555555";
const abortFileId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const key = Uint8Array.from({ length: 32 }, (_, index) => index + 1);

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function expectReject(action: () => Promise<void>, label: string): Promise<void> {
  try {
    await action();
  } catch {
    return;
  }
  throw new Error(`${label} unexpectedly succeeded`);
}

async function createUpload(size: number, chunkCount: number): Promise<string> {
  const response = await fetch("/api/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ size, chunk_count: chunkCount }),
  });
  assert(response.ok, `create upload failed: ${response.status}`);
  const body = await response.json() as { upload_id?: string };
  assert(typeof body.upload_id === "string", "server omitted upload_id");
  return body.upload_id;
}

async function uploadChunk(uploadId: string, index: number, packet: Uint8Array): Promise<void> {
  const response = await fetch(`/api/files/${uploadId}/chunks/${index}`, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream" },
    body: packet as unknown as BodyInit,
  });
  if (!response.ok) throw new Error(`chunk ${index} failed: ${response.status} ${(await response.text()).slice(0, 200)}`);
}

async function runServerFileTransferE2E() {
  const plain = new Uint8Array(payloadSize);
  for (let index = 0; index < plain.length; index++) {
    plain[index] = (index * 29 + 11) & 0xff;
  }
  const file = new File([plain as unknown as BlobPart], "hypercord-server-e2e.bin", {
    type: "application/octet-stream",
  });
  const chunkCount = fileV2ChunkCount(file.size);
  const encryptedSize = fileV2EncryptedSize(file.size);
  const uploadId = await createUpload(encryptedSize, chunkCount);

  const uploaded = await uploadFileV2Chunks(file, key, fileId, (index, packet) =>
    uploadChunk(uploadId, index, packet),
  );
  assert(uploaded.encryptedSize === encryptedSize, "upload helper encrypted-size mismatch");
  assert(uploaded.chunkCount === chunkCount, "upload helper chunk-count mismatch");

  const completeResponse = await fetch(`/api/files/${uploadId}/complete`, { method: "POST" });
  assert(completeResponse.ok, `complete upload failed: ${completeResponse.status}`);
  const completed = await completeResponse.json() as { blob_id?: string };
  assert(completed.blob_id === uploadId, "completed blob ID mismatch");

  const metadata: FileTransferV2Metadata = {
    fileId,
    fileSize: plain.length,
    chunkCount,
    chunkSize: FILE_V2_PLAIN_CHUNK_BYTES,
  };
  const downloadResponse = await fetch(`/api/files/${completed.blob_id}`);
  assert(downloadResponse.ok && downloadResponse.body, "download response has no body");

  let offset = 0;
  let decryptedChunks = 0;
  const verifier = new WritableStream<Uint8Array>({
    write(chunk) {
      assert(offset + chunk.length <= plain.length, "decrypted stream exceeded declared size");
      for (let index = 0; index < chunk.length; index++) {
        if (chunk[index] !== plain[offset + index]) {
          throw new Error(`plaintext mismatch at byte ${offset + index}`);
        }
      }
      offset += chunk.length;
      decryptedChunks++;
      chunk.fill(0);
    },
  });
  const writer = verifier.getWriter();
  try {
    for await (const chunk of decryptFileV2Stream(downloadResponse.body, key, metadata)) {
      await writer.write(chunk);
    }
    await writer.close();
  } catch (error) {
    await writer.abort(error);
    throw error;
  }
  assert(offset === plain.length, `download produced ${offset} bytes; expected ${plain.length}`);
  assert(decryptedChunks === chunkCount, "decrypted chunk count mismatch");

  const wrongKey = new Uint8Array(32).fill(0x5a);
  const wrongKeyResponse = await fetch(`/api/files/${completed.blob_id}`);
  assert(wrongKeyResponse.ok && wrongKeyResponse.body, "wrong-key test download missing");
  await expectReject(async () => {
    for await (const chunk of decryptFileV2Stream(wrongKeyResponse.body!, wrongKey, metadata)) {
      chunk.fill(0);
    }
  }, "wrong-key download");
  wrongKey.fill(0);

  const abortSize = fileV2EncryptedSize(100);
  const abortCount = fileV2ChunkCount(100);
  const abortUploadId = await createUpload(abortSize, abortCount);
  const abortFile = new File([plain.subarray(0, 100) as unknown as BlobPart], "abort.bin");
  const abortIterator = encryptFileV2Chunks(abortFile, key, abortFileId)[Symbol.asyncIterator]();
  const firstAbortPacket = await abortIterator.next();
  assert(!firstAbortPacket.done && firstAbortPacket.value, "abort test did not produce its first packet");
  await uploadChunk(abortUploadId, 0, firstAbortPacket.value);
  firstAbortPacket.value.fill(0);
  await abortIterator.return?.(undefined);
  const abortResponse = await fetch(`/api/files/${abortUploadId}`, { method: "DELETE" });
  assert(abortResponse.ok, `abort request failed: ${abortResponse.status}`);
  const abortedDownload = await fetch(`/api/files/${abortUploadId}`);
  assert(abortedDownload.status === 404, "aborted upload remained downloadable");

  const result = {
    bytes: plain.length,
    encryptedBytes: encryptedSize,
    chunkCount,
    decryptedChunks,
    maxHttpChunkBytes: 4 * 1024 * 1024,
    wrongKeyRejected: true,
    incompleteUploadAborted: true,
    uploadId,
    abortUploadId,
  };
  plain.fill(0);
  key.fill(0);
  document.querySelector<HTMLElement>("#status")!.textContent = "PASS";
  return result;
}

Object.assign(window, { runServerFileTransferE2E });
