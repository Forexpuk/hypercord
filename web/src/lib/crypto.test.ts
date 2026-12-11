import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  accountKeyRecordMessage,
  botAccountKeyRecordMessage,
  authPublicKey,
  collectRoomKeyEpochGrantProofs,
  collectRoomKeyGrantBatchProofs,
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
  hashRoomKeyGrantBatch,
  getSignedRoomKeyEpochs,
  parseRoomKeyEpochCommitProofs,
  parseRoomKeyGrantBatchProofs,
  hasVerifiedRoomKeyEpochGrantProof,
  hasVerifiedRoomKeyGrantBatch,
  identityPublicKey,
  randomBytes,
  roomKeyEnvelopeHash,
  roomKeyEnvelopeHashMatches,
  sha256Hex,
  safeUUID,
  safetyCode,
  signAccountKeyRecord,
  signBotAccountKeyRecord,
  signVoiceMediaKeyDistribution,
  verifyVoiceMediaKeyDistribution,
  voiceMediaKeyDistributionMessage,
  validateMLKEM1024PublicKey,
  verifyAccountKeyRecord,
  verifyBotAccountKeyRecord,
  sealRoomKey,
  signRoomKeyEpochTransition,
  signRoomKeyGrantBatch,
  verifyRoomKeyEpochCommitProof,
  verifyRoomKeyGrantBatchProof,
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

  it("matches the Go canonical Ed25519 historical room-key grant-batch fixture", () => {
    const fixture = JSON.parse(readFileSync(
      new URL("../../../server/internal/e2ee/testdata/room-key-grant-batch-interop.json", import.meta.url),
      "utf8",
    )) as {
      actor_user_id: string;
      batch_id: string;
      auth_seed: string;
      auth_pubkey: string;
      grant_hash: string;
      signature: string;
      created_at: number;
      recipients: Array<{
        epoch: number;
        recipient_type: "user" | "mcp";
        recipient_id: string;
        encrypted_room_key: string;
        envelope_hash: string;
      }>;
    };
    const bundle = { ...generateBundle(), auth_seed: fixture.auth_seed };
    const recipients = fixture.recipients.map((recipient) => ({
      epoch: recipient.epoch,
      recipientType: recipient.recipient_type,
      recipientId: recipient.recipient_id,
      encryptedRoomKey: recipient.encrypted_room_key,
    }));
    const signature = signRoomKeyGrantBatch(bundle, fixture.actor_user_id, fixture.batch_id, recipients);
    expect(b64uEncode(authPublicKey(bundle))).toBe(fixture.auth_pubkey);
    expect(hashRoomKeyGrantBatch(fixture.actor_user_id, fixture.batch_id, recipients)).toBe(fixture.grant_hash);
    expect(signature).toBe(fixture.signature);
    expect(signRoomKeyGrantBatch(bundle, fixture.actor_user_id, fixture.batch_id, [...recipients].reverse())).toBe(signature);
    expect(signRoomKeyGrantBatch(bundle, fixture.actor_user_id, `${fixture.batch_id}-other`, recipients)).not.toBe(signature);

    const proof = {
      batch_id: fixture.batch_id,
      actor_user_id: fixture.actor_user_id,
      grant_hash: fixture.grant_hash,
      signature: fixture.signature,
      actor_auth_pubkey: fixture.auth_pubkey,
      created_at: fixture.created_at,
      recipients: fixture.recipients.map(({ epoch, recipient_type, recipient_id, envelope_hash }) => ({
        epoch, recipient_type, recipient_id, envelope_hash,
      })),
    };
    expect(parseRoomKeyGrantBatchProofs([proof])).toEqual([proof]);
    expect(verifyRoomKeyGrantBatchProof(proof, authPublicKey(bundle))).toBe(true);
    expect(verifyRoomKeyGrantBatchProof(proof, bytes(32, 32))).toBe(false);

    const recipient = fixture.recipients[0];
    const collected = collectRoomKeyGrantBatchProofs(
      [proof],
      recipient.recipient_id,
      "user",
      recipient.recipient_id,
      bytes(32, 32),
      new Map([[fixture.actor_user_id, authPublicKey(bundle)]]),
      new Set([fixture.actor_user_id]),
    );
    expect(hasVerifiedRoomKeyGrantBatch(recipient.epoch, recipient.encrypted_room_key, fixture.batch_id, collected)).toBe(true);
    expect(hasVerifiedRoomKeyGrantBatch(recipient.epoch, recipient.encrypted_room_key, "other-batch", collected)).toBe(false);
    expect(hasVerifiedRoomKeyGrantBatch(recipient.epoch, `${recipient.encrypted_room_key}-tampered`, fixture.batch_id, collected)).toBe(false);

    const untrustedActor = collectRoomKeyGrantBatchProofs(
      [proof], recipient.recipient_id, "user", recipient.recipient_id, bytes(32, 32),
      new Map([[fixture.actor_user_id, authPublicKey(bundle)]]), new Set(),
    );
    expect(hasVerifiedRoomKeyGrantBatch(recipient.epoch, recipient.encrypted_room_key, fixture.batch_id, untrustedActor)).toBe(false);
    expect(() => parseRoomKeyGrantBatchProofs(undefined)).toThrow(/omitted room-key grant-batch metadata/);
    expect(() => parseRoomKeyGrantBatchProofs([proof, proof])).toThrow(/duplicate room-key grant-batch IDs/);
    const crossRecipientProof = { ...proof, recipients: [...proof.recipients.slice(0, 1), { ...proof.recipients[0], epoch: proof.recipients[0].epoch + 1, recipient_id: "other-user" }] };
    expect(() => parseRoomKeyGrantBatchProofs([crossRecipientProof])).toThrow(/cross-recipient/);
    expect(() => hashRoomKeyGrantBatch(fixture.actor_user_id, fixture.batch_id, [
      ...recipients,
      { ...recipients[0], epoch: 4, recipientId: "other-user" },
    ])).toThrow(/exactly one recipient/);
    const tampered = { ...proof, recipients: proof.recipients.map((entry, index) => index === 0 ? { ...entry, envelope_hash: "00".repeat(32) } : entry) };
    expect(verifyRoomKeyGrantBatchProof(tampered, authPublicKey(bundle))).toBe(false);
  });

  it("requires explicit epoch-commit metadata and rejects malformed rows instead of legacy fallback", () => {
    expect(parseRoomKeyEpochCommitProofs([])).toEqual([]);
    expect(() => parseRoomKeyEpochCommitProofs(undefined)).toThrow(/omitted room-key epoch commit metadata/);
    expect(() => parseRoomKeyEpochCommitProofs(null)).toThrow(/omitted room-key epoch commit metadata/);
    expect(() => parseRoomKeyEpochCommitProofs([null])).toThrow(/malformed room-key epoch commit metadata/);
    expect(() => parseRoomKeyEpochCommitProofs([{ epoch: 2 }])).toThrow(/malformed room-key epoch commit metadata/);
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
    const legacyCommit = { ...proof, signature: "", transition_hash: "", actor_auth_pubkey: "", recipients: [] };
    expect(getSignedRoomKeyEpochs([legacyCommit])).toEqual(new Set());
    // Removing only the signature must not downgrade a signed epoch to legacy.
    expect(getSignedRoomKeyEpochs([{ ...proof, signature: "" }])).toEqual(new Set([3]));
    // Any remaining signed metadata or transition entries require proof.
    expect(getSignedRoomKeyEpochs([{ ...proof, signature: "", actor_auth_pubkey: "" }])).toEqual(new Set([3]));
    expect(getSignedRoomKeyEpochs([{ ...proof, signature: "", transition_hash: "", actor_auth_pubkey: "" }])).toEqual(new Set([3]));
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

  it("matches the canonical Go account-key-record transcript vector", () => {
    const identity = new Uint8Array(32).fill(1);
    const message = accountKeyRecordMessage("123e4567-e89b-12d3-a456-426614174000", 1, identity);
    const hex = Array.from(message, (byte) => byte.toString(16).padStart(2, "0")).join("");
    expect(hex).toBe("6879706572636f72643a6163636f756e742d6b65792d7265636f72643a7631000000002431323365343536372d653839622d313264332d613435362d34323636313431373430303000000000000000010000000a68632d7365616c2d763300000020010101010101010101010101010101010101010101010101010101010101010100000000");
  });

  it("rejects low-order X25519 identity keys in account key records", () => {
    expect(() => accountKeyRecordMessage("account-123", 1, new Uint8Array(32))).toThrow(/low-order X25519/);
  });

  it("binds bot identity keys to the human owner in a separate signed transcript", () => {
    const owner = generateBundle();
    const bot = generateBundle();
    const botIdentity = identityPublicKey(bot);
    const vectorIdentity = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const vectorTranscript = botAccountKeyRecordMessage("bot-123", "owner-456", 1, vectorIdentity);
    expect(Array.from(vectorTranscript, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "6879706572636f72643a626f742d6163636f756e742d6b65792d7265636f72643a76310000000007626f742d313233000000096f776e65722d34353600000000000000010000000a68632d7365616c2d7633000000200102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f2000000000",
    );
    const transcript = botAccountKeyRecordMessage("bot-123", "owner-456", 1, botIdentity);
    expect(transcript).toEqual(botAccountKeyRecordMessage("bot-123", "owner-456", 1, botIdentity));
    const signature = signBotAccountKeyRecord(owner, "bot-123", "owner-456", 1, botIdentity);
    expect(verifyBotAccountKeyRecord("bot-123", "owner-456", 1, botIdentity, undefined, signature, authPublicKey(owner))).toBe(true);
    expect(verifyBotAccountKeyRecord("bot-123", "mallory", 1, botIdentity, undefined, signature, authPublicKey(owner))).toBe(false);
    expect(verifyBotAccountKeyRecord("bot-456", "owner-456", 1, botIdentity, undefined, signature, authPublicKey(owner))).toBe(false);
    expect(() => botAccountKeyRecordMessage("bot-123", "owner-456", 2, botIdentity)).toThrow(/generation/);
  });

  it("signs and verifies account key records and rejects substitutions", () => {
    const bundle = generateBundle();
    const identity = identityPublicKey(bundle);
    const signature = signAccountKeyRecord(bundle, "account-123", 1, identity);
    expect(verifyAccountKeyRecord("account-123", 1, identity, undefined, signature, authPublicKey(bundle))).toBe(true);
    expect(verifyAccountKeyRecord("account-456", 1, identity, undefined, signature, authPublicKey(bundle))).toBe(false);
    expect(verifyAccountKeyRecord("account-123", 2, identity, undefined, signature, authPublicKey(bundle))).toBe(false);
    expect(verifyAccountKeyRecord("account-123", 1, bytes(1, 32), undefined, signature, authPublicKey(bundle))).toBe(false);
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

describe("voice media-key distribution authentication", () => {
  it("matches the Go canonical transcript and binds the recipient device and envelope", () => {
    const bundle = generateBundle();
    const input = {
      channelId: "voice-chan",
      senderUserId: "alice",
      senderDeviceId: "dev-a",
      recipientUserId: "bob",
      recipientDeviceId: "dev-b",
      epoch: 42,
      sealedKey: '{"v":3,"alg":"X25519-AES256GCM-SHA384","room_scope":"voice:voice-chan","epoch":42,"recipient_type":"user","recipient_id":"bob","epk":"abc","n":"nonce","c":"cipher"}',
      revokeOldKeys: true,
    };
    expect(Array.from(voiceMediaKeyDistributionMessage(input), (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "6879706572636f72643a766f6963652d6d656469612d6b65792d646973747269627574696f6e3a7631000000000a766f6963652d6368616e00000005616c696365000000056465762d6100000003626f62000000056465762d62000000000000002a93bbddc88b30665d05cdfdea0309658df0aeac306870c507098f1110b69feae301",
    );
    const signature = signVoiceMediaKeyDistribution(bundle, input);
    expect(verifyVoiceMediaKeyDistribution(authPublicKey(bundle), input, signature)).toBe(true);
    expect(verifyVoiceMediaKeyDistribution(authPublicKey(bundle), { ...input, recipientDeviceId: "other-device" }, signature)).toBe(false);
    expect(verifyVoiceMediaKeyDistribution(authPublicKey(bundle), { ...input, sealedKey: `${input.sealedKey}x` }, signature)).toBe(false);
  });
});


describe("ML-KEM account key record validation", () => {
  it("rejects malformed 1568-byte public keys before signing or pinning", () => {
    const bundle = generateBundle();
    const malformedPublicKey = new Uint8Array(1568);
    malformedPublicKey.set([0xff, 0xff, 0xff]);
    expect(validateMLKEM1024PublicKey(malformedPublicKey)).toBe(false);
    expect(() => accountKeyRecordMessage("alice", 2, identityPublicKey(bundle), malformedPublicKey)).toThrow();
  });
});
