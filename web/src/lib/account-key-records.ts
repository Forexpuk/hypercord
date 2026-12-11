import {
  b64uDecode,
  b64uEncode,
  verifyAccountKeyRecord,
  verifyBotAccountKeyRecord,
} from "./crypto";

export const TRUSTED_ACCOUNT_KEYS_STORAGE_KEY = "hc_trusted_account_key_pins_v1";
const TRUSTED_ACCOUNT_KEYS_LOCK_NAME = "hypercord:trusted-account-key-pins:v1";

export interface AccountKeyPinLockManager {
  request<T>(name: string, options: { mode: "exclusive" }, callback: () => T | PromiseLike<T>): Promise<T>;
}

export interface AccountKeyRecordMember {
  user_id?: string;
  role?: string;
  is_bot?: boolean;
  auth_pubkey?: string;
  identity_pubkey?: string;
  pqc_kem_pubkey?: string;
  key_generation?: number;
  key_record_signature?: string;
  key_record_signer_user_id?: string;
}

interface AccountKeyPin {
  auth_pubkey: string;
  identity_pubkey: string;
  pqc_kem_pubkey: string;
  key_generation: number;
  key_record_signer_user_id: string;
}

type PinMap = Record<string, AccountKeyPin>;

function getBrowserLockManager(): AccountKeyPinLockManager {
  if (typeof navigator === "undefined" || !navigator.locks || typeof navigator.locks.request !== "function") {
    throw new Error("Cross-tab account-key pin locking is unavailable; refusing to mutate trusted key pins.");
  }
  return navigator.locks as unknown as AccountKeyPinLockManager;
}

function getBrowserStorage(): Storage {
  if (typeof window === "undefined" || !window.localStorage) {
    throw new Error("Persistent account-key pin storage is unavailable; refusing unpinned key use.");
  }
  return window.localStorage;
}

function readPins(storage: Storage): PinMap {
  const raw = storage.getItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY);
  if (!raw) return Object.create(null) as PinMap;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Trusted account-key pins are corrupt; refusing to replace them automatically.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Trusted account-key pin store has an invalid shape.");
  }
  const pins: PinMap = Object.create(null) as PinMap;
  for (const [userId, value] of Object.entries(parsed)) {
    if (!userId || !value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Trusted account-key pin store contains an invalid entry.");
    }
    const pin = value as Partial<AccountKeyPin>;
    if (
      typeof pin.auth_pubkey !== "string" || typeof pin.identity_pubkey !== "string" ||
      typeof pin.pqc_kem_pubkey !== "string" || !Number.isSafeInteger(pin.key_generation) ||
      Number(pin.key_generation) < 1 ||
      (pin.key_record_signer_user_id !== undefined && typeof pin.key_record_signer_user_id !== "string")
    ) {
      throw new Error("Trusted account-key pin store contains malformed key material.");
    }
    pins[userId] = {
      auth_pubkey: pin.auth_pubkey,
      identity_pubkey: pin.identity_pubkey,
      pqc_kem_pubkey: pin.pqc_kem_pubkey,
      key_generation: Number(pin.key_generation),
      key_record_signer_user_id: pin.key_record_signer_user_id || userId,
    };
  }
  return pins;
}

export async function pinVerifiedAccountKeyRecord(
  userId: string,
  authPubkey: Uint8Array,
  identityPubkey: Uint8Array,
  pqcKemPubkey: Uint8Array | undefined,
  generation: number,
  storage: Storage = getBrowserStorage(),
  signerUserId = userId,
  lockManager?: AccountKeyPinLockManager,
): Promise<void> {
  if (!userId || authPubkey.length !== 32 || identityPubkey.length !== 32 ||
      (pqcKemPubkey && pqcKemPubkey.length !== 1568) ||
      !Number.isSafeInteger(generation) || generation < 1 || !signerUserId) {
    throw new Error("Account key record has invalid key material or generation.");
  }
  const next: AccountKeyPin = {
    auth_pubkey: b64uEncode(authPubkey),
    identity_pubkey: b64uEncode(identityPubkey),
    pqc_kem_pubkey: pqcKemPubkey ? b64uEncode(pqcKemPubkey) : "",
    key_generation: generation,
    key_record_signer_user_id: signerUserId,
  };
  const locks = lockManager ?? getBrowserLockManager();
  await locks.request(TRUSTED_ACCOUNT_KEYS_LOCK_NAME, { mode: "exclusive" }, () => {
    // The read/check/write sequence must be serialized across tabs. A plain
    // localStorage read-modify-write can otherwise let a stale tab overwrite a
    // newer generation-2 pin with generation 1.
    const pins = readPins(storage);
    const previous = pins[userId];
    if (previous) {
      if (previous.auth_pubkey !== next.auth_pubkey) {
        throw new Error(`Account authentication key changed for ${userId}; verify the new fingerprint out of band before proceeding.`);
      }
      if (previous.key_record_signer_user_id !== next.key_record_signer_user_id) {
        throw new Error(`Account key record signer changed for ${userId}; verify the new owner out of band before proceeding.`);
      }
      if (previous.identity_pubkey !== next.identity_pubkey) {
        throw new Error(`Account X25519 identity key changed for ${userId}; key rotation is not supported.`);
      }
      if (generation < previous.key_generation) {
        throw new Error(`Account key record rollback detected for ${userId}.`);
      }
      if (generation === previous.key_generation && previous.pqc_kem_pubkey !== next.pqc_kem_pubkey) {
        throw new Error(`Account ML-KEM key changed without a generation increase for ${userId}.`);
      }
      if (generation > previous.key_generation) {
        const validPqcEnrollment = previous.key_generation === 1 && generation === 2 &&
          previous.pqc_kem_pubkey === "" && next.pqc_kem_pubkey !== "";
        if (!validPqcEnrollment) {
          throw new Error(`Unsupported account key generation change for ${userId}.`);
        }
      }
    }
    pins[userId] = next;
    try {
      storage.setItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY, JSON.stringify(pins));
    } catch {
      throw new Error("Unable to persist the account-key trust pin; refusing to use an unpinned key.");
    }
  });
}

export async function verifyAndPinMemberKeyRecord(
  member: AccountKeyRecordMember,
  storage?: Storage,
  membersById?: ReadonlyMap<string, AccountKeyRecordMember>,
  lockManager?: AccountKeyPinLockManager,
): Promise<boolean> {
  const userId = member.user_id || "";
  if (!userId) throw new Error("Account key record is missing user_id.");
  const signerUserId = member.key_record_signer_user_id || "";
  const generation = Number(member.key_generation || 0);
  if (generation !== 1 && generation !== 2) throw new Error(`Account ${userId} has no supported signed key record.`);
  if (!member.identity_pubkey || !member.key_record_signature) {
    if (member.is_bot && !member.identity_pubkey) return false;
    throw new Error(`Account ${userId} has an incomplete signed key record.`);
  }
  const identityPub = b64uDecode(member.identity_pubkey);
  const pqcPub = member.pqc_kem_pubkey ? b64uDecode(member.pqc_kem_pubkey) : undefined;
  if (identityPub.length !== 32 || (pqcPub && pqcPub.length !== 1568)) {
    throw new Error(`Account ${userId} has malformed public-key material.`);
  }
  if ((generation === 1 && pqcPub) || (generation === 2 && !pqcPub)) {
    throw new Error(`Account ${userId} has an inconsistent key generation and PQC capability.`);
  }

  if (member.is_bot) {
    if (!signerUserId || signerUserId === userId || !membersById) {
      throw new Error(`E2EE bot ${userId} is missing its owner-attested key record context.`);
    }
    const owner = membersById.get(signerUserId);
    if (!owner || owner.is_bot || owner.user_id !== signerUserId || !owner.auth_pubkey ||
        !owner.identity_pubkey || !owner.key_record_signature || !owner.key_record_signer_user_id) {
      throw new Error(`E2EE bot ${userId} owner ${signerUserId} is unavailable or unverified.`);
    }
    await verifyAndPinMemberKeyRecord(owner, storage, membersById, lockManager);
    const ownerAuthPub = b64uDecode(owner.auth_pubkey);
    if (!verifyBotAccountKeyRecord(userId, signerUserId, generation, identityPub, pqcPub,
      member.key_record_signature, ownerAuthPub)) {
      throw new Error(`E2EE bot ${userId} has an invalid owner-signed key record.`);
    }
    await pinVerifiedAccountKeyRecord(userId, ownerAuthPub, identityPub, pqcPub, generation, storage, signerUserId, lockManager);
    return true;
  }

  if (signerUserId !== userId || !member.auth_pubkey) {
    throw new Error(`Account key record signer mismatch for ${userId}.`);
  }
  const authPub = b64uDecode(member.auth_pubkey);
  if (authPub.length !== 32 || !verifyAccountKeyRecord(userId, generation, identityPub, pqcPub, member.key_record_signature, authPub)) {
    throw new Error(`Account ${userId} has an invalid Ed25519-signed public-key record.`);
  }
  await pinVerifiedAccountKeyRecord(userId, authPub, identityPub, pqcPub, generation, storage, signerUserId, lockManager);
  return true;
}

export async function verifyAndPinMemberKeyRecords(
  members: readonly AccountKeyRecordMember[],
  storage?: Storage,
  lockManager?: AccountKeyPinLockManager,
): Promise<void> {
  const membersById = new Map<string, AccountKeyRecordMember>();
  for (const member of members) {
    if (member.user_id) membersById.set(member.user_id, member);
  }
  // Pin all human owners before validating bot records that depend on them.
  for (const member of members) {
    if (!member.is_bot) await verifyAndPinMemberKeyRecord(member, storage, membersById, lockManager);
  }
  for (const member of members) {
    if (member.is_bot && member.identity_pubkey) await verifyAndPinMemberKeyRecord(member, storage, membersById, lockManager);
  }
}
