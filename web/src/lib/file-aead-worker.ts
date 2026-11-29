import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";

type FileAeadWorkerCommand =
  | { kind: "init"; key: ArrayBuffer }
  | { kind: "encrypt"; plaintext: ArrayBuffer; aad: ArrayBuffer }
  | { kind: "decrypt"; packet: ArrayBuffer; aad: ArrayBuffer }
  | { kind: "dispose" };

export type FileAeadWorkerRequest = FileAeadWorkerCommand & { id: number };

export type FileAeadWorkerResponse =
  | { kind: "result"; id: number; value?: ArrayBuffer }
  | { kind: "error"; id: number; message: string };

interface FileAeadWorkerScope {
  onmessage: ((event: { data: FileAeadWorkerRequest }) => void) | null;
  postMessage(message: FileAeadWorkerResponse, transfer?: Transferable[]): void;
}

export function attachFileAeadWorker(scope: FileAeadWorkerScope): void {
  let key: Uint8Array | null = null;
  scope.onmessage = ({ data }) => {
    const respond = (response: FileAeadWorkerResponse, transfer?: Transferable[]) =>
      scope.postMessage(response, transfer);
    try {
      if (data.kind === "init") {
        const receivedKey = new Uint8Array(data.key);
        if (key || receivedKey.length !== 32) {
          receivedKey.fill(0);
          throw new Error("invalid_file_key");
        }
        key = receivedKey;
        respond({ kind: "result", id: data.id });
        return;
      }
      if (data.kind === "dispose") {
        key?.fill(0);
        key = null;
        respond({ kind: "result", id: data.id });
        return;
      }
      if (!key) throw new Error("file_key_not_initialized");

      const aad = new Uint8Array(data.aad);
      if (data.kind === "encrypt") {
        const plaintext = new Uint8Array(data.plaintext);
        let packet: Uint8Array | null = null;
        try {
          const nonce = crypto.getRandomValues(new Uint8Array(24));
          const ciphertext = xchacha20poly1305(key, nonce, aad).encrypt(plaintext);
          packet = new Uint8Array(nonce.length + ciphertext.length);
          packet.set(nonce);
          packet.set(ciphertext, nonce.length);
          const value = packet.buffer as ArrayBuffer;
          respond({ kind: "result", id: data.id, value }, [value]);
          packet = null;
        } finally {
          plaintext.fill(0);
          aad.fill(0);
          packet?.fill(0);
        }
        return;
      }

      const packet = new Uint8Array(data.packet);
      let plaintext: Uint8Array | null = null;
      try {
        if (packet.length < 40) throw new Error("truncated_file_packet");
        plaintext = xchacha20poly1305(
          key,
          packet.subarray(0, 24),
          aad,
        ).decrypt(packet.subarray(24));
        const value = plaintext.buffer as ArrayBuffer;
        respond({ kind: "result", id: data.id, value }, [value]);
        plaintext = null;
      } finally {
        packet.fill(0);
        aad.fill(0);
        plaintext?.fill(0);
      }
    } catch {
      respond({
        kind: "error",
        id: data.id,
        message: "File chunk encryption or authentication failed.",
      });
    }
  };
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  attachFileAeadWorker(self as unknown as FileAeadWorkerScope);
}
