import { ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha384 } from "@noble/hashes/sha2.js";
import {
  b64uDecode,
  b64uEncode,
  decryptMessage,
  randomBytes,
  sealRoomKey,
  unsealRoomKey,
  validateMLKEM1024PublicKey,
  type UserKeyBundle,
} from "./crypto";

export const HYBRID_SEAL_ALG_V2 = "X25519-MLKEM1024-AES256GCM-SHA384";
export const ROOM_KEY_SEAL_ALG_V3_X25519 = "X25519-AES256GCM-SHA384";
export const ROOM_KEY_SEAL_ALG_V3_HYBRID = "X25519-MLKEM1024-AES256GCM-SHA384";
export const AES_GCM_NONCE_SIZE = 12;

export interface RoomKeyContext {
  roomScope: string;
  epoch: number;
  recipientType: "user" | "mcp";
  recipientId: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function pad256(data: Uint8Array): Uint8Array {
  const total = Math.max(256, Math.ceil((data.length + 4) / 256) * 256);
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, data.length, false);
  out.set(data, 4);
  return out;
}

function unpad256(padded: Uint8Array): Uint8Array {
  if (padded.length < 256 || padded.length % 256 !== 0) throw new Error("invalid padded block");
  const len = new DataView(padded.buffer, padded.byteOffset, 4).getUint32(0, false);
  if (len < 0 || 4 + len > padded.length) throw new Error("invalid padded block length");
  return padded.slice(4, 4 + len);
}

/**
 * Generate a FIPS 203 ML-KEM-1024 keypair from a 64-byte seed (interop-compatible with Go crypto/mlkem).
 * Returns { seed64: 64B, publicKey: 1568B, secretKey: 3168B }.
 */
export function generateMLKEM1024Keypair(
  seed64?: Uint8Array,
): { seed64: Uint8Array; publicKey: Uint8Array; secretKey: Uint8Array } {
  const seed = seed64 ? new Uint8Array(seed64) : randomBytes(64);
  if (seed.length !== 64) {
    throw new Error("ML-KEM-1024 FIPS 203 seed must be exactly 64 bytes.");
  }
  const { publicKey, secretKey } = ml_kem1024.keygen(seed);
  return { seed64: seed, publicKey, secretKey };
}

/** Hybrid Post-Quantum KEM room-key wrapping: X25519 + ML-KEM-1024 -> HKDF-SHA-384 -> AES-256-GCM. */
export async function sealRoomKeyHybridV2(
  roomKey32: Uint8Array,
  recipientX25519Pub32: Uint8Array,
  recipientMLKEM1024Pub: Uint8Array,
): Promise<string> {
  if (roomKey32.length !== 32 || recipientX25519Pub32.length !== 32 || !validateMLKEM1024PublicKey(recipientMLKEM1024Pub)) {
    throw new Error("Invalid key sizes or non-canonical ML-KEM-1024 public key for hybrid sealing.");
  }
  const ephPriv = randomBytes(32);
  const ephPub = x25519.getPublicKey(ephPriv);
  const x25519SS = x25519.getSharedSecret(ephPriv, recipientX25519Pub32);
  const { cipherText: kemCT, sharedSecret: mlkemSS } = ml_kem1024.encapsulate(recipientMLKEM1024Pub);

  const kemCTHash = sha384(kemCT);
  const salt = new Uint8Array(ephPub.length + kemCTHash.length);
  salt.set(ephPub, 0);
  salt.set(kemCTHash, ephPub.length);

  const ikm = new Uint8Array(x25519SS.length + mlkemSS.length);
  ikm.set(x25519SS, 0);
  ikm.set(mlkemSS, x25519SS.length);

  const wrapKeyBytes = hkdf(sha384, ikm, salt, enc.encode("hc-seal-v2"), 32);
  const aesKey = await crypto.subtle.importKey("raw", toArrayBuffer(wrapKeyBytes), { name: "AES-GCM" }, false, ["encrypt"]);
  const nonce = randomBytes(AES_GCM_NONCE_SIZE);
  const ctBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(salt) },
    aesKey,
    toArrayBuffer(roomKey32),
  );

  return JSON.stringify({
    v: 2,
    alg: HYBRID_SEAL_ALG_V2,
    epk: b64uEncode(ephPub),
    kem_ct: b64uEncode(kemCT),
    n: b64uEncode(nonce),
    c: b64uEncode(new Uint8Array(ctBuf)),
  });
}

function appendContextField(target: number[], value: string): void {
  const bytes = enc.encode(value);
  if (bytes.length > 0xffff) throw new Error("Room-key context field is too long.");
  target.push((bytes.length >>> 24) & 0xff, (bytes.length >>> 16) & 0xff, (bytes.length >>> 8) & 0xff, bytes.length & 0xff);
  for (const byte of bytes) target.push(byte);
}

/** Canonical v3 AAD transcript shared byte-for-byte with server/internal/e2ee. */
export function roomKeyContextAAD(context: RoomKeyContext, alg: string): Uint8Array {
  if (!context.roomScope || enc.encode(context.roomScope).length > 128 ||
      !Number.isSafeInteger(context.epoch) || context.epoch < 1 ||
      (context.recipientType !== "user" && context.recipientType !== "mcp") ||
      !context.recipientId || enc.encode(context.recipientId).length > 256) {
    throw new Error("Invalid room-key v3 context.");
  }
  if (alg !== ROOM_KEY_SEAL_ALG_V3_X25519 && alg !== ROOM_KEY_SEAL_ALG_V3_HYBRID) {
    throw new Error("Unsupported room-key v3 algorithm.");
  }
  const bytes: number[] = Array.from(enc.encode("hypercord:room-key-envelope:v3\0"));
  appendContextField(bytes, alg);
  appendContextField(bytes, context.roomScope);
  const epoch = new Uint8Array(8);
  new DataView(epoch.buffer).setBigUint64(0, BigInt(context.epoch), false);
  bytes.push(...epoch);
  appendContextField(bytes, context.recipientType);
  appendContextField(bytes, context.recipientId);
  return new Uint8Array(bytes);
}

function roomKeyV3Salt(ephemeralPublic: Uint8Array, kemCiphertext?: Uint8Array): Uint8Array {
  const kemHash = kemCiphertext ? sha384(kemCiphertext) : new Uint8Array();
  const input = new Uint8Array(ephemeralPublic.length + kemHash.length);
  input.set(ephemeralPublic, 0);
  input.set(kemHash, ephemeralPublic.length);
  return sha384(input);
}

/** Context-bound v3 room-key envelope. All new room-key grants use this format. */
export async function sealRoomKeyV3ForRecipient(
  roomKey32: Uint8Array,
  recipientX25519Pub32: Uint8Array,
  context: RoomKeyContext,
  recipientMLKEM1024Pub?: Uint8Array,
): Promise<string> {
  if (roomKey32.length !== 32 || recipientX25519Pub32.length !== 32) {
    throw new Error("Invalid room-key recipient key sizes.");
  }
  if (recipientMLKEM1024Pub !== undefined && !validateMLKEM1024PublicKey(recipientMLKEM1024Pub)) {
    throw new Error("Invalid or non-canonical ML-KEM-1024 public key.");
  }
  const ephemeralPrivate = randomBytes(32);
  const ephemeralPublic = x25519.getPublicKey(ephemeralPrivate);
  const x25519Secret = x25519.getSharedSecret(ephemeralPrivate, recipientX25519Pub32);
  let kemCiphertext: Uint8Array | undefined;
  let kemSharedSecret: Uint8Array | undefined;
  let ikm = new Uint8Array(x25519Secret);
  let wrapKey: Uint8Array | undefined;
  try {
    let algorithm = ROOM_KEY_SEAL_ALG_V3_X25519;
    if (recipientMLKEM1024Pub) {
      const kem = ml_kem1024.encapsulate(recipientMLKEM1024Pub);
      algorithm = ROOM_KEY_SEAL_ALG_V3_HYBRID;
      kemCiphertext = kem.cipherText;
      kemSharedSecret = kem.sharedSecret;
      const combined = new Uint8Array(ikm.length + kem.sharedSecret.length);
      combined.set(ikm, 0);
      combined.set(kem.sharedSecret, ikm.length);
      ikm.fill(0);
      ikm = combined;
    }
    const aad = roomKeyContextAAD(context, algorithm);
    wrapKey = hkdf(sha384, ikm, roomKeyV3Salt(ephemeralPublic, kemCiphertext), aad, 32);
    const aesKey = await crypto.subtle.importKey("raw", toArrayBuffer(wrapKey), { name: "AES-GCM" }, false, ["encrypt"]);
    const nonce = randomBytes(AES_GCM_NONCE_SIZE);
    const ciphertext = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
      aesKey,
      toArrayBuffer(roomKey32),
    );
    return JSON.stringify({
      v: 3,
      alg: algorithm,
      room_scope: context.roomScope,
      epoch: context.epoch,
      recipient_type: context.recipientType,
      recipient_id: context.recipientId,
      epk: b64uEncode(ephemeralPublic),
      ...(kemCiphertext ? { kem_ct: b64uEncode(kemCiphertext) } : {}),
      n: b64uEncode(nonce),
      c: b64uEncode(new Uint8Array(ciphertext)),
    });
  } finally {
    ephemeralPrivate.fill(0);
    x25519Secret.fill(0);
    ikm.fill(0);
    kemSharedSecret?.fill(0);
    wrapKey?.fill(0);
  }
}

export async function unsealRoomKeyV3(
  sealedJson: string,
  identityPriv32: Uint8Array,
  mlkemKeyOrSeed: Uint8Array | undefined,
  expectedContext: RoomKeyContext,
): Promise<Uint8Array> {
  if (identityPriv32.length !== 32) throw new Error("Invalid X25519 identity private key length.");
  const parsed = JSON.parse(sealedJson) as {
    v?: number; alg?: string; room_scope?: string; epoch?: number; recipient_type?: string;
    recipient_id?: string; epk?: string; kem_ct?: string; n?: string; c?: string;
  };
  if (parsed.v !== 3 || !parsed.alg || !parsed.epk || !parsed.n || !parsed.c ||
      parsed.room_scope !== expectedContext.roomScope || parsed.epoch !== expectedContext.epoch ||
      parsed.recipient_type !== expectedContext.recipientType || parsed.recipient_id !== expectedContext.recipientId) {
    throw new Error("Room-key v3 context mismatch.");
  }
  const aad = roomKeyContextAAD(expectedContext, parsed.alg);
  const ephemeralPublic = b64uDecode(parsed.epk);
  const nonce = b64uDecode(parsed.n);
  const ciphertext = b64uDecode(parsed.c);
  if (ephemeralPublic.length !== 32 || nonce.length !== AES_GCM_NONCE_SIZE || ciphertext.length !== 48) {
    throw new Error("Invalid room-key v3 envelope parameters.");
  }
  const x25519Secret = x25519.getSharedSecret(identityPriv32, ephemeralPublic);
  let kemCiphertext: Uint8Array | undefined;
  let mlkemSecretKey: Uint8Array | undefined;
  let mlkemSecret: Uint8Array | undefined;
  let ikm = new Uint8Array(x25519Secret);
  let wrapKey: Uint8Array | undefined;
  try {
    if (parsed.alg === ROOM_KEY_SEAL_ALG_V3_X25519) {
      if (parsed.kem_ct !== undefined) throw new Error("Unexpected ML-KEM ciphertext in classical v3 envelope.");
    } else if (parsed.alg === ROOM_KEY_SEAL_ALG_V3_HYBRID) {
      if (!parsed.kem_ct || !mlkemKeyOrSeed) throw new Error("ML-KEM-1024 private key is required for hybrid v3 envelope.");
      kemCiphertext = b64uDecode(parsed.kem_ct);
      if (kemCiphertext.length !== 1568) throw new Error("Invalid ML-KEM-1024 ciphertext size.");
      if (mlkemKeyOrSeed.length === 64) {
        mlkemSecretKey = ml_kem1024.keygen(mlkemKeyOrSeed).secretKey;
      } else if (mlkemKeyOrSeed.length === 3168) {
        mlkemSecretKey = mlkemKeyOrSeed;
      } else {
        throw new Error("Invalid ML-KEM-1024 secret key or seed length.");
      }
      mlkemSecret = ml_kem1024.decapsulate(kemCiphertext, mlkemSecretKey);
      const combined = new Uint8Array(ikm.length + mlkemSecret.length);
      combined.set(ikm, 0);
      combined.set(mlkemSecret, ikm.length);
      ikm.fill(0);
      ikm = combined;
    } else {
      throw new Error("Unsupported room-key v3 algorithm.");
    }
    wrapKey = hkdf(sha384, ikm, roomKeyV3Salt(ephemeralPublic, kemCiphertext), aad, 32);
    const aesKey = await crypto.subtle.importKey("raw", toArrayBuffer(wrapKey), { name: "AES-GCM" }, false, ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
      aesKey,
      toArrayBuffer(ciphertext),
    );
    const roomKey = new Uint8Array(plaintext);
    if (roomKey.length !== 32) {
      roomKey.fill(0);
      throw new Error("Invalid unsealed room key length.");
    }
    return roomKey;
  } finally {
    x25519Secret.fill(0);
    ikm.fill(0);
    mlkemSecret?.fill(0);
    if (mlkemSecretKey && mlkemSecretKey !== mlkemKeyOrSeed) mlkemSecretKey.fill(0);
    wrapKey?.fill(0);
  }
}

/**
 * Seal for a recipient using its registered security capability. A registered
 * ML-KEM key always selects hybrid v2; classic v1 is used only when the
 * recipient has not enrolled a PQC key. The server independently enforces
 * this choice against its authoritative recipient record.
 */
export async function sealRoomKeyForRecipient(
  roomKey32: Uint8Array,
  recipientX25519Pub32: Uint8Array,
  recipientMLKEM1024Pub?: Uint8Array,
): Promise<string> {
  if (roomKey32.length !== 32 || recipientX25519Pub32.length !== 32) {
    throw new Error("Invalid room-key recipient key sizes.");
  }
  if (recipientMLKEM1024Pub !== undefined) {
    return sealRoomKeyHybridV2(roomKey32, recipientX25519Pub32, recipientMLKEM1024Pub);
  }
  return sealRoomKey(roomKey32, recipientX25519Pub32);
}

/** Unseal a hybrid X25519 + ML-KEM-1024 room-key envelope. Accepts either a 64-byte FIPS 203 seed or a 3168-byte expanded secret key. */
export async function unsealRoomKeyHybridV2(
  sealedJson: string,
  identityPriv32: Uint8Array,
  mlkemKeyOrSeed: Uint8Array,
): Promise<Uint8Array> {
  if (identityPriv32.length !== 32) {
    throw new Error("Invalid X25519 identity private key length.");
  }
  const parsed = JSON.parse(sealedJson) as {
    v?: number;
    alg?: string;
    epk?: string;
    kem_ct?: string;
    n?: string;
    c?: string;
  };
  if (parsed.v !== 2 || parsed.alg !== HYBRID_SEAL_ALG_V2 || !parsed.epk || !parsed.kem_ct || !parsed.n || !parsed.c) {
    throw new Error("Invalid hybrid v2 sealed room key payload.");
  }
  const epkBytes = b64uDecode(parsed.epk);
  const kemCT = b64uDecode(parsed.kem_ct);
  const nonce = b64uDecode(parsed.n);
  const ct = b64uDecode(parsed.c);
  if (epkBytes.length !== 32 || kemCT.length !== 1568 || nonce.length !== AES_GCM_NONCE_SIZE) {
    throw new Error("Invalid hybrid v2 sealed room key parameters.");
  }

  let expandedSecretKey: Uint8Array;
  if (mlkemKeyOrSeed.length === 64) {
    expandedSecretKey = ml_kem1024.keygen(mlkemKeyOrSeed).secretKey;
  } else if (mlkemKeyOrSeed.length === 3168) {
    expandedSecretKey = mlkemKeyOrSeed;
  } else {
    throw new Error("Invalid ML-KEM-1024 secret key or seed length.");
  }

  const x25519SS = x25519.getSharedSecret(identityPriv32, epkBytes);
  const mlkemSS = ml_kem1024.decapsulate(kemCT, expandedSecretKey);

  const kemCTHash = sha384(kemCT);
  const salt = new Uint8Array(epkBytes.length + kemCTHash.length);
  salt.set(epkBytes, 0);
  salt.set(kemCTHash, epkBytes.length);

  const ikm = new Uint8Array(x25519SS.length + mlkemSS.length);
  ikm.set(x25519SS, 0);
  ikm.set(mlkemSS, x25519SS.length);

  const wrapKeyBytes = hkdf(sha384, ikm, salt, enc.encode("hc-seal-v2"), 32);
  const aesKey = await crypto.subtle.importKey("raw", toArrayBuffer(wrapKeyBytes), { name: "AES-GCM" }, false, ["decrypt"]);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(salt) },
    aesKey,
    toArrayBuffer(ct),
  );
  const roomKey = new Uint8Array(plainBuf);
  if (roomKey.length !== 32) {
    throw new Error("Invalid unsealed room key length.");
  }
  return roomKey;
}

/** Auto-dispatches v1 X25519 or v2 Hybrid X25519+ML-KEM-1024 room-key envelopes. Fails closed on unknown versions. */
export async function unsealRoomKeyAny(
  sealedJson: string,
  bundle: UserKeyBundle,
  mlkemKeyOrSeed?: Uint8Array,
  expectedContext?: RoomKeyContext,
): Promise<Uint8Array> {
  const probe = JSON.parse(sealedJson) as { v?: number };
  if (probe.v === undefined || probe.v === 1) {
    return unsealRoomKey(sealedJson, bundle);
  }
  if (probe.v === 2) {
    const keyMaterial = mlkemKeyOrSeed ?? (bundle.mlkem_seed ? b64uDecode(bundle.mlkem_seed) : undefined);
    if (!keyMaterial) {
      throw new Error("ML-KEM-1024 private key is required to unseal hybrid v2 room key.");
    }
    return unsealRoomKeyHybridV2(sealedJson, b64uDecode(bundle.identity_seed), keyMaterial);
  }
  if (probe.v === 3) {
    if (!expectedContext) throw new Error("Expected room-key context is required to unseal v3 envelope.");
    const keyMaterial = mlkemKeyOrSeed ?? (bundle.mlkem_seed ? b64uDecode(bundle.mlkem_seed) : undefined);
    return unsealRoomKeyV3(sealedJson, b64uDecode(bundle.identity_seed), keyMaterial, expectedContext);
  }
  throw new Error(`Unsupported sealed room key version: ${String(probe.v)}`);
}

/** CNSA 2.0-aligned AES-256-GCM + HKDF-SHA-384 message encryption (12-byte nonce, hc_msg03:1). */
export async function encryptMessageV3(
  roomKey: Uint8Array,
  messageId: string,
  senderDeviceId: string,
  epoch: number,
  body: Record<string, unknown>,
): Promise<{ ciphertext: string; nonce: string }> {
  const msgKeyBytes = hkdf(sha384, roomKey, undefined, enc.encode("hc_msg03:1"), 32);
  const aesKey = await crypto.subtle.importKey("raw", toArrayBuffer(msgKeyBytes), { name: "AES-GCM" }, false, ["encrypt"]);
  const nonce = randomBytes(AES_GCM_NONCE_SIZE);
  const aad = enc.encode(`${messageId}|${senderDeviceId}|${epoch}`);
  const padded = pad256(enc.encode(JSON.stringify(body)));
  const ctBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
    aesKey,
    toArrayBuffer(padded),
  );
  return { ciphertext: b64uEncode(new Uint8Array(ctBuf)), nonce: b64uEncode(nonce) };
}

/** CNSA 2.0-aligned AES-256-GCM + HKDF-SHA-384 message decryption. */
export async function decryptMessageV3(
  roomKey: Uint8Array,
  messageId: string,
  senderDeviceId: string,
  epoch: number,
  ciphertextB64: string,
  nonceB64: string,
): Promise<Record<string, unknown>> {
  const nonce = b64uDecode(nonceB64);
  if (nonce.length !== AES_GCM_NONCE_SIZE) {
    throw new Error("Invalid AES-GCM nonce size.");
  }
  const msgKeyBytes = hkdf(sha384, roomKey, undefined, enc.encode("hc_msg03:1"), 32);
  const aesKey = await crypto.subtle.importKey("raw", toArrayBuffer(msgKeyBytes), { name: "AES-GCM" }, false, ["decrypt"]);
  const aad = enc.encode(`${messageId}|${senderDeviceId}|${epoch}`);
  const plainBuf = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: toArrayBuffer(nonce), additionalData: toArrayBuffer(aad) },
    aesKey,
    toArrayBuffer(b64uDecode(ciphertextB64)),
  );
  return JSON.parse(dec.decode(unpad256(new Uint8Array(plainBuf))));
}

/** Auto-detects v3 AES-256-GCM (12B nonce) vs v1 XChaCha20-Poly1305 (24B nonce). */
export async function decryptMessageAny(
  roomKey: Uint8Array,
  messageId: string,
  senderDeviceId: string,
  epoch: number,
  ciphertextB64: string,
  nonceB64: string,
): Promise<Record<string, unknown>> {
  const nonce = b64uDecode(nonceB64);
  if (nonce.length === AES_GCM_NONCE_SIZE) {
    return decryptMessageV3(roomKey, messageId, senderDeviceId, epoch, ciphertextB64, nonceB64);
  }
  return decryptMessage(roomKey, messageId, senderDeviceId, epoch, ciphertextB64, nonceB64);
}
