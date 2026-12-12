import { describe, expect, it } from "vitest";
import {
  VOICE_MEDIA_KEY_BYTES,
  canAcceptDynamicVoiceKey,
  type DynamicVoiceKeyAcceptanceInput,
} from "./voice-key-guard";

function makeBaseInput(
  overrides: Partial<DynamicVoiceKeyAcceptanceInput> = {},
): DynamicVoiceKeyAcceptanceInput {
  return {
    channelId: "voice-room-1",
    activeChannelId: "voice-room-1",
    mediaE2EEActive: true,
    expectedCallGeneration: 4,
    currentCallGeneration: 4,
    expectedUserId: "user-1",
    expectedDeviceId: "dev-1",
    currentUserId: "user-1",
    currentDeviceId: "dev-1",
    epoch: 2,
    currentEpoch: 1,
    hasActiveKey: true,
    rawKeyByteLength: VOICE_MEDIA_KEY_BYTES,
    ...overrides,
  };
}

describe("canAcceptDynamicVoiceKey", () => {
  it("accepts a valid 32-byte key on a strictly newer epoch", () => {
    expect(canAcceptDynamicVoiceKey(makeBaseInput())).toEqual({ ok: true });
  });

  it("accepts an equal positive epoch only when no active dynamic key is installed yet", () => {
    expect(
      canAcceptDynamicVoiceKey(
        makeBaseInput({ epoch: 1, currentEpoch: 1, hasActiveKey: false }),
      ),
    ).toEqual({ ok: true });
  });

  it.each([0, 16, 31, 33, 64])(
    "rejects raw key with invalid byte length %d",
    (rawKeyByteLength) => {
      const verdict = canAcceptDynamicVoiceKey(makeBaseInput({ rawKeyByteLength }));
      expect(verdict.ok).toBe(false);
    },
  );

  it("rejects keys when media E2EE is inactive for the call", () => {
    const verdict = canAcceptDynamicVoiceKey(
      makeBaseInput({ mediaE2EEActive: false }),
    );
    expect(verdict.ok).toBe(false);
  });

  it("rejects keys when active voice channel is null or changed", () => {
    expect(
      canAcceptDynamicVoiceKey(makeBaseInput({ activeChannelId: null })).ok,
    ).toBe(false);
    expect(
      canAcceptDynamicVoiceKey(makeBaseInput({ activeChannelId: "other-room" })).ok,
    ).toBe(false);
  });

  it("rejects a pending key from an earlier call generation even in the same room and session", () => {
    const pending = { ...makeBaseInput({ currentEpoch: 0, hasActiveKey: false }), expectedCallGeneration: 4, currentCallGeneration: 6 };
    expect(canAcceptDynamicVoiceKey(pending).ok).toBe(false);
    expect(canAcceptDynamicVoiceKey({ ...pending, currentCallGeneration: 4 }).ok).toBe(true);
  });

  it("rejects keys when session user or device changed while unsealing", () => {
    expect(
      canAcceptDynamicVoiceKey(makeBaseInput({ currentUserId: null })).ok,
    ).toBe(false);
    expect(
      canAcceptDynamicVoiceKey(makeBaseInput({ currentUserId: "user-2" })).ok,
    ).toBe(false);
    expect(
      canAcceptDynamicVoiceKey(makeBaseInput({ currentDeviceId: "dev-other" })).ok,
    ).toBe(false);
  });

  it("rejects stale, duplicate-with-active-key, and non-positive or non-integer epochs", () => {
    expect(
      canAcceptDynamicVoiceKey(makeBaseInput({ epoch: 1, currentEpoch: 2 })).ok,
    ).toBe(false);
    expect(
      canAcceptDynamicVoiceKey(
        makeBaseInput({ epoch: 2, currentEpoch: 2, hasActiveKey: true }),
      ).ok,
    ).toBe(false);
    expect(canAcceptDynamicVoiceKey(makeBaseInput({ epoch: 0 })).ok).toBe(false);
    expect(canAcceptDynamicVoiceKey(makeBaseInput({ epoch: -5 })).ok).toBe(false);
    expect(canAcceptDynamicVoiceKey(makeBaseInput({ epoch: Number.NaN })).ok).toBe(
      false,
    );
    expect(canAcceptDynamicVoiceKey(makeBaseInput({ epoch: 1.5 })).ok).toBe(false);
  });
});
