import { describe, expect, it, vi } from "vitest";
import {
  authPublicKey,
  b64uDecode,
  b64uEncode,
  decryptBundle,
  deriveKekFromPassword,
  encryptBundle,
  generateBundle,
  identityPublicKey,
  randomBytes,
  verifyAccountKeyRecord,
} from "./crypto";
import { unlockLoginBundle } from "./auth-bundle";
import { generateMLKEM1024Keypair } from "./pqc-crypto";
import type { AccountKeyPinLockManager } from "./account-key-records";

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

function makeAccountKeyRecordAPI(
  bundle: ReturnType<typeof generateBundle>,
  userId: string,
  pqcPublicKey?: Uint8Array,
  initialGeneration = 0,
) {
  const identity = identityPublicKey(bundle);
  const auth = authPublicKey(bundle);
  const state: Record<string, unknown> = {
    user_id: userId,
    auth_pubkey: b64uEncode(auth),
    identity_pubkey: b64uEncode(identity),
    key_generation: initialGeneration,
    key_record_signature: "",
    ...(pqcPublicKey ? { pqc_kem_pubkey: b64uEncode(pqcPublicKey) } : {}),
  };
  const apiFetch = vi.fn(async (path: string, opts?: RequestInit, token?: string) => {
    if (path === "/api/users/me/key-record" && !opts?.method) {
      expect(token).toBeTruthy();
      return { ...state };
    }
    if (path === "/api/users/me/key-record" && opts?.method === "PUT") {
      expect(token).toBeTruthy();
      const body = JSON.parse(String(opts.body)) as { key_generation: number; key_record_signature: string };
      expect(verifyAccountKeyRecord(userId, body.key_generation, identity, pqcPublicKey, body.key_record_signature, auth)).toBe(true);
      state.key_generation = body.key_generation;
      state.key_record_signature = body.key_record_signature;
      return { ok: true, key_generation: body.key_generation };
    }
    throw new Error(`unexpected API call: ${path}`);
  });
  return { apiFetch, state };
}

const BUNDLE_GENERATION = "0123456789abcdef0123456789abcdef";

describe("server-blind login bundle handling", () => {
  it("migrates a legacy v1 bundle and bootstraps its signed account key record", async () => {
    const bundle = generateBundle(randomBytes(32));
    const legacySyncKey = randomBytes(32);
    const userId = "alice-legacy-id";
    const response = {
      user_id: userId,
      session_token: "session-token",
      bundle_version: 1,
      bundle_revision: 1,
      bundle_revision_generation: BUNDLE_GENERATION,
      enc_key_bundle: encryptBundle(bundle, legacySyncKey),
      sync_key: b64uEncode(legacySyncKey),
    };
    const migrations: Record<string, unknown>[] = [];
    let committedState: Record<string, unknown> = {};
    const keyRecordAPI = makeAccountKeyRecordAPI(bundle, userId);
    const apiFetch = vi.fn(async (path: string, opts?: RequestInit, token?: string) => {
      if (path === "/api/users/me/bundle" && (!opts?.method || opts.method === "GET")) {
        expect(token).toBe("session-token");
        if (Object.keys(committedState).length > 0) return { bundle_cas_version: 2, ...committedState };
        return {
          bundle_cas_version: 2,
          bundle_version: 1,
          bundle_revision: 1,
          bundle_revision_generation: BUNDLE_GENERATION,
          enc_key_bundle: response.enc_key_bundle,
        };
      }
      if (path === "/api/users/me/bundle" && opts?.method === "PUT") {
        expect(token).toBe("session-token");
        const body = JSON.parse(String(opts?.body)) as Record<string, unknown>;
        migrations.push(body);
        const migrationKek = await deriveKekFromPassword(
          "correct horse battery staple",
          b64uDecode(String(body.kdf_salt)),
        );
        const migratedBundle = decryptBundle(String(body.enc_key_bundle), migrationKek);
        const concurrentBundle = {
          ...migratedBundle,
          room_keys: { ...migratedBundle.room_keys, "2": "concurrent-room-key" },
        };
        committedState = {
          bundle_version: 2,
          kdf_salt: body.kdf_salt,
          enc_key_bundle: encryptBundle(concurrentBundle, migrationKek),
          bundle_revision: 3,
          bundle_revision_generation: BUNDLE_GENERATION,
          bundle_cas_version: 2,
        };
        migrationKek.fill(0);
        // Simulate a lost migration response followed by another device's
        // room-key write under the same migrated KEK.
        throw new Error("connection reset after commit");
      }
      if (path === "/api/auth/logout") throw new Error("logout must not run after reconciled success");
      return keyRecordAPI.apiFetch(path, opts, token);
    });

    const unlocked = await unlockLoginBundle(
      response,
      "alice",
      "correct horse battery staple",
      "correct horse battery staple",
      apiFetch,
      memoryStorage(),
      testLockManager(),
    );

    expect(unlocked.bundleVersion).toBe(2);
    expect(unlocked.bundleRevision).toBe(3);
    expect(unlocked.bundleRevisionGeneration).toBe(BUNDLE_GENERATION);
    expect(unlocked.bundle).toEqual({
      ...bundle,
      room_keys: { ...bundle.room_keys, "2": "concurrent-room-key" },
    });
    const migration = migrations[0];
    expect(migration).not.toHaveProperty("password");
    expect(migration).not.toHaveProperty("sync_key");
    expect(migration).toMatchObject({ bundle_version: 2, expected_bundle_revision: 1, expected_bundle_revision_generation: BUNDLE_GENERATION });
    expect(typeof migration.kdf_salt).toBe("string");
    expect(typeof migration.enc_key_bundle).toBe("string");
    expect(decryptBundle(String(migration.enc_key_bundle), b64uDecode(unlocked.kekB64))).toEqual(bundle);
    expect(keyRecordAPI.state.key_generation).toBe(1);
    expect(keyRecordAPI.state.key_record_signature).toEqual(expect.any(String));
    expect(apiFetch).toHaveBeenCalledTimes(6);
  });

  it("refuses legacy migration before writing when the server lacks authenticated CAS capability", async () => {
    const bundle = generateBundle(randomBytes(32));
    const legacySyncKey = randomBytes(32);
    const response = {
      user_id: "alice-old-server-id",
      session_token: "old-server-session",
      bundle_version: 1,
      bundle_revision: 1,
      bundle_revision_generation: BUNDLE_GENERATION,
      enc_key_bundle: encryptBundle(bundle, legacySyncKey),
      sync_key: b64uEncode(legacySyncKey),
    };
    const apiFetch = vi.fn(async (path: string, opts?: RequestInit) => {
      if (path === "/api/users/me/bundle") return { bundle_version: 1, bundle_revision: 1 };
      if (path === "/api/auth/logout") return { ok: true };
      throw new Error(`unexpected API call: ${path}`);
    });

    await expect(unlockLoginBundle(
      response,
      "alice",
      "correct horse battery staple",
      "correct horse battery staple",
      apiFetch,
      memoryStorage(),
      testLockManager(),
    )).rejects.toThrow(/does not advertise authenticated bundle CAS/);

    expect(apiFetch).toHaveBeenCalledWith("/api/users/me/bundle", {}, "old-server-session");
    expect(apiFetch.mock.calls.some(([path, opts]) => path === "/api/users/me/bundle" && opts?.method === "PUT")).toBe(false);
  });

  it("refuses legacy migration when the restore generation changed after login", async () => {
    const bundle = generateBundle(randomBytes(32));
    const legacySyncKey = randomBytes(32);
    const response = {
      user_id: "alice-restored-id",
      session_token: "restored-session",
      bundle_version: 1,
      bundle_revision: 4,
      bundle_revision_generation: BUNDLE_GENERATION,
      enc_key_bundle: encryptBundle(bundle, legacySyncKey),
      sync_key: b64uEncode(legacySyncKey),
    };
    const apiFetch = vi.fn(async (path: string, opts?: RequestInit) => {
      if (path === "/api/users/me/bundle" && (!opts?.method || opts.method === "GET")) {
        return {
          bundle_cas_version: 2,
          bundle_version: 1,
          bundle_revision: 4,
          bundle_revision_generation: "fedcba9876543210fedcba9876543210",
          enc_key_bundle: response.enc_key_bundle,
        };
      }
      if (path === "/api/auth/logout") return { ok: true };
      throw new Error(`unexpected API call: ${path}`);
    });

    await expect(unlockLoginBundle(
      response,
      "alice",
      "correct horse battery staple",
      "correct horse battery staple",
      apiFetch,
      memoryStorage(),
      testLockManager(),
    )).rejects.toThrow(/restore generation changed/);

    expect(apiFetch.mock.calls.some(([path, opts]) => path === "/api/users/me/bundle" && opts?.method === "PUT")).toBe(false);
    expect(apiFetch).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" }, "restored-session");
  });

  it("unlocks a v2 bundle locally and verifies its account key record", async () => {
    const salt = randomBytes(16);
    const bundle = generateBundle(randomBytes(32));
    const userId = "alice-v2-id";
    const { deriveKekFromPassword } = await import("./crypto");
    const kek = await deriveKekFromPassword("correct horse battery staple", salt);
    const response = {
      user_id: userId,
      session_token: "v2-session",
      bundle_version: 2,
      bundle_revision: 7,
      bundle_revision_generation: BUNDLE_GENERATION,
      kdf_salt: b64uEncode(salt),
      enc_key_bundle: encryptBundle(bundle, kek),
    };
    const { apiFetch, state } = makeAccountKeyRecordAPI(bundle, userId);

    const unlocked = await unlockLoginBundle(
      response,
      "alice",
      "correct horse battery staple",
      "",
      apiFetch,
      memoryStorage(),
      testLockManager(),
    );
    expect(unlocked.bundleVersion).toBe(2);
    expect(unlocked.bundleRevision).toBe(7);
    expect(unlocked.bundleRevisionGeneration).toBe(BUNDLE_GENERATION);
    expect(unlocked.bundle).toEqual(bundle);
    expect(state.key_generation).toBe(1);
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it("bootstraps generation 2 when an older account already has an ML-KEM key", async () => {
    const salt = randomBytes(16);
    const seed = randomBytes(64);
    const pqcPublicKey = generateMLKEM1024Keypair(seed).publicKey;
    const bundle = { ...generateBundle(randomBytes(32)), mlkem_seed: b64uEncode(seed) };
    const userId = "alice-legacy-pqc-id";
    const { deriveKekFromPassword } = await import("./crypto");
    const kek = await deriveKekFromPassword("correct horse battery staple", salt);
    const response = {
      user_id: userId,
      session_token: "legacy-pqc-session",
      bundle_version: 2,
      bundle_revision_generation: BUNDLE_GENERATION,
      kdf_salt: b64uEncode(salt),
      enc_key_bundle: encryptBundle(bundle, kek),
    };
    const { apiFetch, state } = makeAccountKeyRecordAPI(bundle, userId, pqcPublicKey);
    const unlocked = await unlockLoginBundle(
      response,
      "alice",
      "correct horse battery staple",
      "",
      apiFetch,
      memoryStorage(),
      testLockManager(),
    );
    expect(unlocked.bundle).toEqual(bundle);
    expect(state.key_generation).toBe(2);
    expect(verifyAccountKeyRecord(
      userId, 2, identityPublicKey(bundle), pqcPublicKey,
      String(state.key_record_signature), authPublicKey(bundle),
    )).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(3);
  });

  it("revokes the just-issued session when a v2 encryption password cannot unlock the bundle", async () => {
    const salt = randomBytes(16);
    const bundle = generateBundle(randomBytes(32));
    const { deriveKekFromPassword } = await import("./crypto");
    const correctKek = await deriveKekFromPassword("correct horse battery staple", salt);
    const response = {
      user_id: "alice-id",
      session_token: "wrong-password-session",
      bundle_version: 2,
      bundle_revision_generation: BUNDLE_GENERATION,
      kdf_salt: b64uEncode(salt),
      enc_key_bundle: encryptBundle(bundle, correctKek),
    };
    const apiFetch = vi.fn(async (path: string) => {
      if (path === "/api/auth/logout") return { ok: true };
      throw new Error(`unexpected API call: ${path}`);
    });

    await expect(unlockLoginBundle(response, "alice", "different password material", "different password material", apiFetch, memoryStorage(), testLockManager())).rejects.toThrow();
    expect(apiFetch).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" }, "wrong-password-session");
  });

  it("rejects an account-key directory that does not match the unlocked account keys", async () => {
    const salt = randomBytes(16);
    const bundle = generateBundle();
    const { deriveKekFromPassword } = await import("./crypto");
    const kek = await deriveKekFromPassword("correct horse battery staple", salt);
    const response = {
      user_id: "alice-id",
      session_token: "mismatch-session",
      bundle_version: 2,
      bundle_revision_generation: BUNDLE_GENERATION,
      kdf_salt: b64uEncode(salt),
      enc_key_bundle: encryptBundle(bundle, kek),
    };
    const apiFetch = vi.fn(async (path: string) => {
      if (path === "/api/users/me/key-record") return {
        user_id: "alice-id",
        auth_pubkey: b64uEncode(authPublicKey(generateBundle())),
        identity_pubkey: b64uEncode(identityPublicKey(bundle)),
        key_generation: 0,
        key_record_signature: "",
      };
      if (path === "/api/auth/logout") return { ok: true };
      throw new Error(`unexpected API call: ${path}`);
    });
    await expect(unlockLoginBundle(response, "alice", "correct horse battery staple", "", apiFetch, memoryStorage(), testLockManager())).rejects.toThrow(/do not match/);
    expect(apiFetch).toHaveBeenCalledWith("/api/auth/logout", { method: "POST" }, "mismatch-session");
  });
});
