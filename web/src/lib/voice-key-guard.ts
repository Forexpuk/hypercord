export const VOICE_MEDIA_KEY_BYTES = 32;

/** Allocation only: an authenticated server roster supplies the highest
 * admitted room epoch, not a key or permission to accept a stale key.
 * Retain the legacy clock floor for interoperability with older clients.
 */
export function nextVoiceMediaKeyEpoch(localEpoch: number, roomEpochFloor: number, nowMs: number): number | null {
  if (!Number.isSafeInteger(localEpoch) || localEpoch < 0 ||
      !Number.isSafeInteger(roomEpochFloor) || roomEpochFloor < 0 ||
      !Number.isFinite(nowMs)) return null;
  const epoch = Math.max(localEpoch + 1, roomEpochFloor + 1, Math.floor(nowMs / 1000));
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : null;
}

export interface DynamicVoiceKeyAcceptanceInput {
  channelId: string;
  activeChannelId: string | null;
  mediaE2EEActive: boolean;
  expectedCallGeneration: number;
  currentCallGeneration: number;
  expectedUserId: string;
  expectedDeviceId: string;
  currentUserId: string | null;
  currentDeviceId: string | null;
  epoch: number;
  currentEpoch: number;
  hasActiveKey: boolean;
  rawKeyByteLength: number;
}

export type DynamicVoiceKeyAcceptanceVerdict =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * Validates that a candidate dynamic voice media key matches the active call,
 * enabled media E2EE mode, call generation, live user/device session, monotonic epoch policy,
 * and exact 32-byte key length before any local epoch or worker key state advances.
 */
export function canAcceptDynamicVoiceKey(
  input: DynamicVoiceKeyAcceptanceInput,
): DynamicVoiceKeyAcceptanceVerdict {
  if (input.expectedCallGeneration !== input.currentCallGeneration) {
    return { ok: false, reason: "call generation changed before key acceptance" };
  }
  if (!input.mediaE2EEActive) {
    return { ok: false, reason: "media E2EE is not active for this call" };
  }
  if (!input.channelId || !input.activeChannelId || input.channelId !== input.activeChannelId) {
    return { ok: false, reason: "voice channel changed before key acceptance" };
  }
  if (
    !input.expectedUserId ||
    !input.expectedDeviceId ||
    input.currentUserId !== input.expectedUserId ||
    input.currentDeviceId !== input.expectedDeviceId
  ) {
    return { ok: false, reason: "session or device changed before key acceptance" };
  }
  if (!Number.isSafeInteger(input.epoch) || input.epoch <= 0) {
    return { ok: false, reason: "invalid voice media key epoch" };
  }
  if (input.rawKeyByteLength !== VOICE_MEDIA_KEY_BYTES) {
    return { ok: false, reason: "invalid raw voice media key byte length" };
  }
  if (input.epoch < input.currentEpoch) {
    return { ok: false, reason: "stale voice media key epoch" };
  }
  if (input.epoch === input.currentEpoch && input.hasActiveKey) {
    return { ok: false, reason: "duplicate voice media key epoch with active key" };
  }
  return { ok: true };
}
