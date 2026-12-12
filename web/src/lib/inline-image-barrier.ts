export interface InlineImageSessionIdentity {
  userId: string;
  deviceId: string;
  generation: number;
}

export interface InlineImageCurrentState {
  userId: string | null;
  deviceId: string | null;
  generation: number;
  blobId: string;
  allFilesDeleted: boolean;
  deletedBlobIds?: ReadonlySet<string>;
}

/**
 * Validates that an asynchronously decrypted inline image result still belongs to
 * the originating active user, active device, and generation barrier, and that the
 * blob was not deleted before publication.
 */
export function isInlineImageResultAuthorized(
  captured: InlineImageSessionIdentity,
  current: InlineImageCurrentState,
): boolean {
  if (!captured.userId || !captured.deviceId) return false;
  if (captured.generation !== current.generation) return false;
  if (current.userId !== captured.userId || current.deviceId !== captured.deviceId) {
    return false;
  }
  if (!current.blobId || current.allFilesDeleted) return false;
  if (current.deletedBlobIds?.has(current.blobId)) return false;
  return true;
}

/**
 * Commits a newly created object URL for blobId, or revokes it immediately if an
 * entry for blobId already exists in prev.
 */
export function commitInlineImageUrl(
  prev: Record<string, string>,
  blobId: string,
  url: string,
  revoke: (url: string) => void,
): Record<string, string> {
  if (prev[blobId]) {
    try {
      revoke(url);
    } catch {}
    return prev;
  }
  return { ...prev, [blobId]: url };
}
