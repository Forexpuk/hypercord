import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { describe, expect, it } from "vitest";

import {
  authPublicKey,
  collectRoomKeyEpochGrantProofs,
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
  hashRoomKeyEpochTransition,
  getSignedRoomKeyEpochs,
  hasVerifiedRoomKeyEpochGrantProof,
  identityPublicKey,
  randomBytes,
  roomKeyEnvelopeHash,
  roomKeyEnvelopeHashMatches,
  sha256Hex,
  safeUUID,
  safetyCode,
  sealRoomKey,
  signRoomKeyEpochTransition,
  verifyRoomKeyEpochCommitProof,
  unsealRoomKey,
} from "./crypto";

const bytes = (start: number, length: number): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (start + index) & 0xff);

const flipFirstCharacter = (value: string): string =>
  `${value[0] === "A" ? "B" : "A"}${value.slice(1)}`;

describe("web cryptography", () => {
  it("computes stable SHA-256 hex digests for encrypted envelope reconciliation", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(() => sha256Hex("")).toThrow();
  });

  it("matches the Go canonical Ed25519 room-key epoch transition signature vector", () => {
    const seed = bytes(0, 32);
    const bundle = { ...generateBundle(), auth_seed: b64uEncode(seed) };
    const recipients = [
      { epoch: 3, recipientType: "mcp" as const, recipientId: "mcp-key-2", encryptedRoomKey: '{"v":3,"c":"mcp-envelope"}' },
      { epoch: 1, recipientType: "user" as const, recipientId: "user-old", encryptedRoomKey: '{"v":3,"c":"history-envelope"}' },
      { epoch: 3, recipientType: "user" as const, recipientId: "user-admin", encryptedRoomKey: '{"v":3,"c":"admin-envelope"}' },
    ];
    const signature = signRoomKeyEpochTransition(
      bundle,
      "admin-123",
      "123e4567-e89b-42d3-a456-426614174000",
      2,
      recipients,
    );
    expect(hashRoomKeyEpochTransition(
      "admin-123", "123e4567-e89b-42d3-a456-426614174000", 2, recipients,
    )).toBe("c3e7e7df0fdd11a536bfabf4f9466d555e7d8f28323c1105fc04b338d4f0f286");
    expect(signature).toBe("Eqp9ivQOyQYdo-x1uNpSbt1wemE3DljZpEFTu2wiDMgO178I2fPhbXjamnnbtH2lG_W_9g8ZSyfHP6jOHjLaDw");
    expect(signRoomKeyEpochTransition(
      bundle,
      "admin-123",
      "123e4567-e89b-42d3-a456-426614174000",
      2,
      [recipients[2], recipients[0], recipients[1]],
    )).toBe(signature);
    expect(signRoomKeyEpochTransition(
      bundle,
      "admin-123",
      "123e4567-e89b-42d3-a456-426614174001",
      2,
      recipients,
    )).not.toBe(signature);
    const tampered = [...recipients];
    tampered[1] = { ...tampered[1], encryptedRoomKey: `${tampered[1].encryptedRoomKey}-tampered` };
    expect(signRoomKeyEpochTransition(
      bundle,
      "admin-123",
      "123e4567-e89b-42d3-a456-426614174000",
      2,
      tampered,
    )).not.toBe(signature);
  });

  it("verifies signed epoch commit proofs and binds every recipient envelope hash", () => {
    const seed = bytes(0, 32);
    const bundle = { ...generateBundle(), auth_seed: b64uEncode(seed) };
    const transitionId = "123e4567-e89b-42d3-a456-426614174000";
    const recipients = [
      { epoch: 3, recipientType: "mcp" as const, recipientId: "mcp-key-2", encryptedRoomKey: '{"v":3,"c":"mcp-envelope"}' },
      { epoch: 1, recipientType: "user" as const, recipientId: "user-old", encryptedRoomKey: '{"v":3,"c":"history-envelope"}' },
      { epoch: 3, recipientType: "user" as const, recipientId: "user-admin", encryptedRoomKey: '{"v":3,"c":"admin-envelope"}' },
    ];
    const proof = {
      epoch: 3,
      transition_id: transitionId,
      previous_epoch: 2,
      actor_user_id: "admin-123",
      transition_hash: "c3e7e7df0fdd11a536bfabf4f9466d555e7d8f28323c1105fc04b338d4f0f286",
      signature: "Eqp9ivQOyQYdo-x1uNpSbt1wemE3DljZpEFTu2wiDMgO178I2fPhbXjamnnbtH2lG_W_9g8ZSyfHP6jOHjLaDw",
      actor_auth_pubkey: b64uEncode(authPublicKey(bundle)),
      recipients: recipients.map((recipient) => ({
        epoch: recipient.epoch,
        recipient_type: recipient.recipientType,
        recipient_id: recipient.recipientId,
        envelope_hash: roomKeyEnvelopeHash(recipient.encryptedRoomKey),
      })),
    };
    expect(verifyRoomKeyEpochCommitProof(proof, authPublicKey(bundle))).toBe(true);
    expect(verifyRoomKeyEpochCommitProof(proof, authPublicKey(generateBundle()))).toBe(false);
    // A public key shipped beside a signature is not an identity anchor.
    expect(verifyRoomKeyEpochCommitProof(proof)).toBe(false);
    const trustedGrants = collectRoomKeyEpochGrantProofs(
      [proof],
      "user-admin",
      authPublicKey(generateBundle()),
      new Map([["admin-123", authPublicKey(bundle)]]),
      new Set(["admin-123"]),
    );
    expect(trustedGrants.get(3)).toEqual({
      valid: true,
      envelopeHash: proof.recipients[2].envelope_hash,
      actorUserIds: ["admin-123"],
    });
    const committedEpochs = getSignedRoomKeyEpochs([proof]);
    expect(committedEpochs).toEqual(new Set([3]));
    expect(getSignedRoomKeyEpochs([{ ...proof, signature: "", transition_hash: "" }])).toEqual(new Set());
    expect(getSignedRoomKeyEpochs([{ ...proof, transition_hash: "malformed" }])).toEqual(new Set([3]));
    expect(getSignedRoomKeyEpochs([null as unknown as typeof proof])).toEqual(new Set());
    expect(hasVerifiedRoomKeyEpochGrantProof(
      3, recipients[2].encryptedRoomKey, committedEpochs, trustedGrants,
    )).toBe(true);
    expect(hasVerifiedRoomKeyEpochGrantProof(
      3, `${recipients[2].encryptedRoomKey}-tampered`, committedEpochs, trustedGrants,
    )).toBe(false);
    expect(hasVerifiedRoomKeyEpochGrantProof(
      3, recipients[2].encryptedRoomKey, committedEpochs, new Map(),
    )).toBe(false);
    expect(hasVerifiedRoomKeyEpochGrantProof(
      2, '{"v":3,"c":"legacy"}', new Set(), new Map(),
    )).toBe(false);
    expect(collectRoomKeyEpochGrantProofs(
      [proof], "user-admin", authPublicKey(generateBundle()), new Map(), new Set(["admin-123"]),
    ).get(3)?.valid).toBe(false);
    expect(collectRoomKeyEpochGrantProofs(
      [proof], "user-admin", authPublicKey(generateBundle()), new Map([["admin-123", authPublicKey(bundle)]]), new Set(),
    ).get(3)?.valid).toBe(false);
    const invalidSignature = { ...proof, signature: b64uEncode(bytes(0, 64)) };
    expect(collectRoomKeyEpochGrantProofs(
      [invalidSignature, proof],
      "user-admin",
      authPublicKey(generateBundle()),
      new Map([["admin-123", authPublicKey(bundle)]]),
      new Set(["admin-123"]),
    ).get(3)?.valid).toBe(true);
    const conflictingRecipient = {
      epoch: 3,
      recipientType: "user" as const,
      recipientId: "user-admin",
      encryptedRoomKey: '{"v":3,"c":"different-envelope"}',
    };
    const conflictingTransitionId = "123e4567-e89b-42d3-a456-426614174002";
    const conflictingProof = {
      epoch: 3,
      transition_id: conflictingTransitionId,
      previous_epoch: 2,
      actor_user_id: "admin-123",
      transition_hash: hashRoomKeyEpochTransition("admin-123", conflictingTransitionId, 2, [conflictingRecipient]),
      signature: signRoomKeyEpochTransition(bundle, "admin-123", conflictingTransitionId, 2, [conflictingRecipient]),
      actor_auth_pubkey: b64uEncode(authPublicKey(bundle)),
      recipients: [{
        epoch: 3,
        recipient_type: "user" as const,
        recipient_id: "user-admin",
        envelope_hash: roomKeyEnvelopeHash(conflictingRecipient.encryptedRoomKey),
      }],
    };
    expect(verifyRoomKeyEpochCommitProof(conflictingProof, authPublicKey(bundle))).toBe(true);
    expect(collectRoomKeyEpochGrantProofs(
      [proof, conflictingProof],
      "user-admin",
      authPublicKey(generateBundle()),
      new Map([["admin-123", authPublicKey(bundle)]]),
      new Set(["admin-123"]),
    ).get(3)?.valid).toBe(false);
    expect(collectRoomKeyEpochGrantProofs(
      [null as unknown as typeof proof], "user-admin", authPublicKey(generateBundle()), new Map(), new Set(),
    ).size).toBe(0);
    expect(roomKeyEnvelopeHashMatches(recipients[1].encryptedRoomKey, proof.recipients[1].envelope_hash)).toBe(true);
    expect(roomKeyEnvelopeHashMatches(`${recipients[1].encryptedRoomKey}-tampered`, proof.recipients[1].envelope_hash)).toBe(false);
    const tamperedProof = { ...proof, recipients: proof.recipients.map((entry, index) => index === 1 ? { ...entry, envelope_hash: "00".repeat(32) } : entry) };
    expect(verifyRoomKeyEpochCommitProof(tamperedProof, authPublicKey(bundle))).toBe(false);
  });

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
