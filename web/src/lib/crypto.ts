import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { argon2id } from "hash-wasm";

export interface UserKeyBundle {
  v: number;
  auth_seed: string;
  identity_seed: string;
  mlkem_seed?: string;
  room_keys: Record<string, string>;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export const ARGON2ID_PARAMS = Object.freeze({
  memorySize: 64 * 1024,
  iterations: 3,
  parallelism: 1,
  hashLength: 32,
  saltLength: 16,
});

export async function deriveKekFromPassword(password: string, salt: Uint8Array): Promise<Uint8Array> {
  const passwordLength = Array.from(password).length;
  if (passwordLength < 12 || passwordLength > 128) {
    throw new Error("Encryption password must contain 12–128 Unicode characters.");
  }
  if (salt.length !== ARGON2ID_PARAMS.saltLength) {
    throw new Error("Invalid password salt length.");
  }
  const result = await argon2id({
    password: new TextEncoder().encode(password),
    salt,
    iterations: ARGON2ID_PARAMS.iterations,
    parallelism: ARGON2ID_PARAMS.parallelism,
    memorySize: ARGON2ID_PARAMS.memorySize,
    hashLength: ARGON2ID_PARAMS.hashLength,
    outputType: "binary",
  });
  if (!(result instanceof Uint8Array) || result.length !== ARGON2ID_PARAMS.hashLength) {
    throw new Error("Argon2id returned an invalid key.");
  }
  return result;
}

export function randomBytes(len: number): Uint8Array {
  const b = new Uint8Array(len);
  crypto.getRandomValues(b);
  return b;
}

export function safeUUID(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function b64uEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64uDecode(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? "" : "=".repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function generateBundle(initialRoomKey?: Uint8Array): UserKeyBundle {
  const room_keys: Record<string, string> = {};
  if (initialRoomKey) room_keys["1"] = b64uEncode(initialRoomKey);
  return {
    v: 1,
    auth_seed: b64uEncode(randomBytes(32)),
    identity_seed: b64uEncode(randomBytes(32)),
    room_keys,
  };
}

export function authPublicKey(bundle: UserKeyBundle): Uint8Array {
  return ed25519.getPublicKey(b64uDecode(bundle.auth_seed));
}

export function identityPublicKey(bundle: UserKeyBundle): Uint8Array {
  return x25519.getPublicKey(b64uDecode(bundle.identity_seed));
}

export interface RoomKeyEpochTransitionRecipient {
  epoch: number;
  recipientType: "user" | "mcp";
  recipientId: string;
  encryptedRoomKey: string;
}

function appendTransitionField(target: number[], value: string): void {
  const bytes = enc.encode(value);
  if (bytes.length > 0xffff) throw new Error("Room-key transition field is too large.");
  target.push((bytes.length >>> 24) & 0xff, (bytes.length >>> 16) & 0xff, (bytes.length >>> 8) & 0xff, bytes.length & 0xff);
  for (const byte of bytes) target.push(byte);
}

function appendTransitionUint64(target: number[], value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("Invalid room-key transition epoch.");
  const encoded = new Uint8Array(8);
  new DataView(encoded.buffer).setBigUint64(0, BigInt(value), false);
  for (const byte of encoded) target.push(byte);
}

/** Signs the canonical complete recipient set for a room-key epoch transition. */
export interface RoomKeyEpochCommitProof {
  epoch: number;
  transition_id: string;
  previous_epoch: number;
  actor_user_id: string;
  transition_hash: string;
  signature: string;
  actor_auth_pubkey: string;
  recipients: Array<{
    epoch: number;
    recipient_type: "user" | "mcp";
    recipient_id: string;
    envelope_hash: string;
  }>;
}

function hexToBytes(value: string): Uint8Array | null {
  if (!/^[0-9a-f]{64}$/i.test(value)) return null;
  const result = new Uint8Array(32);
  for (let i = 0; i < 32; i++) result[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return result;
}

function bytesToHex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function sha256Hex(value: string): string {
  if (!value) throw new Error("Cannot hash an empty value.");
  return bytesToHex(sha256(enc.encode(value)));
}

export function roomKeyEnvelopeHash(encryptedRoomKey: string): string {
  if (!encryptedRoomKey) throw new Error("Room-key envelope is empty.");
  return sha256Hex(encryptedRoomKey);
}

export function roomKeyEnvelopeHashMatches(encryptedRoomKey: string, expectedHash: string): boolean {
  try {
    const expected = hexToBytes(expectedHash);
    if (!expected) return false;
    const actual = sha256(enc.encode(encryptedRoomKey));
    return actual.every((byte, index) => byte === expected[index]);
  } catch {
    return false;
  }
}

/** Verifies the canonical admin signature using only public recipient envelope hashes. */
type CanonicalTransitionRecipient = {
  epoch: number;
  recipientType: string;
  recipientId: string;
  envelopeHash: Uint8Array;
};

function compareUTF8(left: string, right: string): number {
  const a = enc.encode(left);
  const b = enc.encode(right);
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

function canonicalRoomKeyEpochTransitionHash(
  actorUserId: string,
  transitionId: string,
  previousEpoch: number,
  epoch: number,
  recipients: CanonicalTransitionRecipient[],
): Uint8Array {
  if (
    !actorUserId || !transitionId || !Number.isSafeInteger(previousEpoch) || previousEpoch < 1 ||
    !Number.isSafeInteger(epoch) || epoch !== previousEpoch + 1 || recipients.length < 1 || recipients.length > 2000
  ) throw new Error("Invalid room-key epoch transition.");
  const ordered = [...recipients].sort((a, b) =>
    a.epoch - b.epoch || compareUTF8(a.recipientType, b.recipientType) || compareUTF8(a.recipientId, b.recipientId),
  );
  const transcript: number[] = [...enc.encode("hypercord:room-key-epoch-transition:v1\0")];
  appendTransitionField(transcript, "global");
  appendTransitionField(transcript, transitionId);
  appendTransitionField(transcript, actorUserId);
  appendTransitionUint64(transcript, previousEpoch);
  appendTransitionUint64(transcript, epoch);
  transcript.push((ordered.length >>> 24) & 0xff, (ordered.length >>> 16) & 0xff, (ordered.length >>> 8) & 0xff, ordered.length & 0xff);
  let previous: CanonicalTransitionRecipient | undefined;
  for (const recipient of ordered) {
    if (
      !Number.isSafeInteger(recipient.epoch) || recipient.epoch < 1 || recipient.epoch > epoch ||
      (recipient.recipientType !== "user" && recipient.recipientType !== "mcp") ||
      typeof recipient.recipientId !== "string" || !recipient.recipientId ||
      !(recipient.envelopeHash instanceof Uint8Array) || recipient.envelopeHash.length !== 32
    ) throw new Error("Invalid room-key transition recipient.");
    if (previous && previous.epoch === recipient.epoch && previous.recipientType === recipient.recipientType && previous.recipientId === recipient.recipientId) {
      throw new Error("Duplicate room-key transition recipient.");
    }
    appendTransitionUint64(transcript, recipient.epoch);
    appendTransitionField(transcript, recipient.recipientType);
    appendTransitionField(transcript, recipient.recipientId);
    for (const byte of recipient.envelopeHash) transcript.push(byte);
    previous = recipient;
  }
  return sha256(new Uint8Array(transcript));
}

/** Returns the canonical SHA-256 digest signed for a complete room-key epoch transition. */
export function hashRoomKeyEpochTransition(
  actorUserId: string,
  transitionId: string,
  previousEpoch: number,
  recipients: RoomKeyEpochTransitionRecipient[],
): string {
  const epoch = previousEpoch + 1;
  const canonicalRecipients = recipients.map((recipient) => {
    if (!recipient.encryptedRoomKey) throw new Error("Invalid room-key transition recipient.");
    return {
      epoch: recipient.epoch,
      recipientType: recipient.recipientType,
      recipientId: recipient.recipientId,
      envelopeHash: sha256(enc.encode(recipient.encryptedRoomKey)),
    };
  });
  return bytesToHex(canonicalRoomKeyEpochTransitionHash(actorUserId, transitionId, previousEpoch, epoch, canonicalRecipients));
}

/** Verifies the canonical admin signature using public recipient hashes and an independently anchored actor key. */
export function verifyRoomKeyEpochCommitProof(
  proof: RoomKeyEpochCommitProof,
  expectedActorAuthPubkey?: Uint8Array,
): boolean {
  try {
    if (
      !proof || typeof proof.actor_user_id !== "string" || !proof.actor_user_id ||
      typeof proof.transition_id !== "string" || !proof.transition_id ||
      !Number.isSafeInteger(proof.previous_epoch) || proof.previous_epoch < 1 ||
      !Number.isSafeInteger(proof.epoch) || proof.epoch !== proof.previous_epoch + 1 ||
      !Array.isArray(proof.recipients) || proof.recipients.length < 1 || proof.recipients.length > 2000
    ) return false;
    // A signature is not an identity proof unless its key is anchored in the
    // caller's independently known key set. Never trust the key carried by the
    // same server response as the signature on its own.
    if (!expectedActorAuthPubkey || expectedActorAuthPubkey.length !== 32) return false;
    const actorPublicKey = b64uDecode(proof.actor_auth_pubkey);
    const signature = b64uDecode(proof.signature);
    if (actorPublicKey.length !== 32 || signature.length !== 64) return false;
    if (!expectedActorAuthPubkey.every((byte, index) => byte === actorPublicKey[index])) return false;
    const canonicalRecipients = proof.recipients.map((recipient) => {
      const envelopeHash = hexToBytes(recipient.envelope_hash);
      if (!envelopeHash) throw new Error("Invalid room-key transition envelope hash.");
      return {
        epoch: recipient.epoch,
        recipientType: recipient.recipient_type,
        recipientId: recipient.recipient_id,
        envelopeHash,
      };
    });
    const transitionHash = canonicalRoomKeyEpochTransitionHash(
      proof.actor_user_id,
      proof.transition_id,
      proof.previous_epoch,
      proof.epoch,
      canonicalRecipients,
    );
    if (bytesToHex(transitionHash) !== proof.transition_hash.toLowerCase()) return false;
    const signingMessage = new Uint8Array([...enc.encode("hypercord:room-key-epoch-transition-signature:v1\0"), ...transitionHash]);
    return ed25519.verify(signature, signingMessage, actorPublicKey);
  } catch {
    return false;
  }
}

/** Returns epochs that carry a non-empty signature field; malformed signed records still require proof and fail closed. */
export function getSignedRoomKeyEpochs(proofs: RoomKeyEpochCommitProof[]): Set<number> {
  const epochs = new Set<number>();
  for (const proof of Array.isArray(proofs) ? proofs : []) {
    if (
      proof && Number.isSafeInteger(proof.epoch) && proof.epoch > 1 &&
      typeof proof.signature === "string" && proof.signature.length > 0
    ) epochs.add(proof.epoch);
  }
  return epochs;
}

export interface VerifiedRoomKeyEpochGrantProof {
  valid: boolean;
  envelopeHash: string;
  actorUserIds: string[];
}

/**
 * Collects the trusted signed proofs for this user's grants. Unknown actor keys
 * and non-admin signers fail closed; conflicting valid attestations invalidate
 * the epoch rather than allowing the server to choose a favorable proof.
 */
export function collectRoomKeyEpochGrantProofs(
  proofs: RoomKeyEpochCommitProof[],
  recipientUserId: string,
  ownAuthPubkey: Uint8Array,
  memberAuthPubkeys: ReadonlyMap<string, Uint8Array>,
  adminUserIds: ReadonlySet<string>,
): Map<number, VerifiedRoomKeyEpochGrantProof> {
  const states = new Map<number, {
    valid: boolean;
    envelopeHash: string;
    actorUserIds: Set<string>;
    conflict: boolean;
  }>();
  for (const proof of Array.isArray(proofs) ? proofs : []) {
    if (!proof || typeof proof !== "object") continue;
    const actorUserId = typeof proof.actor_user_id === "string" ? proof.actor_user_id : "";
    const expectedActorKey = actorUserId === recipientUserId
      ? ownAuthPubkey
      : memberAuthPubkeys.get(actorUserId);
    const valid = !!expectedActorKey && adminUserIds.has(actorUserId) &&
      verifyRoomKeyEpochCommitProof(proof, expectedActorKey);
    for (const recipient of Array.isArray(proof.recipients) ? proof.recipients : []) {
      if (!recipient || typeof recipient !== "object" || recipient.recipient_type !== "user" || recipient.recipient_id !== recipientUserId ||
          !Number.isSafeInteger(recipient.epoch) || recipient.epoch < 1) continue;
      let state = states.get(recipient.epoch);
      if (!state) {
        state = { valid: false, envelopeHash: "", actorUserIds: new Set<string>(), conflict: false };
        states.set(recipient.epoch, state);
      }
      if (!valid || state.conflict) continue;
      if (!state.valid) {
        state.valid = true;
        state.envelopeHash = recipient.envelope_hash;
        state.actorUserIds.add(actorUserId);
      } else if (state.envelopeHash !== recipient.envelope_hash) {
        state.valid = false;
        state.envelopeHash = "";
        state.actorUserIds.clear();
        state.conflict = true;
      } else {
        state.actorUserIds.add(actorUserId);
      }
    }
  }
  return new Map([...states].map(([epoch, state]) => [epoch, {
    valid: state.valid && !state.conflict,
    envelopeHash: state.envelopeHash,
    actorUserIds: [...state.actorUserIds],
  }]));
}

/**
 * New committed epochs must carry a valid proof for this exact recipient and
 * envelope. Epochs without a commit record are pre-signature legacy data and
 * remain subject to the separate legacy admin/provenance checks.
 */
export function hasVerifiedRoomKeyEpochGrantProof(
  epoch: number,
  encryptedRoomKey: string,
  committedEpochs: ReadonlySet<number>,
  proofs: ReadonlyMap<number, VerifiedRoomKeyEpochGrantProof>,
): boolean {
  if (!committedEpochs.has(epoch)) return false;
  const proof = proofs.get(epoch);
  return !!proof && proof.valid && proof.actorUserIds.length > 0 &&
    roomKeyEnvelopeHashMatches(encryptedRoomKey, proof.envelopeHash);
}

export function signRoomKeyEpochTransition(
  bundle: UserKeyBundle,
  actorUserId: string,
  transitionId: string,
  previousEpoch: number,
  recipients: RoomKeyEpochTransitionRecipient[],
): string {
  const transitionHash = hashRoomKeyEpochTransition(actorUserId, transitionId, previousEpoch, recipients);
  const signingMessage = new Uint8Array([
    ...enc.encode("hypercord:room-key-epoch-transition-signature:v1\0"),
    ...hexToBytes(transitionHash)!,
  ]);
  return b64uEncode(ed25519.sign(signingMessage, b64uDecode(bundle.auth_seed)));
}

export function encryptBundle(bundle: UserKeyBundle, key: Uint8Array): string {
  const nonce = randomBytes(24);
  const plain = enc.encode(JSON.stringify(bundle));
  const ct = xchacha20poly1305(key, nonce).encrypt(plain);
  return JSON.stringify({ n: b64uEncode(nonce), c: b64uEncode(ct) });
}

export function decryptBundle(encJson: string, key: Uint8Array): UserKeyBundle {
  const { n, c } = JSON.parse(encJson);
  const plain = xchacha20poly1305(key, b64uDecode(n)).decrypt(b64uDecode(c));
  return JSON.parse(dec.decode(plain));
}

export function decryptLegacyLoginBundle(encJson: string, syncKeyB64: string | null | undefined): UserKeyBundle {
  if (!syncKeyB64) {
    throw new Error("Server did not provide the legacy bundle key; refusing to generate replacement identity keys.");
  }
  return decryptBundle(encJson, b64uDecode(syncKeyB64));
}

export function sealRoomKey(roomKey: Uint8Array, recipientIdPub: Uint8Array): string {
  const ephPriv = randomBytes(32);
  const ephPub = x25519.getPublicKey(ephPriv);
  const shared = x25519.getSharedSecret(ephPriv, recipientIdPub);
  const wrapKey = hkdf(sha256, shared, ephPub, enc.encode("hc-seal-v1"), 32);
  const nonce = randomBytes(24);
  const ct = xchacha20poly1305(wrapKey, nonce, ephPub).encrypt(roomKey);
  return JSON.stringify({ epk: b64uEncode(ephPub), n: b64uEncode(nonce), c: b64uEncode(ct) });
}

export function unsealRoomKey(sealedJson: string, bundle: UserKeyBundle): Uint8Array {
  const { epk, n, c } = JSON.parse(sealedJson);
  const epkBytes = b64uDecode(epk);
  const shared = x25519.getSharedSecret(b64uDecode(bundle.identity_seed), epkBytes);
  const wrapKey = hkdf(sha256, shared, epkBytes, enc.encode("hc-seal-v1"), 32);
  return xchacha20poly1305(wrapKey, b64uDecode(n), epkBytes).decrypt(b64uDecode(c));
}

export function deriveSubkey(
  roomKey: Uint8Array,
  context8: string,
  subkeyId: number,
  salt?: Uint8Array,
): Uint8Array {
  return hkdf(sha256, roomKey, salt, enc.encode(`${context8}:${subkeyId}`), 32);
}

/** XChaCha20-Poly1305 packet format shared with the Flutter client: nonce(24) || ciphertext || tag. */
export function encryptAeadBytes(keyBytes: Uint8Array, plain: Uint8Array, aad: Uint8Array = new Uint8Array()): Uint8Array {
  if (keyBytes.length !== 32) throw new Error("AEAD key must be 32 bytes.");
  const nonce = randomBytes(24);
  const ciphertext = xchacha20poly1305(keyBytes, nonce, aad).encrypt(plain);
  const packet = new Uint8Array(24 + ciphertext.length);
  packet.set(nonce, 0);
  packet.set(ciphertext, 24);
  return packet;
}

export function decryptAeadBytes(keyBytes: Uint8Array, packet: Uint8Array, aad: Uint8Array = new Uint8Array()): Uint8Array {
  if (keyBytes.length !== 32) throw new Error("AEAD key must be 32 bytes.");
  if (packet.length < 40) throw new Error("AEAD packet is truncated.");
  const nonce = packet.subarray(0, 24);
  const ciphertext = packet.subarray(24);
  return xchacha20poly1305(keyBytes, nonce, aad).decrypt(ciphertext);
}

function pad256(data: Uint8Array): Uint8Array {
  const total = Math.ceil((data.length + 4) / 256) * 256;
  const out = new Uint8Array(total);
  new DataView(out.buffer).setUint32(0, data.length, false);
  out.set(data, 4);
  return out;
}

function unpad256(padded: Uint8Array): Uint8Array {
  if (padded.length < 4) throw new Error("invalid padded block");
  const len = new DataView(padded.buffer, padded.byteOffset, 4).getUint32(0, false);
  return padded.slice(4, 4 + len);
}

export function encryptMessage(
  roomKey: Uint8Array,
  messageId: string,
  senderDeviceId: string,
  epoch: number,
  body: Record<string, unknown>
): { ciphertext: string; nonce: string } {
  const msgKey = deriveSubkey(roomKey, "hc_msg01", 1);
  const nonce = randomBytes(24);
  const aad = enc.encode(`${messageId}|${senderDeviceId}|${epoch}`);
  const padded = pad256(enc.encode(JSON.stringify(body)));
  const ct = xchacha20poly1305(msgKey, nonce, aad).encrypt(padded);
  return { ciphertext: b64uEncode(ct), nonce: b64uEncode(nonce) };
}

export function decryptMessage(
  roomKey: Uint8Array,
  messageId: string,
  senderDeviceId: string,
  epoch: number,
  ciphertextB64: string,
  nonceB64: string
): Record<string, unknown> {
  const msgKey = deriveSubkey(roomKey, "hc_msg01", 1);
  const aad = enc.encode(`${messageId}|${senderDeviceId}|${epoch}`);
  const padded = xchacha20poly1305(msgKey, b64uDecode(nonceB64), aad).decrypt(b64uDecode(ciphertextB64));
  return JSON.parse(dec.decode(unpad256(padded)));
}

export function encryptSignal(
  roomKey: Uint8Array,
  callId: string,
  senderDeviceId: string,
  seq: number,
  payload: Record<string, unknown>
): { blob: string; nonce: string } {
  const sigKey = deriveSubkey(roomKey, "hc_sig01", 2);
  const nonce = randomBytes(24);
  const aad = enc.encode(`${callId}|${senderDeviceId}|${seq}`);
  const ct = xchacha20poly1305(sigKey, nonce, aad).encrypt(enc.encode(JSON.stringify(payload)));
  return { blob: b64uEncode(ct), nonce: b64uEncode(nonce) };
}

export function decryptSignal(
  roomKey: Uint8Array,
  callId: string,
  senderDeviceId: string,
  seq: number,
  blobB64: string,
  nonceB64: string
): Record<string, unknown> {
  const sigKey = deriveSubkey(roomKey, "hc_sig01", 2);
  const aad = enc.encode(`${callId}|${senderDeviceId}|${seq}`);
  const plain = xchacha20poly1305(sigKey, b64uDecode(nonceB64), aad).decrypt(b64uDecode(blobB64));
  return JSON.parse(dec.decode(plain));
}

export function encryptFileBytes(keyBytes: Uint8Array, plain: Uint8Array): Uint8Array {
  const nonce = randomBytes(24);
  const ct = xchacha20poly1305(keyBytes, nonce).encrypt(plain);
  const out = new Uint8Array(24 + ct.length);
  out.set(nonce, 0);
  out.set(ct, 24);
  return out;
}

export function decryptFileBytes(keyBytes: Uint8Array, packet: Uint8Array): Uint8Array {
  const nonce = packet.slice(0, 24);
  const ct = packet.slice(24);
  return xchacha20poly1305(keyBytes, nonce).decrypt(ct);
}

export function safetyCode(roomKey: Uint8Array): string {
  const sub = deriveSubkey(roomKey, "hc_saf01", 3);
  const groups: string[] = [];
  for (let i = 0; i < 6; i++) {
    const val =
      ((sub[i * 4] << 24) | (sub[i * 4 + 1] << 16) | (sub[i * 4 + 2] << 8) | sub[i * 4 + 3]) & 0x7fffffff;
    groups.push(String(val % 100000).padStart(5, "0"));
  }
  return groups.join(" ");
}
