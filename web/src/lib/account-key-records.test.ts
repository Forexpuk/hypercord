import { describe, expect, it } from "vitest";
import {
  authPublicKey,
  b64uEncode,
  generateBundle,
  identityPublicKey,
  signAccountKeyRecord,
  signBotAccountKeyRecord,
  verifyBotAccountKeyRecord,
} from "./crypto";
import { generateMLKEM1024Keypair } from "./pqc-crypto";
import {
  TRUSTED_ACCOUNT_KEYS_STORAGE_KEY,
  verifyAndPinMemberKeyRecord,
  verifyAndPinMemberKeyRecords,
  type AccountKeyPinLockManager,
  type AccountKeyRecordMember,
} from "./account-key-records";

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() { return values.size; },
    clear() { values.clear(); },
    getItem(key: string) { return values.get(key) ?? null; },
    key(index: number) { return [...values.keys()][index] ?? null; },
    removeItem(key: string) { values.delete(key); },
    setItem(key: string, value: string) { values.set(key, String(value)); },
  } as Storage;
}

function testLockManager(): AccountKeyPinLockManager {
  let queue = Promise.resolve();
  return {
    request<T>(_name: string, _options: { mode: "exclusive" }, callback: () => T | PromiseLike<T>): Promise<T> {
      const run = queue.then(() => callback());
      queue = run.then(() => undefined, () => undefined);
      return run;
    },
  };
}

function memberRecord(userId: string, bundle: ReturnType<typeof generateBundle>, generation = 1, pqcPub?: Uint8Array): AccountKeyRecordMember {
  const authPub = authPublicKey(bundle);
  const identityPub = identityPublicKey(bundle);
  return {
    user_id: userId,
    role: "member",
    auth_pubkey: b64uEncode(authPub),
    identity_pubkey: b64uEncode(identityPub),
    pqc_kem_pubkey: pqcPub ? b64uEncode(pqcPub) : undefined,
    key_generation: generation,
    key_record_signature: signAccountKeyRecord(bundle, userId, generation, identityPub, pqcPub),
    key_record_signer_user_id: userId,
  };
}

describe("signed account key records and TOFU pins", () => {
  it("verifies a self-signed account record and persists the first-seen key pin", async () => {
    const storage = memoryStorage();
    const bundle = generateBundle();
    const member = memberRecord("alice", bundle);
    await expect(verifyAndPinMemberKeyRecord(member, storage, undefined, testLockManager())).resolves.toBe(true);
    const pins = JSON.parse(storage.getItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY) || "{}");
    expect(pins.alice).toMatchObject({
      auth_pubkey: member.auth_pubkey,
      identity_pubkey: member.identity_pubkey,
      key_generation: 1,
      pqc_kem_pubkey: "",
    });
  });

  it("rejects signature tampering and account/signer substitution", async () => {
    const storage = memoryStorage();
    const bundle = generateBundle();
    const member = memberRecord("alice", bundle);
    const locks = testLockManager();
    await expect(verifyAndPinMemberKeyRecord({ ...member, key_record_signature: `${member.key_record_signature}A` }, storage, undefined, locks)).rejects.toThrow(/invalid Ed25519/);
    await expect(verifyAndPinMemberKeyRecord({ ...member, user_id: "mallory" }, storage, undefined, locks)).rejects.toThrow(/signer mismatch/);
    await expect(verifyAndPinMemberKeyRecord({ ...member, key_record_signer_user_id: "mallory" }, storage, undefined, locks)).rejects.toThrow(/signer mismatch/);
  });

  it("detects authentication-key and identity-key substitution after first contact", async () => {
    const storage = memoryStorage();
    const locks = testLockManager();
    const original = generateBundle();
    await verifyAndPinMemberKeyRecord(memberRecord("alice", original), storage, undefined, locks);

    const replacementAuth = generateBundle();
    await expect(verifyAndPinMemberKeyRecord(memberRecord("alice", replacementAuth), storage, undefined, locks)).rejects.toThrow(/authentication key changed/);

    const replacementIdentity = { ...original, identity_seed: generateBundle().identity_seed };
    await expect(verifyAndPinMemberKeyRecord(memberRecord("alice", replacementIdentity), storage, undefined, locks)).rejects.toThrow(/identity key changed/);
  });

  it("allows only the signed generation-1 to generation-2 ML-KEM enrollment", async () => {
    const storage = memoryStorage();
    const locks = testLockManager();
    const bundle = generateBundle();
    await verifyAndPinMemberKeyRecord(memberRecord("alice", bundle), storage, undefined, locks);
    const pqc = generateMLKEM1024Keypair();
    const generation2 = memberRecord("alice", bundle, 2, pqc.publicKey);
    await expect(verifyAndPinMemberKeyRecord(generation2, storage, undefined, locks)).resolves.toBe(true);
    await expect(verifyAndPinMemberKeyRecord(memberRecord("alice", bundle), storage, undefined, locks)).rejects.toThrow(/rollback/);
  });

  it("serializes cross-tab first-contact pinning so a stale generation cannot overwrite generation 2", async () => {
    const bundle = generateBundle();
    const generation1 = memberRecord("alice", bundle);
    const pqc = generateMLKEM1024Keypair();
    const generation2 = memberRecord("alice", bundle, 2, pqc.publicKey);

    const generation1FirstStorage = memoryStorage();
    const generation1FirstLocks = testLockManager();
    await Promise.all([
      verifyAndPinMemberKeyRecord(generation1, generation1FirstStorage, undefined, generation1FirstLocks),
      verifyAndPinMemberKeyRecord(generation2, generation1FirstStorage, undefined, generation1FirstLocks),
    ]);
    const upgradedPins = JSON.parse(generation1FirstStorage.getItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY) || "{}");
    expect(upgradedPins.alice.key_generation).toBe(2);
    expect(upgradedPins.alice.pqc_kem_pubkey).toBe(generation2.pqc_kem_pubkey);

    const generation2FirstStorage = memoryStorage();
    const generation2FirstLocks = testLockManager();
    const [upgradeResult, staleResult] = await Promise.allSettled([
      verifyAndPinMemberKeyRecord(generation2, generation2FirstStorage, undefined, generation2FirstLocks),
      verifyAndPinMemberKeyRecord(generation1, generation2FirstStorage, undefined, generation2FirstLocks),
    ]);
    expect(upgradeResult.status).toBe("fulfilled");
    expect(staleResult.status).toBe("rejected");
    if (staleResult.status === "rejected") expect(String(staleResult.reason)).toMatch(/rollback/);
    const protectedPins = JSON.parse(generation2FirstStorage.getItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY) || "{}");
    expect(protectedPins.alice.key_generation).toBe(2);
  });

  it("rejects unsupported generation changes and inconsistent PQC capability", async () => {
    const storage = memoryStorage();
    const locks = testLockManager();
    const bundle = generateBundle();
    const pqc = generateMLKEM1024Keypair();
    const generation2 = memberRecord("alice", bundle, 2, pqc.publicKey);
    await expect(verifyAndPinMemberKeyRecord({ ...generation2, key_generation: 3 }, storage, undefined, locks)).rejects.toThrow(/supported signed key record/);
    await expect(verifyAndPinMemberKeyRecord({ ...generation2, pqc_kem_pubkey: undefined }, storage, undefined, locks)).rejects.toThrow(/inconsistent key generation/);
    await expect(verifyAndPinMemberKeyRecord({ ...memberRecord("alice", bundle), pqc_kem_pubkey: b64uEncode(pqc.publicKey) }, storage, undefined, locks)).rejects.toThrow(/inconsistent key generation/);
  });

  it("requires and verifies an owner-signed E2EE bot record", async () => {
    const storage = memoryStorage();
    const locks = testLockManager();
    const ownerBundle = generateBundle();
    const botBundle = generateBundle();
    const owner = memberRecord("alice", ownerBundle);
    const botIdentity = identityPublicKey(botBundle);
    const bot: AccountKeyRecordMember = {
      user_id: "bot-1",
      is_bot: true,
      identity_pubkey: b64uEncode(botIdentity),
      key_generation: 1,
      key_record_signer_user_id: "alice",
      key_record_signature: signBotAccountKeyRecord(ownerBundle, "bot-1", "alice", 1, botIdentity),
    };
    await expect(verifyAndPinMemberKeyRecord(bot, storage, undefined, locks)).rejects.toThrow(/owner-attested/);
    await expect(verifyAndPinMemberKeyRecords([bot], storage, locks)).rejects.toThrow(/owner/);
    await expect(verifyAndPinMemberKeyRecords([owner, bot], storage, locks)).resolves.toBeUndefined();
    expect(verifyBotAccountKeyRecord("bot-1", "alice", 1, botIdentity, undefined,
      bot.key_record_signature || "", authPublicKey(ownerBundle))).toBe(true);
    const pins = JSON.parse(storage.getItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY) || "{}");
    expect(pins["bot-1"]).toMatchObject({
      auth_pubkey: owner.auth_pubkey,
      identity_pubkey: bot.identity_pubkey,
      key_record_signer_user_id: "alice",
    });
    await expect(verifyAndPinMemberKeyRecords([owner, { ...bot, key_record_signer_user_id: "mallory" }], storage, locks)).rejects.toThrow(/owner/);
    await expect(verifyAndPinMemberKeyRecords([{ user_id: "bot-2", is_bot: true }], storage, locks)).resolves.toBeUndefined();
  });

  it("does not silently replace a corrupt local pin store", async () => {
    const storage = memoryStorage();
    storage.setItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY, "{invalid-json");
    await expect(verifyAndPinMemberKeyRecord(memberRecord("alice", generateBundle()), storage, undefined, testLockManager())).rejects.toThrow(/corrupt/);
  });
});
