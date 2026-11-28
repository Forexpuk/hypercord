import { deriveSubkey } from "../../src/lib/crypto";
import {
  decodeP2PChunk,
  encodeP2PChunk,
  parseP2PFileMetadata,
  P2P_ENCRYPTED_CHUNK_OVERHEAD,
  MAX_P2P_CHUNK_BYTES,
} from "../../src/lib/p2p-file-transfer";

interface Inbox {
  next<T>(predicate: (value: unknown) => value is T, timeoutMs?: number): Promise<T>;
}

function createInbox(channel: RTCDataChannel): Inbox {
  const queued: unknown[] = [];
  const waiters: Array<{
    predicate: (value: unknown) => boolean;
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: number;
  }> = [];

  channel.onmessage = (event) => {
    const value = typeof event.data === "string" ? JSON.parse(event.data) as unknown : event.data;
    const index = waiters.findIndex((waiter) => waiter.predicate(value));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      window.clearTimeout(waiter.timer);
      waiter.resolve(value);
    } else {
      queued.push(value);
    }
  };

  return {
    next<T>(predicate: (value: unknown) => value is T, timeoutMs = 10_000): Promise<T> {
      const index = queued.findIndex(predicate);
      if (index >= 0) return Promise.resolve(queued.splice(index, 1)[0] as T);
      return new Promise<T>((resolve, reject) => {
        const waiter = {
          predicate,
          resolve: (value: unknown) => resolve(value as T),
          reject,
          timer: window.setTimeout(() => {
            const current = waiters.indexOf(waiter);
            if (current >= 0) waiters.splice(current, 1);
            reject(new Error(`Timed out waiting for a DataChannel message after ${timeoutMs} ms`));
          }, timeoutMs),
        };
        waiters.push(waiter);
      });
    },
  };
}

function isControlMessage(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !(value instanceof ArrayBuffer);
}

function waitForOpen(channel: RTCDataChannel): Promise<void> {
  if (channel.readyState === "open") return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("RTCDataChannel did not open")), 15_000);
    channel.addEventListener("open", () => {
      window.clearTimeout(timer);
      resolve();
    }, { once: true });
    channel.addEventListener("close", () => {
      window.clearTimeout(timer);
      reject(new Error("RTCDataChannel closed before opening"));
    }, { once: true });
  });
}

async function createLocalPeerPair(): Promise<{
  sender: RTCDataChannel;
  receiver: RTCDataChannel;
  senderPeer: RTCPeerConnection;
  receiverPeer: RTCPeerConnection;
}> {
  const senderPeer = new RTCPeerConnection({ iceServers: [] });
  const receiverPeer = new RTCPeerConnection({ iceServers: [] });
  const pendingSenderCandidates: RTCIceCandidate[] = [];
  const pendingReceiverCandidates: RTCIceCandidate[] = [];
  let senderRemoteDescriptionSet = false;
  let receiverRemoteDescriptionSet = false;
  let resolveReceiverChannel: ((channel: RTCDataChannel) => void) | null = null;
  const receiverChannelReady = new Promise<RTCDataChannel>((resolve) => {
    resolveReceiverChannel = resolve;
  });

  const sender = senderPeer.createDataChannel("files", { ordered: true });
  sender.binaryType = "arraybuffer";
  receiverPeer.ondatachannel = (event) => {
    event.channel.binaryType = "arraybuffer";
    resolveReceiverChannel?.(event.channel);
    resolveReceiverChannel = null;
  };
  senderPeer.onicecandidate = (event) => {
    if (!event.candidate) return;
    if (receiverRemoteDescriptionSet) {
      void receiverPeer.addIceCandidate(event.candidate);
    } else {
      pendingSenderCandidates.push(event.candidate);
    }
  };
  receiverPeer.onicecandidate = (event) => {
    if (!event.candidate) return;
    if (senderRemoteDescriptionSet) {
      void senderPeer.addIceCandidate(event.candidate);
    } else {
      pendingReceiverCandidates.push(event.candidate);
    }
  };

  const offer = await senderPeer.createOffer();
  await senderPeer.setLocalDescription(offer);
  await receiverPeer.setRemoteDescription(senderPeer.localDescription!);
  receiverRemoteDescriptionSet = true;
  for (const candidate of pendingSenderCandidates.splice(0)) {
    await receiverPeer.addIceCandidate(candidate);
  }

  const answer = await receiverPeer.createAnswer();
  await receiverPeer.setLocalDescription(answer);
  await senderPeer.setRemoteDescription(receiverPeer.localDescription!);
  senderRemoteDescriptionSet = true;
  for (const candidate of pendingReceiverCandidates.splice(0)) {
    await senderPeer.addIceCandidate(candidate);
  }

  await waitForOpen(sender);
  const receiver = await receiverChannelReady;
  await waitForOpen(receiver);
  return { sender, receiver, senderPeer, receiverPeer };
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function waitForDrain(channel: RTCDataChannel): Promise<void> {
  channel.bufferedAmountLowThreshold = 128 * 1024;
  if (channel.bufferedAmount <= 256 * 1024) return;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      channel.removeEventListener("bufferedamountlow", onLow);
      channel.removeEventListener("close", onClose);
      if (error) reject(error);
      else resolve();
    };
    const onLow = () => finish();
    const onClose = () => finish(new Error("DataChannel closed while waiting for backpressure to clear"));
    const timer = window.setTimeout(() => finish(new Error("DataChannel backpressure did not clear")), 30_000);
    channel.addEventListener("bufferedamountlow", onLow);
    channel.addEventListener("close", onClose);
    if (channel.bufferedAmount <= channel.bufferedAmountLowThreshold) finish();
  });
}

async function runTransfer(
  sender: RTCDataChannel,
  receiver: RTCDataChannel,
  senderInbox: Inbox,
  receiverInbox: Inbox,
  key: Uint8Array,
  transferId: string,
  source: Uint8Array,
): Promise<void> {
  const name = `e2e-${transferId}.bin`;
  sender.send(JSON.stringify({
    type: "file.meta",
    version: 2,
    key_epoch: 4,
    id: transferId,
    name,
    size: source.byteLength,
    mime: "application/octet-stream",
  }));

  const offer = await receiverInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.meta",
  );
  const metadata = parseP2PFileMetadata(offer);
  if (!metadata || metadata.id !== transferId || metadata.size !== source.byteLength) {
    throw new Error("Receiver rejected valid version 2 metadata");
  }
  receiver.send(JSON.stringify({ type: "file.accept", version: 2, id: transferId }));
  const accepted = await senderInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.accept",
  );
  if (accepted.id !== transferId || accepted.version !== 2) throw new Error("Sender did not receive version 2 acceptance");

  let received = 0;
  let backpressureWaits = 0;
  let maxBufferedAmount = 0;
  const destination = new Uint8Array(source.byteLength);
  for (let offset = 0; offset < source.byteLength; offset += MAX_P2P_CHUNK_BYTES) {
    if (sender.bufferedAmount > 256 * 1024) backpressureWaits++;
    await waitForDrain(sender);
    const end = Math.min(source.byteLength, offset + MAX_P2P_CHUNK_BYTES);
    const plain = source.slice(offset, end);
    const packet = encodeP2PChunk(key, transferId, offset, plain);
    plain.fill(0);
    if (packet.byteLength > P2P_ENCRYPTED_CHUNK_OVERHEAD + MAX_P2P_CHUNK_BYTES || packet.byteLength > 65_536) {
      throw new Error(`Encoded SCTP packet is too large: ${packet.byteLength}`);
    }
    sender.send(packet.buffer as ArrayBuffer);
    maxBufferedAmount = Math.max(maxBufferedAmount, sender.bufferedAmount);
  }
  if (source.byteLength > 0 && backpressureWaits === 0) {
    throw new Error("E2E fixture did not exercise DataChannel backpressure");
  }
  await waitForDrain(sender);

  for (let offset = 0; offset < source.byteLength; offset += MAX_P2P_CHUNK_BYTES) {
    const incoming = await receiverInbox.next<ArrayBuffer>((value): value is ArrayBuffer => value instanceof ArrayBuffer);
    const decoded = decodeP2PChunk(key, transferId, new Uint8Array(incoming), received, source.byteLength);
    destination.set(decoded, received);
    received += decoded.byteLength;
    decoded.fill(0);
  }

  sender.send(JSON.stringify({ type: "file.done", id: transferId }));
  const done = await receiverInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.done",
  );
  if (done.id !== transferId || received !== source.byteLength || !equalBytes(source, destination)) {
    throw new Error("Received file bytes do not match the source");
  }
  receiver.send(JSON.stringify({ type: "file.complete", id: transferId, ok: true, size: received }));
  const completed = await senderInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.complete",
  );
  if (completed.id !== transferId || completed.ok !== true || completed.size !== source.byteLength) {
    throw new Error("Sender did not receive a valid completion acknowledgement");
  }
  if (source.byteLength > 0 && maxBufferedAmount <= 256 * 1024) {
    throw new Error(`Expected to exercise buffered sending, peak was ${maxBufferedAmount}`);
  }
}

async function runNegativeCases(
  sender: RTCDataChannel,
  receiver: RTCDataChannel,
  senderInbox: Inbox,
  receiverInbox: Inbox,
  key: Uint8Array,
): Promise<void> {
  sender.send(JSON.stringify({ type: "file.meta", version: 1, key_epoch: 4, id: "legacy-1", name: "old.bin", size: 1 }));
  const legacy = await receiverInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.meta",
  );
  if (parseP2PFileMetadata(legacy) !== null) throw new Error("Version 1 metadata was accepted");
  receiver.send(JSON.stringify({ type: "file.reject", id: "legacy-1" }));
  const legacyRejected = await senderInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.reject",
  );
  if (legacyRejected.id !== "legacy-1") throw new Error("Legacy rejection was not correlated to its transfer");

  const transferId = "tamper-1";
  sender.send(JSON.stringify({ type: "file.meta", version: 2, key_epoch: 4, id: transferId, name: "tampered.bin", size: 4 }));
  await receiverInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.meta",
  );
  receiver.send(JSON.stringify({ type: "file.accept", version: 2, id: transferId }));
  await senderInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.accept",
  );

  const packet = encodeP2PChunk(key, transferId, 0, new Uint8Array([1, 2, 3, 4]));
  packet[packet.byteLength - 1] ^= 0x80;
  sender.send(packet.buffer as ArrayBuffer);
  const incoming = await receiverInbox.next<ArrayBuffer>((value): value is ArrayBuffer => value instanceof ArrayBuffer);
  let rejected = false;
  try {
    decodeP2PChunk(key, transferId, new Uint8Array(incoming), 0, 4);
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error("Tampered chunk passed AEAD authentication");
  receiver.send(JSON.stringify({ type: "file.cancel", id: transferId }));
  const cancelled = await senderInbox.next<Record<string, unknown>>(
    (value): value is Record<string, unknown> => isControlMessage(value) && value.type === "file.cancel",
  );
  if (cancelled.id !== transferId) throw new Error("Tamper cancellation was not correlated to the transfer");
}

async function runP2PDataChannelE2E(): Promise<{ passed: string[]; maxMessageSize: number | null }> {
  const { sender, receiver, senderPeer, receiverPeer } = await createLocalPeerPair();
  const senderInbox = createInbox(sender);
  const receiverInbox = createInbox(receiver);
  const roomKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const fileKey = deriveSubkey(roomKey, "hc_p2p01", 4);
  const passed: string[] = [];
  try {
    const source = Uint8Array.from({ length: 2 * 1024 * 1024 + 137 }, (_, i) => (i * 31 + 17) & 0xff);
    await runTransfer(sender, receiver, senderInbox, receiverInbox, fileKey, "large-transfer-1", source);
    passed.push("2 MiB multi-chunk transfer over a real local RTCPeerConnection");

    await runTransfer(sender, receiver, senderInbox, receiverInbox, fileKey, "empty-transfer-1", new Uint8Array(0));
    passed.push("zero-byte transfer and completion acknowledgement");

    await runNegativeCases(sender, receiver, senderInbox, receiverInbox, fileKey);
    passed.push("legacy-version rejection and tampered-chunk cancellation");

    const maxMessageSize = senderPeer.sctp?.maxMessageSize ?? null;
    return { passed, maxMessageSize };
  } finally {
    fileKey.fill(0);
    sender.close();
    receiver.close();
    senderPeer.close();
    receiverPeer.close();
  }
}

Object.assign(window, { runP2PDataChannelE2E });
