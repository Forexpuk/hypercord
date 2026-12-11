import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256, sha384 } from "@noble/hashes/sha2.js";
import { b64uDecode, b64uEncode, encryptMessage, generateBundle, randomBytes, sealRoomKey } from "./crypto";
import {
  decryptMessageAny,
  decryptMessageV3,
  encryptMessageV3,
  generateMLKEM1024Keypair,
  roomKeyContextAAD,
  sealRoomKeyForRecipient,
  sealRoomKeyHybridV2,
  sealRoomKeyV3ForRecipient,
  unsealRoomKeyAny,
  unsealRoomKeyHybridV2,
} from "./pqc-crypto";

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

describe("Post-Quantum ML-KEM-1024 + CNSA 2.0 AES-256-GCM crypto", () => {
  it("seals and unseals a room key with hybrid X25519 + ML-KEM-1024 (both 64B FIPS 203 seed and 3168B secret key)", async () => {
    const xPriv = randomBytes(32);
    const xPub = x25519.getPublicKey(xPriv);
    const kem = generateMLKEM1024Keypair();
    expect(kem.seed64.length).toBe(64);
    expect(kem.publicKey.length).toBe(1568);
    expect(kem.secretKey.length).toBe(3168);

    const roomKey = randomBytes(32);
    const sealed = await sealRoomKeyHybridV2(roomKey, xPub, kem.publicKey);

    // Unseal with 3168-byte expanded secret key
    const recoveredExpanded = await unsealRoomKeyHybridV2(sealed, xPriv, kem.secretKey);
    expect(b64uEncode(recoveredExpanded)).toBe(b64uEncode(roomKey));

    // Unseal with 64-byte FIPS 203 seed (Go server interop format)
    const recoveredSeed = await unsealRoomKeyHybridV2(sealed, xPriv, kem.seed64);
    expect(b64uEncode(recoveredSeed)).toBe(b64uEncode(roomKey));

    // Wrong ML-KEM key must fail closed
    const wrongKem = generateMLKEM1024Keypair();
    await expect(unsealRoomKeyHybridV2(sealed, xPriv, wrongKem.seed64)).rejects.toThrow();

    // Wrong X25519 key must also fail closed
    const wrongXPriv = randomBytes(32);
    await expect(unsealRoomKeyHybridV2(sealed, wrongXPriv, kem.seed64)).rejects.toThrow();

    // Tampering any envelope field (epk, kem_ct, n, c, alg) must fail closed
    const parsed = JSON.parse(sealed) as Record<string, unknown>;
    for (const field of ["epk", "kem_ct", "n", "c"]) {
      const cloned = { ...parsed };
      const bytes = b64uDecode(String(cloned[field]));
      bytes[0] ^= 0x01;
      cloned[field] = b64uEncode(bytes);
      await expect(unsealRoomKeyHybridV2(JSON.stringify(cloned), xPriv, kem.seed64)).rejects.toThrow();
    }
    await expect(
      unsealRoomKeyHybridV2(JSON.stringify({ ...parsed, alg: "X25519-NONE" }), xPriv, kem.seed64),
    ).rejects.toThrow();
  });

  it("selects hybrid v2 for PQC-enrolled recipients and v1 only for recipients without ML-KEM", async () => {
    const bundle = generateBundle();
    const xPriv = b64uDecode(bundle.identity_seed);
    const xPub = x25519.getPublicKey(xPriv);
    const roomKey = randomBytes(32);
    const kem = generateMLKEM1024Keypair();

    const hybrid = await sealRoomKeyForRecipient(roomKey, xPub, kem.publicKey);
    expect(JSON.parse(hybrid).v).toBe(2);
    expect(b64uEncode(await unsealRoomKeyHybridV2(hybrid, xPriv, kem.seed64))).toBe(b64uEncode(roomKey));

    const classic = await sealRoomKeyForRecipient(roomKey, xPub);
    expect(JSON.parse(classic).v).toBeUndefined();
    expect(b64uEncode(await unsealRoomKeyAny(classic, bundle))).toBe(b64uEncode(roomKey));
  });

  it("decrypts Go- and Web-produced hc-seal-v3 wire fixtures", async () => {
    const fixture = JSON.parse(readFileSync(new URL("../../../server/internal/e2ee/testdata/pqc-wire-interop-v3.json", import.meta.url), "utf8")) as {
      identity_seed: string; mlkem_seed: string; room_key: string;
      context: { room_scope: string; epoch: number; recipient_type: "user" | "mcp"; recipient_id: string };
      envelopes: Record<string, Record<string, unknown>>;
    };
    const bundle = { ...generateBundle(), identity_seed: fixture.identity_seed, mlkem_seed: fixture.mlkem_seed };
    const context = {
      roomScope: fixture.context.room_scope,
      epoch: fixture.context.epoch,
      recipientType: fixture.context.recipient_type,
      recipientId: fixture.context.recipient_id,
    };
    expect(Object.keys(fixture.envelopes).sort()).toEqual(["go", "web"]);
    for (const [producer, envelope] of Object.entries(fixture.envelopes)) {
      const actual = await unsealRoomKeyAny(JSON.stringify(envelope), bundle, undefined, context);
      expect(b64uEncode(actual), `${producer} v3 envelope`).toBe(fixture.room_key);
    }
  });

  it("binds v3 room-key envelopes to room scope, epoch and recipient", async () => {
    const bundle = generateBundle();
    const identityPriv = b64uDecode(bundle.identity_seed);
    const identityPub = x25519.getPublicKey(identityPriv);
    const roomKey = randomBytes(32);
    const context = { roomScope: "global", epoch: 42, recipientType: "user" as const, recipientId: "user-123" };
    const aad = roomKeyContextAAD(context, "X25519-MLKEM1024-AES256GCM-SHA384");
    expect(toHex(aad)).toBe("6879706572636f72643a726f6f6d2d6b65792d656e76656c6f70653a763300000000215832353531392d4d4c4b454d313032342d41455332353647434d2d53484133383400000006676c6f62616c000000000000002a000000047573657200000008757365722d313233");

    const classic = await sealRoomKeyV3ForRecipient(roomKey, identityPub, context);
    expect(JSON.parse(classic).v).toBe(3);
    expect(b64uEncode(await unsealRoomKeyAny(classic, bundle, undefined, context))).toBe(b64uEncode(roomKey));
    await expect(unsealRoomKeyAny(classic, bundle)).rejects.toThrow(/context/i);
    await expect(unsealRoomKeyAny(classic, bundle, undefined, { ...context, epoch: 43 })).rejects.toThrow();
    await expect(unsealRoomKeyAny(classic, bundle, undefined, { ...context, recipientId: "other-user" })).rejects.toThrow();

    const kem = generateMLKEM1024Keypair();
    bundle.mlkem_seed = b64uEncode(kem.seed64);
    const hybrid = await sealRoomKeyV3ForRecipient(roomKey, identityPub, context, kem.publicKey);
    expect(JSON.parse(hybrid).alg).toBe("X25519-MLKEM1024-AES256GCM-SHA384");
    expect(b64uEncode(await unsealRoomKeyAny(hybrid, bundle, undefined, context))).toBe(b64uEncode(roomKey));
    const tampered = JSON.parse(hybrid) as Record<string, unknown>;
    tampered.recipient_id = "other-user";
    await expect(unsealRoomKeyAny(JSON.stringify(tampered), bundle, undefined, context)).rejects.toThrow();
    await expect(unsealRoomKeyAny(hybrid, { ...bundle, mlkem_seed: undefined }, undefined, context)).rejects.toThrow();
  });

  it("auto-dispatches v1, v2 and context-bound v3, and fails closed on unknown versions", async () => {
    const bundle = generateBundle();
    const kem = generateMLKEM1024Keypair();
    bundle.mlkem_seed = b64uEncode(kem.seed64);

    const xPub = x25519.getPublicKey(b64uDecode(bundle.identity_seed));
    const roomKey = randomBytes(32);

    // v1 unseal
    const sealedV1 = sealRoomKey(roomKey, xPub);
    const outV1 = await unsealRoomKeyAny(sealedV1, bundle);
    expect(b64uEncode(outV1)).toBe(b64uEncode(roomKey));

    // v2 unseal automatically reading bundle.mlkem_seed
    const sealedV2 = await sealRoomKeyHybridV2(roomKey, xPub, kem.publicKey);
    const outV2 = await unsealRoomKeyAny(sealedV2, bundle);
    expect(b64uEncode(outV2)).toBe(b64uEncode(roomKey));

    // Missing mlkem_seed must reject for v2
    const bundleNoPqc = { ...bundle, mlkem_seed: undefined };
    await expect(unsealRoomKeyAny(sealedV2, bundleNoPqc)).rejects.toThrow();

    // Unknown future version and explicit v=0 must fail closed (never downgrade to v1)
    await expect(unsealRoomKeyAny(JSON.stringify({ v: 4, epk: "aa", n: "bb", c: "cc" }), bundle)).rejects.toThrow();
    await expect(unsealRoomKeyAny(JSON.stringify({ v: 0, epk: "aa", n: "bb", c: "cc" }), bundle)).rejects.toThrow();
    await expect(unsealRoomKeyAny(JSON.stringify({ v: null, epk: "aa", n: "bb", c: "cc" }), bundle)).rejects.toThrow();
  });

  it("encrypts/decrypts CNSA 2.0 v3 AES-256-GCM and remains backwards compatible with v1", async () => {
    const roomKey = randomBytes(32);
    const { ciphertext, nonce } = await encryptMessageV3(roomKey, "msg-v3-1", "dev-web", 2, {
      text: "CNSA 2.0 secret",
    });
    const decoded = await decryptMessageAny(roomKey, "msg-v3-1", "dev-web", 2, ciphertext, nonce);
    expect(decoded.text).toBe("CNSA 2.0 secret");

    // Wrong messageId, deviceId, epoch, tampered ciphertext, wrong nonce size all fail closed
    await expect(decryptMessageV3(roomKey, "msg-v3-2", "dev-web", 2, ciphertext, nonce)).rejects.toThrow();
    await expect(decryptMessageV3(roomKey, "msg-v3-1", "dev-other", 2, ciphertext, nonce)).rejects.toThrow();
    await expect(decryptMessageV3(roomKey, "msg-v3-1", "dev-web", 1, ciphertext, nonce)).rejects.toThrow();
    const ctBytes = b64uDecode(ciphertext);
    ctBytes[ctBytes.length - 1] ^= 0xff;
    await expect(decryptMessageV3(roomKey, "msg-v3-1", "dev-web", 2, b64uEncode(ctBytes), nonce)).rejects.toThrow();
    await expect(
      decryptMessageV3(roomKey, "msg-v3-1", "dev-web", 2, ciphertext, b64uEncode(new Uint8Array(24))),
    ).rejects.toThrow();

    // Legacy v1 XChaCha20-Poly1305 decrypts seamlessly via decryptMessageAny
    const v1 = encryptMessage(roomKey, "msg-v1-1", "dev-web", 1, { text: "Legacy v1 secret" });
    const decodedV1 = await decryptMessageAny(roomKey, "msg-v1-1", "dev-web", 1, v1.ciphertext, v1.nonce);
    expect(decodedV1.text).toBe("Legacy v1 secret");
  });

  it("matches Go server byte-for-byte deterministic interop vectors (HKDF-SHA-384, FIPS 203 ML-KEM-1024 seed64, AES-256-GCM v3)", async () => {
    // Exact pinned vectors mirrored in server/internal/e2ee/pqc_comprehensive_test.go::TestPQCDeterministicGoWebInteropVectors
    const fixedRoom = new Uint8Array(32);
    for (let i = 0; i < 32; i++) fixedRoom[i] = i;
    const fixedSeed = new Uint8Array(64);
    for (let i = 0; i < 64; i++) fixedSeed[i] = 0x10 + i;

    const derivedHex = toHex(hkdf(sha384, fixedRoom, undefined, new TextEncoder().encode("hc_msg03:1"), 32));
    expect(derivedHex).toBe("0ecd59e77fa375ec26252e787161846c57c211023d745024fd0b54c11afb041b");

    const kem = generateMLKEM1024Keypair(fixedSeed);
    expect(toHex(sha256(kem.publicKey))).toBe("df68a62439bef9c70130ec60543d44f4aa3f37e6cd043c2f19d9673065fa6a13");

    const goV3Nonce = "AQIDBAUGBwgJCgsM";
    const goV3Cipher =
      "-Q7TW4x0hOX1zh86JBX-pdIDOB8PqHl04xub4bCBjca1UlczSiTO6d1E6REXZBEh3RzBlXVvXHKLE-xd2aM0N4mMI2QVbIJ3IvafKeZgJ6CUJRkt2zuCYKMf8pNZZRBuZUw64Yhq5sjs1Cnwo-AOHWjYf_IYS8AWODoHpkM_mBWHB-fis5rio3mLjH7cwBFk1-sJ2Zyo345AlS9ZNs72bJ2uDZQVwxdgf6lON8U3mMILLXDRm_uZ5n5BJszbWPYjmfbzXQHFwwv_QEzJ9bzMqYwhBAb1sjh4qyyAcxTyVXukIMUtaTQ95HD_4vpExPePI2aojc6hfdKN7MhMe6JQLPGJ58_YOxC3R4Cp81_xUuI";
    const decrypted = await decryptMessageV3(fixedRoom, "vec-msg-1", "vec-dev-1", 7, goV3Cipher, goV3Nonce);
    expect(decrypted).toEqual({ text: "CNSA-2.0-INTEROP" });
  });
});
