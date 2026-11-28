import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { describe, expect, it } from "vitest";

import {
  authPublicKey,
  b64uDecode,
  b64uEncode,
  decryptBundle,
  decryptAeadBytes,
  decryptLegacyLoginBundle,
  deriveKekFromPassword,
  decryptFileBytes,
  decryptMessage,
  decryptSignal,
  deriveSubkey,
  encryptBundle,
  encryptAeadBytes,
  encryptFileBytes,
  encryptMessage,
  encryptSignal,
  generateBundle,
  identityPublicKey,
  randomBytes,
  safeUUID,
  safetyCode,
  sealRoomKey,
  unsealRoomKey,
} from "./crypto";

const bytes = (start: number, length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (start + index) & 0xff);

const flipFirstCharacter = (value: string): string =>
  `${value[0] === "A" ? "B" : "A"}${value.slice(1)}`;

describe("web cryptography", () => {
  it("encodes and decodes unpadded base64url without changing bytes", () => {
    const input = bytes(0, 255);
    expect(b64uDecode(b64uEncode(input))).toEqual(input);
  });

  it("generates independent key material and stable public keys", () => {
    const first = generateBundle();
    const second = generateBundle();

    expect(b64uDecode(first.auth_seed)).toHaveLength(32);
    expect(b64uDecode(first.identity_seed)).toHaveLength(32);
    expect(first.auth_seed).not.toBe(second.auth_seed);
    expect(first.identity_seed).not.toBe(second.identity_seed);
    expect(authPublicKey(first)).toHaveLength(32);
    expect(identityPublicKey(first)).toHaveLength(32);
    expect(authPublicKey(first)).toEqual(authPublicKey(first));
    expect(identityPublicKey(first)).toEqual(identityPublicKey(first));
  });

  it("matches the cross-client XChaCha20-Poly1305 interoperability vector", () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const nonce = Uint8Array.from({ length: 24 }, (_, i) => i + 33);
    const plain = new TextEncoder().encode("HyperCord cross-client P2P chunk test");
    const aad = new TextEncoder().encode("p2p|transfer-1|0");
    const encrypted = xchacha20poly1305(key, nonce, aad).encrypt(plain);
    expect(Array.from(encrypted).map((value) => value.toString(16).padStart(2, "0")).join(""))
      .toBe("8ef96eed590edaaf3a7b86ef0233c87664e48ac519b26d3e5b4913a5a74f4fe38994fc6d2c875ad9a5104e30d95f0863566e522a10");
    expect(xchacha20poly1305(key, nonce, aad).decrypt(encrypted)).toEqual(plain);
  });

  it("round-trips XChaCha20-Poly1305 byte packets and authenticates AAD", () => {
    const key = bytes(10, 32);
    const plain = bytes(64, 1024);
    const aad = new TextEncoder().encode("p2p|65536");
    const packet = encryptAeadBytes(key, plain, aad);

    expect(packet).toHaveLength(24 + plain.length + 16);
    expect(decryptAeadBytes(key, packet, aad)).toEqual(plain);
    expect(() => decryptAeadBytes(key, packet, new TextEncoder().encode("p2p|0"))).toThrow();
    const tampered = packet.slice();
    tampered[tampered.length - 1] ^= 1;
    expect(() => decryptAeadBytes(key, tampered, aad)).toThrow();
    expect(() => decryptAeadBytes(key, packet.subarray(0, 39), aad)).toThrow(/truncated/);
  });

  it("round-trips encrypted key bundles and rejects wrong keys or modified ciphertext", () => {
    const bundle = generateBundle(bytes(64, 32));
    const key = bytes(0, 32);
    const encrypted = encryptBundle(bundle, key);

    expect(decryptBundle(encrypted, key)).toEqual(bundle);
    expect(() => decryptBundle(encrypted, bytes(1, 32))).toThrow();

    const envelope = JSON.parse(encrypted) as { n: string; c: string };
    envelope.c = flipFirstCharacter(envelope.c);
    expect(() => decryptBundle(JSON.stringify(envelope), key)).toThrow();
  });

  it("derives the P2P file key identically to the Flutter client", () => {
    const roomKey = bytes(1, 32);
    const key = deriveSubkey(roomKey, "hc_p2p01", 4, new TextEncoder().encode("transfer-1"));
    const otherTransferKey = deriveSubkey(roomKey, "hc_p2p01", 4, new TextEncoder().encode("transfer-2"));
    expect(Array.from(key).map((value) => value.toString(16).padStart(2, "0")).join(""))
      .toBe("9f0b9751f8139593f76452ec999bd9bb9c3b0a7a02eb0c572ab375db4a6c0594");
    expect(otherTransferKey).not.toEqual(key);
  });

  it("derives a deterministic Argon2id KEK with the cross-client parameters", async () => {
    const salt = Uint8Array.from({ length: 16 }, (_, i) => i);
    const first = await deriveKekFromPassword("correct horse battery staple", salt);
    const second = await deriveKekFromPassword("correct horse battery staple", salt);
    expect(first).toHaveLength(32);
    expect(Array.from(first).map((v) => v.toString(16).padStart(2, "0")).join("")).toBe(
      "0d1a3c6523c8f06e4e0af9c515aa5b5448cfebd6838f2d52c3d8b6ef8ddc3c2e",
    );
    expect(first).toEqual(second);
    expect(Array.from(await deriveKekFromPassword("different password material", salt))).not.toEqual(Array.from(first));
    await expect(deriveKekFromPassword("short", salt)).rejects.toThrow(/12–128/);
    await expect(deriveKekFromPassword("correct horse battery staple", new Uint8Array(15))).rejects.toThrow(/salt length/);
  });

  it("fails closed when a legacy login has no server-wrapped bundle key", () => {
    const bundle = generateBundle(bytes(64, 32));
    const syncKey = bytes(32, 32);
    const encrypted = encryptBundle(bundle, syncKey);
    const syncKeyB64 = b64uEncode(syncKey);

    expect(decryptLegacyLoginBundle(encrypted, syncKeyB64)).toEqual(bundle);
    expect(() => decryptLegacyLoginBundle(encrypted, "")).toThrow(/refusing to generate replacement identity keys/);
    expect(() => decryptLegacyLoginBundle(encrypted, undefined)).toThrow(/refusing to generate replacement identity keys/);
    expect(() => decryptLegacyLoginBundle(encrypted, b64uEncode(bytes(33, 32)))).toThrow();
  });

  it("seals a room key to the recipient identity and authenticates the envelope", () => {
    const recipient = generateBundle();
    const roomKey = bytes(64, 32);
    const sealed = sealRoomKey(roomKey, identityPublicKey(recipient));

    expect(unsealRoomKey(sealed, recipient)).toEqual(roomKey);

    const envelope = JSON.parse(sealed) as { epk: string; n: string; c: string };
    envelope.c = flipFirstCharacter(envelope.c);
    expect(() => unsealRoomKey(JSON.stringify(envelope), recipient)).toThrow();
  });

  it("authenticates message identity, sender device, epoch, and ciphertext", () => {
    const roomKey = bytes(96, 32);
    const message = encryptMessage(roomKey, "message-1", "device-1", 7, {
      text: "HyperCord E2EE regression test",
      metadata: { replyTo: "message-0" },
    });

    expect(
      decryptMessage(
        roomKey,
        "message-1",
        "device-1",
        7,
        message.ciphertext,
        message.nonce,
      ),
    ).toEqual({ text: "HyperCord E2EE regression test", metadata: { replyTo: "message-0" } });

    for (const [messageId, deviceId, epoch] of [
      ["message-2", "device-1", 7],
      ["message-1", "device-2", 7],
      ["message-1", "device-1", 8],
    ] as const) {
      expect(() =>
        decryptMessage(
          roomKey,
          messageId,
          deviceId,
          epoch,
          message.ciphertext,
          message.nonce,
        ),
      ).toThrow();
    }

    expect(() =>
      decryptMessage(
        bytes(97, 32),
        "message-1",
        "device-1",
        7,
        message.ciphertext,
        message.nonce,
      ),
    ).toThrow();
    expect(() =>
      decryptMessage(
        roomKey,
        "message-1",
        "device-1",
        7,
        flipFirstCharacter(message.ciphertext),
        message.nonce,
      ),
    ).toThrow();
  });

  it("authenticates call signalling metadata and payload", () => {
    const roomKey = bytes(128, 32);
    const signal = encryptSignal(roomKey, "call-1", "device-1", 42, {
      type: "candidate",
      candidate: "candidate:example",
    });

    expect(
      decryptSignal(roomKey, "call-1", "device-1", 42, signal.blob, signal.nonce),
    ).toEqual({ type: "candidate", candidate: "candidate:example" });
    expect(() =>
      decryptSignal(roomKey, "call-2", "device-1", 42, signal.blob, signal.nonce),
    ).toThrow();
    expect(() =>
      decryptSignal(roomKey, "call-1", "device-2", 42, signal.blob, signal.nonce),
    ).toThrow();
    expect(() =>
      decryptSignal(roomKey, "call-1", "device-1", 43, signal.blob, signal.nonce),
    ).toThrow();
  });

  it("encrypts file bytes with an authenticated nonce prefix", () => {
    const key = bytes(160, 32);
    const plain = new TextEncoder().encode("encrypted attachment contents");
    const packet = encryptFileBytes(key, plain);

    expect(packet).toHaveLength(24 + plain.length + 16);
    expect(decryptFileBytes(key, packet)).toEqual(plain);
    expect(() => decryptFileBytes(bytes(161, 32), packet)).toThrow();

    const modified = packet.slice();
    modified[modified.length - 1] ^= 0x01;
    expect(() => decryptFileBytes(key, modified)).toThrow();
    expect(() => decryptFileBytes(key, new Uint8Array())).toThrow();
  });

  it("derives context-separated subkeys and a stable safety code", () => {
    const roomKey = bytes(192, 32);
    const messageKey = deriveSubkey(roomKey, "hc_msg01", 1);
    const signalKey = deriveSubkey(roomKey, "hc_sig01", 2);

    expect(messageKey).toHaveLength(32);
    expect(signalKey).toHaveLength(32);
    expect(messageKey).not.toEqual(signalKey);
    expect(deriveSubkey(roomKey, "hc_msg01", 1)).toEqual(messageKey);

    const code = safetyCode(roomKey);
    expect(code).toMatch(/^(\d{5} ){5}\d{5}$/);
    expect(safetyCode(roomKey)).toBe(code);
    expect(safetyCode(bytes(193, 32))).not.toBe(code);
  });

  it("generates RFC 4122 version 4 UUIDs and cryptographically random bytes", () => {
    expect(safeUUID()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(randomBytes(48)).toHaveLength(48);
  });
});
