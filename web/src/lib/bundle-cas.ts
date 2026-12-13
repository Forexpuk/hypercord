import type { UserKeyBundle } from "./crypto";

export interface BundleCASnapshot {
  bundle: UserKeyBundle;
  revision: number;
}

export interface PersistBundleCASOptions {
  baseBundle: UserKeyBundle;
  candidateBundle: UserKeyBundle;
  baseRevision: number;
  save: (bundle: UserKeyBundle, expectedRevision: number) => Promise<number>;
  readLatest: () => Promise<BundleCASnapshot>;
  maxAttempts?: number;
}

function errorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("status" in error)) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}

export function shouldReconcileBundleWriteError(error: unknown): boolean {
  const status = errorStatus(error);
  if (status !== undefined) {
    return status === 409 || status === 408 || status === 425 || status === 429 || status >= 500;
  }
  return error instanceof TypeError ||
    (typeof error === "object" && error !== null && "name" in error && (error as { name?: unknown }).name === "AbortError");
}

export function shouldInstallBundleRevision(currentRevision: number, incomingRevision: number): boolean {
  return Number.isSafeInteger(incomingRevision) && incomingRevision > currentRevision;
}

export function mergeRoomKeyDelta(
  base: UserKeyBundle,
  candidate: UserKeyBundle,
  latest: UserKeyBundle,
): { bundle: UserKeyBundle; changed: boolean } {
  if (base.v !== candidate.v || base.auth_seed !== candidate.auth_seed || base.identity_seed !== candidate.identity_seed || base.mlkem_seed !== candidate.mlkem_seed) {
    throw new Error("A room-key update cannot modify account key material or bundle format.");
  }

  for (const [epoch, key] of Object.entries(base.room_keys)) {
    if (!Object.hasOwn(candidate.room_keys, epoch) || candidate.room_keys[epoch] !== key) {
      throw new Error(`A room-key update cannot remove or replace existing epoch ${epoch}.`);
    }
  }

  if (
    latest.v !== base.v ||
    latest.auth_seed !== base.auth_seed ||
    latest.identity_seed !== base.identity_seed ||
    (base.mlkem_seed !== undefined && latest.mlkem_seed !== base.mlkem_seed)
  ) {
    throw new Error("The latest encrypted bundle contains changed account key material; re-authenticate before syncing room keys.");
  }
  for (const [epoch, key] of Object.entries(base.room_keys)) {
    if (!Object.hasOwn(latest.room_keys, epoch) || latest.room_keys[epoch] !== key) {
      throw new Error(`The latest encrypted bundle removed or replaced existing epoch ${epoch}; refusing to overwrite it.`);
    }
  }

  const roomKeys = { ...latest.room_keys };
  let changed = false;
  for (const [epoch, key] of Object.entries(candidate.room_keys)) {
    const numericEpoch = Number(epoch);
    if (!Number.isSafeInteger(numericEpoch) || numericEpoch < 1 || String(numericEpoch) !== epoch) {
      throw new Error(`Invalid room-key epoch ${epoch}; refusing to persist a non-canonical epoch.`);
    }
    if (Object.hasOwn(base.room_keys, epoch)) continue;
    if (Object.hasOwn(roomKeys, epoch)) {
      if (roomKeys[epoch] !== key) {
        throw new Error(`Conflicting room-key material for epoch ${epoch}; refusing to overwrite the server bundle.`);
      }
      continue;
    }
    roomKeys[epoch] = key;
    changed = true;
  }

  return { bundle: changed ? { ...latest, room_keys: roomKeys } : latest, changed };
}

/**
 * Persist an encrypted bundle with bounded CAS reconciliation. A 409 or an
 * ambiguous transport/server failure is reconciled against an authenticated
 * latest snapshot. If the first write committed but its response was lost,
 * the snapshot proves that the requested room-key delta is already present.
 */
export async function persistBundleWithCAS({
  baseBundle,
  candidateBundle,
  baseRevision,
  save,
  readLatest,
  maxAttempts = 3,
}: PersistBundleCASOptions): Promise<BundleCASnapshot> {
  if (!Number.isSafeInteger(baseRevision) || baseRevision < 1) {
    throw new Error("Invalid encrypted bundle revision for compare-and-set.");
  }
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
    throw new Error("Invalid encrypted bundle CAS retry limit.");
  }

  // Verify the authenticated CAS capability and current snapshot before the
  // first mutation. An older server image may ignore unknown JSON fields; the
  // authenticated endpoint is deliberately absent there, so no write is sent.
  const initialLatest = await readLatest();
  if (!Number.isSafeInteger(initialLatest.revision) || initialLatest.revision < baseRevision) {
    throw new Error("Server returned a stale encrypted bundle snapshot before CAS write.");
  }
  const initialMerge = mergeRoomKeyDelta(baseBundle, candidateBundle, initialLatest.bundle);
  if (!initialMerge.changed) return initialLatest;

  let candidate = initialMerge.bundle;
  let expectedRevision = initialLatest.revision;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const revision = await save(candidate, expectedRevision);
      if (!Number.isSafeInteger(revision) || revision <= expectedRevision) {
        throw new Error("Server returned a non-advancing encrypted bundle revision.");
      }
      return { bundle: candidate, revision };
    } catch (error) {
      if (!shouldReconcileBundleWriteError(error)) throw error;
      lastError = error;
      const latest = await readLatest();
      if (!Number.isSafeInteger(latest.revision) || latest.revision < expectedRevision) {
        throw new Error("Server returned a stale encrypted bundle snapshot during CAS reconciliation.");
      }
      const merged = mergeRoomKeyDelta(baseBundle, candidate, latest.bundle);
      if (!merged.changed) return latest;
      candidate = merged.bundle;
      expectedRevision = latest.revision;
    }
  }

  throw lastError instanceof Error ? lastError : new Error("Encrypted bundle CAS reconciliation exhausted its retry limit.");
}
