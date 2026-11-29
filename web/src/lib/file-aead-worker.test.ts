import { beforeAll, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";

import {
  attachFileAeadWorker,
  type FileAeadWorkerRequest,
  type FileAeadWorkerResponse,
} from "./file-aead-worker";
import { FileAeadWorkerSession } from "./file-aead-worker-client";

beforeAll(() => {
  vi.stubGlobal("crypto", webcrypto);
});

describe("file AEAD worker", () => {
  it("uses transferable buffers through the worker session client", async () => {
    class InProcessWorker {
      private readonly listeners = new Map<string, Array<(event: MessageEvent) => void>>();
      private readonly scope = {
        onmessage: null as ((event: { data: FileAeadWorkerRequest }) => void) | null,
        postMessage: (response: FileAeadWorkerResponse, transfer: Transferable[] = []) => {
          const cloned = structuredClone(response, { transfer });
          queueMicrotask(() => {
            for (const listener of this.listeners.get("message") || []) {
              listener({ data: cloned } as MessageEvent);
            }
          });
        },
      };

      constructor() {
        attachFileAeadWorker(this.scope);
      }

      addEventListener(type: string, listener: (event: MessageEvent) => void): void {
        const listeners = this.listeners.get(type) || [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
      }

      postMessage(message: FileAeadWorkerRequest, transfer: Transferable[] = []): void {
        const cloned = structuredClone(message, { transfer });
        this.scope.onmessage?.({ data: cloned });
      }

      terminate(): void {}
    }

    vi.stubGlobal("Worker", InProcessWorker);
    const key = Uint8Array.from({ length: 32 }, (_, index) => index + 10);
    const plaintext = new TextEncoder().encode("worker session");
    const aad = new TextEncoder().encode("file metadata");
    const session = await FileAeadWorkerSession.create(key);
    try {
      const packet = await session.encrypt(plaintext.slice(), aad.slice());
      const decrypted = await session.decrypt(packet.slice(), aad.slice());
      expect(decrypted).toEqual(plaintext);
    } finally {
      await session.close();
    }
    await expect(session.encrypt(plaintext.slice(), aad.slice())).rejects.toThrow(/closed/);
    vi.unstubAllGlobals();
  });

  it("encrypts and decrypts transferred chunks and zeroes worker inputs", () => {
    const responses: FileAeadWorkerResponse[] = [];
    const scope = {
      onmessage: null as ((event: { data: FileAeadWorkerRequest }) => void) | null,
      postMessage: (response: FileAeadWorkerResponse) => responses.push(response),
    };
    attachFileAeadWorker(scope);

    const keyBuffer = Uint8Array.from({ length: 32 }, (_, index) => index + 1).buffer;
    scope.onmessage?.({ data: { kind: "init", id: 0, key: keyBuffer } });
    expect(responses.pop()).toEqual({ kind: "result", id: 0 });

    const plaintext = new TextEncoder().encode("worker-encrypted file chunk");
    const plaintextBuffer = plaintext.slice().buffer;
    const aad = new TextEncoder().encode("file-v2|0");
    const aadBuffer = aad.slice().buffer;
    scope.onmessage?.({
      data: {
        kind: "encrypt",
        id: 1,
        plaintext: plaintextBuffer,
        aad: aadBuffer,
      },
    });
    expect(Array.from(new Uint8Array(plaintextBuffer))).toEqual(
      new Array(plaintext.length).fill(0),
    );
    expect(Array.from(new Uint8Array(aadBuffer))).toEqual(new Array(aad.length).fill(0));
    const encrypted = responses.pop();
    expect(encrypted?.kind).toBe("result");
    if (!encrypted || encrypted.kind !== "result" || !encrypted.value) {
      throw new Error("Worker did not return encrypted bytes.");
    }

    const decryptResponses: FileAeadWorkerResponse[] = [];
    const decryptScope = {
      onmessage: null as ((event: { data: FileAeadWorkerRequest }) => void) | null,
      postMessage: (response: FileAeadWorkerResponse) => decryptResponses.push(response),
    };
    attachFileAeadWorker(decryptScope);
    const receiverKey = Uint8Array.from({ length: 32 }, (_, index) => index + 1).buffer;
    decryptScope.onmessage?.({ data: { kind: "init", id: 0, key: receiverKey } });
    decryptResponses.pop();
    const packetBuffer = encrypted.value;
    const decryptAad = new TextEncoder().encode("file-v2|0");
    const decryptAadBuffer = decryptAad.slice().buffer;
    decryptScope.onmessage?.({
      data: {
        kind: "decrypt",
        id: 2,
        packet: packetBuffer,
        aad: decryptAadBuffer,
      },
    });
    expect(Array.from(new Uint8Array(packetBuffer))).toEqual(
      new Array(new Uint8Array(encrypted.value).length).fill(0),
    );
    expect(Array.from(new Uint8Array(decryptAadBuffer))).toEqual(
      new Array(decryptAad.length).fill(0),
    );
    const decrypted = decryptResponses.pop();
    expect(decrypted?.kind).toBe("result");
    if (!decrypted || decrypted.kind !== "result" || !decrypted.value) {
      throw new Error("Worker did not return decrypted bytes.");
    }
    expect(new Uint8Array(decrypted.value)).toEqual(plaintext);
    const receiverKeyBytes = new Uint8Array(receiverKey);
    decryptScope.onmessage?.({ data: { kind: "dispose", id: 3 } });
    expect(receiverKeyBytes.every((value) => value === 0)).toBe(true);
    expect(decryptResponses.pop()).toEqual({ kind: "result", id: 3 });
  });

  it("fails closed when a chunk fails authentication", () => {
    const responses: FileAeadWorkerResponse[] = [];
    const scope = {
      onmessage: null as ((event: { data: FileAeadWorkerRequest }) => void) | null,
      postMessage: (response: FileAeadWorkerResponse) => responses.push(response),
    };
    attachFileAeadWorker(scope);
    scope.onmessage?.({
      data: {
        kind: "init",
        id: 0,
        key: Uint8Array.from({ length: 32 }, (_, index) => index).buffer,
      },
    });
    responses.pop();
    scope.onmessage?.({
      data: {
        kind: "decrypt",
        id: 1,
        packet: new Uint8Array(40).buffer,
        aad: new Uint8Array(0).buffer,
      },
    });
    expect(responses.pop()).toEqual({
      kind: "error",
      id: 1,
      message: "File chunk encryption or authentication failed.",
    });
  });
});
