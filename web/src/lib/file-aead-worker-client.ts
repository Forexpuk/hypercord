import type {
  FileAeadWorkerRequest,
  FileAeadWorkerResponse,
} from "./file-aead-worker";

const WORKER_REQUEST_TIMEOUT_MS = 30_000;
const WORKER_DISPOSE_TIMEOUT_MS = 250;
const MAX_ACTIVE_FILE_AEAD_WORKERS = 2;
const MAX_QUEUED_FILE_AEAD_WORKERS = 8;

let activeWorkerCount = 0;
const workerSlotWaiters: Array<() => void> = [];

async function acquireWorkerSlot(): Promise<void> {
  if (activeWorkerCount < MAX_ACTIVE_FILE_AEAD_WORKERS) {
    activeWorkerCount += 1;
    return;
  }
  if (workerSlotWaiters.length >= MAX_QUEUED_FILE_AEAD_WORKERS) {
    throw new Error("Too many encrypted file transfers are already active.");
  }
  await new Promise<void>((resolve) => workerSlotWaiters.push(resolve));
}

function releaseWorkerSlot(): void {
  const next = workerSlotWaiters.shift();
  if (next) next();
  else activeWorkerCount = Math.max(0, activeWorkerCount - 1);
}

type FileAeadWorkerCommand =
  | { kind: "init"; key: ArrayBuffer }
  | { kind: "encrypt"; plaintext: ArrayBuffer; aad: ArrayBuffer }
  | { kind: "decrypt"; packet: ArrayBuffer; aad: ArrayBuffer }
  | { kind: "dispose" };

interface PendingRequest {
  resolve(value: ArrayBuffer | undefined): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}

function transferableBuffer(bytes: Uint8Array): ArrayBuffer {
  if (
    bytes.buffer instanceof ArrayBuffer &&
    bytes.byteOffset === 0 &&
    bytes.byteLength === bytes.buffer.byteLength
  ) {
    return bytes.buffer;
  }
  const copy = bytes.slice();
  bytes.fill(0);
  return copy.buffer as ArrayBuffer;
}

export class FileAeadWorkerSession {
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 0;
  private closed = false;
  private slotReleased = false;

  private constructor(private readonly worker: Worker) {
    this.worker.addEventListener("message", this.handleMessage);
    this.worker.addEventListener("error", this.handleWorkerError);
    this.worker.addEventListener("messageerror", this.handleWorkerError);
  }

  static async create(key: Uint8Array): Promise<FileAeadWorkerSession> {
    await acquireWorkerSlot();
    let session: FileAeadWorkerSession | null = null;
    try {
      const worker = new Worker(
        new URL("./file-aead-worker.ts", import.meta.url),
        { type: "module", name: "hypercord-file-aead" },
      );
      session = new FileAeadWorkerSession(worker);
      const keyCopy = key.slice();
      await session.request(
        { kind: "init", key: keyCopy.buffer as ArrayBuffer },
        [keyCopy.buffer as ArrayBuffer],
      );
      return session;
    } catch (error) {
      if (session) await session.close();
      else releaseWorkerSlot();
      throw error;
    }
  }

  async encrypt(plaintext: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
    const plaintextBuffer = transferableBuffer(plaintext);
    const aadBuffer = transferableBuffer(aad);
    const value = await this.request(
      {
        kind: "encrypt",
        plaintext: plaintextBuffer,
        aad: aadBuffer,
      },
      [plaintextBuffer, aadBuffer],
    );
    if (!value) throw new Error("File encryption worker returned no packet.");
    return new Uint8Array(value);
  }

  async decrypt(packet: Uint8Array, aad: Uint8Array): Promise<Uint8Array> {
    const packetBuffer = transferableBuffer(packet);
    const aadBuffer = transferableBuffer(aad);
    const value = await this.request(
      {
        kind: "decrypt",
        packet: packetBuffer,
        aad: aadBuffer,
      },
      [packetBuffer, aadBuffer],
    );
    if (!value) throw new Error("File decryption worker returned no plaintext.");
    return new Uint8Array(value);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    let disposeTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.request({ kind: "dispose" }, []),
        new Promise<void>((resolve) => {
          disposeTimeout = setTimeout(resolve, WORKER_DISPOSE_TIMEOUT_MS);
        }),
      ]);
    } catch {
      // Worker termination must not mask a transfer or authentication error.
    } finally {
      if (disposeTimeout) clearTimeout(disposeTimeout);
      this.closed = true;
      this.worker.terminate();
      this.rejectPending(new Error("File encryption worker was closed."));
      if (!this.slotReleased) {
        this.slotReleased = true;
        releaseWorkerSlot();
      }
    }
  }

  private readonly handleMessage = (event: MessageEvent<FileAeadWorkerResponse>) => {
    const pending = this.pending.get(event.data.id);
    if (!pending) return;
    clearTimeout(pending.timeout);
    this.pending.delete(event.data.id);
    if (event.data.kind === "error") {
      pending.reject(new Error(event.data.message));
      return;
    }
    pending.resolve(event.data.value);
  };

  private readonly handleWorkerError = () => {
    this.rejectPending(new Error("File encryption worker failed."));
  };

  private request(
    command: FileAeadWorkerCommand,
    transfer: Transferable[],
  ): Promise<ArrayBuffer | undefined> {
    if (this.closed) return Promise.reject(new Error("File encryption worker is closed."));
    const id = this.nextId++;
    const message = { ...command, id } as FileAeadWorkerRequest;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("File encryption worker timed out."));
      }, WORKER_REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timeout });
      try {
        this.worker.postMessage(message, transfer);
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error("File encryption worker request failed."));
      }
    });
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

export async function createFileAeadWorkerSession(
  key: Uint8Array,
): Promise<FileAeadWorkerSession | null> {
  if (typeof Worker === "undefined") {
    if (typeof window !== "undefined") {
      throw new Error("Web Workers are required for encrypted file transfers.");
    }
    return null;
  }
  return FileAeadWorkerSession.create(key);
}
