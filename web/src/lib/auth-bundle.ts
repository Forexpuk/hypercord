import {
  authPublicKey,
  b64uDecode,
  b64uEncode,
  decryptBundle,
  decryptLegacyLoginBundle,
  deriveKekFromPassword,
  encryptBundle,
  identityPublicKey,
  randomBytes,
  signAccountKeyRecord,
  verifyAccountKeyRecord,
  type UserKeyBundle,
} from "./crypto";
import { generateMLKEM1024Keypair } from "./pqc-crypto";
import { pinVerifiedAccountKeyRecord, type AccountKeyPinLockManager } from "./account-key-records";

export type AuthApiFetch = (
  path: string,
  opts?: RequestInit,
  token?: string,
) => Promise<Record<string, unknown>>;

async function ensureAccountKeyRecord(
  userId: string,
  sessionToken: string,
  bundle: UserKeyBundle,
  apiFetch: AuthApiFetch,
  trustStorage?: Storage,
  trustLockManager?: AccountKeyPinLockManager,
): Promise<void> {
  if (!userId || !sessionToken) throw new Error("Authenticated account identity is missing; refusing E2EE key setup.");
  let state = await apiFetch("/api/users/me/key-record", {}, sessionToken);
  if (state.user_id !== userId) throw new Error("Server returned an account key record for a different account.");

  const authPub = authPublicKey(bundle);
  const identityPub = identityPublicKey(bundle);
  const authPubB64 = b64uEncode(authPub);
  const identityPubB64 = b64uEncode(identityPub);
  if (state.auth_pubkey !== authPubB64 || state.identity_pubkey !== identityPubB64) {
    throw new Error("Stored account public keys do not match the locally unlocked private-key bundle.");
  }

  let pqcPub: Uint8Array | undefined;
  if (typeof state.pqc_kem_pubkey === "string" && state.pqc_kem_pubkey) {
    pqcPub = b64uDecode(state.pqc_kem_pubkey);
    if (pqcPub.length !== 1568 || !bundle.mlkem_seed) {
      throw new Error("Server has a registered ML-KEM key but the matching private seed is unavailable.");
    }
    const derived = generateMLKEM1024Keypair(b64uDecode(bundle.mlkem_seed));
    if (b64uEncode(derived.publicKey) !== state.pqc_kem_pubkey) {
      throw new Error("Registered ML-KEM public key does not match the locally unlocked private seed.");
    }
  }

  const generation = pqcPub ? 2 : 1;
  let signature = typeof state.key_record_signature === "string" ? state.key_record_signature : "";
  let storedGeneration = Number(state.key_generation || 0);
  if (storedGeneration === 0 || (storedGeneration === 1 && generation === 2)) {
    signature = signAccountKeyRecord(bundle, userId, generation, identityPub, pqcPub);
    await apiFetch("/api/users/me/key-record", {
      method: "PUT",
      body: JSON.stringify({ key_generation: generation, key_record_signature: signature }),
    }, sessionToken);
    state = await apiFetch("/api/users/me/key-record", {}, sessionToken);
    storedGeneration = Number(state.key_generation || 0);
    signature = typeof state.key_record_signature === "string" ? state.key_record_signature : "";
  }
  if (state.user_id !== userId || state.auth_pubkey !== authPubB64 || state.identity_pubkey !== identityPubB64 ||
      state.pqc_kem_pubkey !== (pqcPub ? b64uEncode(pqcPub) : undefined) ||
      storedGeneration !== generation || !signature ||
      !verifyAccountKeyRecord(userId, generation, identityPub, pqcPub, signature, authPub)) {
    throw new Error("Server account key record is missing, inconsistent, or has an invalid signature.");
  }
  await pinVerifiedAccountKeyRecord(userId, authPub, identityPub, pqcPub, generation, trustStorage, userId, trustLockManager);
}

function requireBundleRevisionGeneration(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{32}$/.test(value)) {
    throw new Error("Server returned an invalid encrypted bundle restore generation.");
  }
  return value;
}

/** Unlock v2 bundles locally and migrate v1 accounts before exposing a session. */
export async function unlockLoginBundle(
  response: Record<string, unknown>,
  username: string,
  encryptionPassword: string,
  confirmEncryptionPassword: string,
  apiFetch: AuthApiFetch,
  trustStorage?: Storage,
  trustLockManager?: AccountKeyPinLockManager,
): Promise<{ bundle: UserKeyBundle; bundleVersion: number; bundleRevision: number; bundleRevisionGeneration: string; kekB64: string }> {
  const sessionToken = typeof response.session_token === "string" ? response.session_token : "";
  try {
    const bundleVersion = Number(response.bundle_version || 1);
    const sourceBundleRevision = Number(response.bundle_revision ?? 1);
    const sourceBundleRevisionGeneration = requireBundleRevisionGeneration(response.bundle_revision_generation);
    if (!Number.isSafeInteger(sourceBundleRevision) || sourceBundleRevision < 1) {
      throw new Error("Server returned an invalid encrypted bundle revision.");
    }
    if (bundleVersion === 2) {
      const salt = b64uDecode(String(response.kdf_salt || ""));
      const kek = await deriveKekFromPassword(encryptionPassword, salt);
      try {
        const bundle = decryptBundle(String(response.enc_key_bundle || ""), kek);
        await ensureAccountKeyRecord(String(response.user_id || ""), sessionToken, bundle, apiFetch, trustStorage, trustLockManager);
        return { bundle, bundleVersion, bundleRevision: sourceBundleRevision, bundleRevisionGeneration: sourceBundleRevisionGeneration, kekB64: b64uEncode(kek) };
      } finally {
        kek.fill(0);
      }
    }
    if (bundleVersion !== 1) throw new Error("Unsupported encrypted key bundle version.");
    if (encryptionPassword !== confirmEncryptionPassword) {
      throw new Error("For a legacy account migration, repeat the same encryption password in the confirmation field.");
    }

    // Existing accounts are upgraded during the first successful login. The
    // server-held v1 key is used only to decrypt the old bundle in this client;
    // the replacement KEK is derived locally and never sent to the server.
    let bundle = decryptLegacyLoginBundle(
      String(response.enc_key_bundle || ""),
      typeof response.sync_key === "string" ? response.sync_key : undefined,
    );
    const kdfSalt = randomBytes(16);
    const kek = await deriveKekFromPassword(encryptionPassword, kdfSalt);
    try {
      const encryptedBundle = encryptBundle(bundle, kek);
      const kdfSaltB64 = b64uEncode(kdfSalt);
      const migrationBody = {
        enc_key_bundle: encryptedBundle,
        bundle_version: 2,
        kdf_salt: kdfSaltB64,
        expected_bundle_revision: sourceBundleRevision,
        expected_bundle_revision_generation: sourceBundleRevisionGeneration,
      };
      // Probe the authenticated CAS contract before sending any mutation. An
      // older application image may ignore unknown JSON fields and accept a
      // stale write; its missing snapshot capability must fail closed first.
      const initialState = await apiFetch("/api/users/me/bundle", {}, sessionToken);
      if (initialState.bundle_cas_version !== 2) {
        throw new Error("The server does not advertise authenticated bundle CAS; refusing legacy bundle migration.");
      }
      if (initialState.bundle_revision_generation !== sourceBundleRevisionGeneration) {
        throw new Error("The encrypted bundle restore generation changed after login; sign in again before migrating it.");
      }
      if (
        Number(initialState.bundle_version) !== 1 ||
        Number(initialState.bundle_revision) !== sourceBundleRevision ||
        initialState.enc_key_bundle !== response.enc_key_bundle
      ) {
        throw new Error("The encrypted bundle changed after login; sign in again before migrating it.");
      }
      let bundleRevision = sourceBundleRevision + 1;
      try {
        const migrated = await apiFetch("/api/users/me/bundle", {
          method: "PUT",
          body: JSON.stringify(migrationBody),
        }, sessionToken);
        const returnedRevision = Number(migrated?.bundle_revision);
        if (migrated?.bundle_revision_generation !== sourceBundleRevisionGeneration || !Number.isSafeInteger(returnedRevision) || returnedRevision <= sourceBundleRevision) {
          throw new Error("Server returned a non-advancing bundle revision after migration.");
        }
        bundleRevision = returnedRevision;
      } catch (migrationError) {
        // A transport failure can happen after the database commit and another
        // device may already have appended room keys. Reconcile the authenticated
        // snapshot using the same KEK, preserving those later writes rather than
        // requiring byte-for-byte equality with this migration ciphertext.
        const state = await apiFetch("/api/users/me/bundle", {}, sessionToken);
        if (state.bundle_cas_version !== 2 || Number(state.bundle_version) !== 2 || state.kdf_salt !== kdfSaltB64 || state.bundle_revision_generation !== sourceBundleRevisionGeneration) throw migrationError;
        const latestBundle = decryptBundle(String(state.enc_key_bundle || ""), kek);
        if (
          b64uEncode(authPublicKey(latestBundle)) !== b64uEncode(authPublicKey(bundle)) ||
          b64uEncode(identityPublicKey(latestBundle)) !== b64uEncode(identityPublicKey(bundle))
        ) throw migrationError;
        for (const [epoch, roomKey] of Object.entries(bundle.room_keys)) {
          if (!Object.hasOwn(latestBundle.room_keys, epoch) || latestBundle.room_keys[epoch] !== roomKey) {
            throw migrationError;
          }
        }
        const reconciledRevision = Number(state.bundle_revision);
        if (!Number.isSafeInteger(reconciledRevision) || reconciledRevision <= sourceBundleRevision) throw migrationError;
        bundle = latestBundle;
        bundleRevision = reconciledRevision;
      }
      await ensureAccountKeyRecord(String(response.user_id || ""), sessionToken, bundle, apiFetch, trustStorage, trustLockManager);
      return { bundle, bundleVersion: 2, bundleRevision, bundleRevisionGeneration: sourceBundleRevisionGeneration, kekB64: b64uEncode(kek) };
    } finally {
      kek.fill(0);
    }
  } catch (error) {
    if (sessionToken) {
      try {
        await apiFetch("/api/auth/logout", { method: "POST" }, sessionToken);
      } catch {
        // Best-effort cleanup; the login error remains the primary failure.
      }
    }
    throw error;
  }
}
