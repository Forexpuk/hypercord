import { describe, expect, it, vi } from "vitest";
import type { UserKeyBundle } from "./crypto";
import {
  mergeRoomKeyDelta,
  persistBundleWithCAS,
  shouldInstallBundleRevision,
  shouldReconcileBundleWriteError,
} from "./bundle-cas";

function bundle(roomKeys: Record<string, string> = {}, mlkemSeed?: string): UserKeyBundle {
  return {
    v: 2,
    auth_seed: "auth-seed",
    identity_seed: "identity-seed",
    ...(mlkemSeed ? { mlkem_seed: mlkemSeed } : {}),
    room_keys: roomKeys,
  };
}

describe("encrypted bundle CAS reconciliation", () => {
  it("rebases only newly accepted room keys onto the latest bundle and preserves a concurrently enrolled ML-KEM seed", () => {
    const base = bundle({ "1": "epoch-one" });
    const candidate = bundle({ "1": "epoch-one", "2": "epoch-two" });
    const latest = bundle({ "1": "epoch-one", "3": "epoch-three" }, "new-mlkem-seed");

    const result = mergeRoomKeyDelta(base, candidate, latest);

    expect(result.changed).toBe(true);
    expect(result.bundle).toEqual(bundle({
      "1": "epoch-one",
      "2": "epoch-two",
      "3": "epoch-three",
    }, "new-mlkem-seed"));
  });

  it("does not rewrite a room key that another session already committed identically", () => {
    const base = bundle({ "1": "epoch-one" });
    const candidate = bundle({ "1": "epoch-one", "2": "epoch-two" });
    const latest = bundle({ "1": "epoch-one", "2": "epoch-two", "3": "epoch-three" });

    const result = mergeRoomKeyDelta(base, candidate, latest);

    expect(result.changed).toBe(false);
    expect(result.bundle).toBe(latest);
  });

  it("rejects conflicting room-key material and account-key changes", () => {
    const base = bundle({ "1": "epoch-one" });
    expect(() => mergeRoomKeyDelta(base, bundle({ "1": "epoch-one", "2": "ours" }), bundle({ "1": "epoch-one", "2": "theirs" })))
      .toThrow(/Conflicting room-key material/);
    expect(() => mergeRoomKeyDelta(base, { ...base, mlkem_seed: "unexpected-seed" }, base))
      .toThrow(/cannot modify account key material/);
    expect(() => mergeRoomKeyDelta(base, bundle(), base)).toThrow(/cannot remove or replace existing epoch/);
    const invalidEpochBundle = { ...base, room_keys: JSON.parse('{"1":"epoch-one","__proto__":"not-a-key"}') } as UserKeyBundle;
    expect(() => mergeRoomKeyDelta(base, invalidEpochBundle, base)).toThrow(/Invalid room-key epoch/);
  });

  it("recovers a committed write when the HTTP response is lost without issuing a duplicate write", async () => {
    const base = bundle({ "1": "epoch-one" });
    const candidate = bundle({ "1": "epoch-one", "2": "epoch-two" });
    const initial = { bundle: base, revision: 1 };
    const committed = { bundle: candidate, revision: 2 };
    const save = vi.fn(async () => {
      throw new TypeError("network connection closed after commit");
    });
    const readLatest = vi.fn()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(committed);

    const result = await persistBundleWithCAS({
      baseBundle: base,
      candidateBundle: candidate,
      baseRevision: 1,
      save,
      readLatest,
    });

    expect(result).toEqual(committed);
    expect(save).toHaveBeenCalledTimes(1);
    expect(readLatest).toHaveBeenCalledTimes(2);
  });

  it("retries an ambiguous pre-commit failure against the latest revision", async () => {
    const base = bundle({ "1": "epoch-one" });
    const candidate = bundle({ "1": "epoch-one", "2": "epoch-two" });
    const saved = { bundle: candidate, revision: 2 };
    const save = vi.fn()
      .mockRejectedValueOnce(new TypeError("connection lost before commit"))
      .mockResolvedValueOnce(2);
    const readLatest = vi.fn().mockResolvedValue({ bundle: base, revision: 1 });

    const result = await persistBundleWithCAS({
      baseBundle: base,
      candidateBundle: candidate,
      baseRevision: 1,
      save,
      readLatest,
    });

    expect(result).toEqual(saved);
    expect(save).toHaveBeenNthCalledWith(1, candidate, 1);
    expect(save).toHaveBeenNthCalledWith(2, candidate, 1);
  });

  it("rebases a 409 and retries once using the authenticated latest revision", async () => {
    const base = bundle({ "1": "epoch-one" });
    const candidate = bundle({ "1": "epoch-one", "2": "epoch-two" });
    const latest = bundle({ "1": "epoch-one", "3": "epoch-three" }, "concurrent-seed");
    const save = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409 }))
      .mockResolvedValueOnce(3);
    const readLatest = vi.fn()
      .mockResolvedValueOnce({ bundle: base, revision: 1 })
      .mockResolvedValueOnce({ bundle: latest, revision: 2 });

    const result = await persistBundleWithCAS({
      baseBundle: base,
      candidateBundle: candidate,
      baseRevision: 1,
      save,
      readLatest,
    });

    expect(result).toEqual({ bundle: bundle({
      "1": "epoch-one",
      "2": "epoch-two",
      "3": "epoch-three",
    }, "concurrent-seed"), revision: 3 });
    expect(save).toHaveBeenNthCalledWith(2, result.bundle, 2);
  });

  it("preserves concurrent room-key writes from two devices with the same starting snapshot", async () => {
    const base = bundle({ "1": "epoch-one" });
    let server = { bundle: base, revision: 1 };
    const writeFromDevice = (candidate: UserKeyBundle) => persistBundleWithCAS({
      baseBundle: base,
      candidateBundle: candidate,
      baseRevision: 1,
      save: async (nextBundle, expectedRevision) => {
        if (expectedRevision !== server.revision) {
          throw Object.assign(new Error("stale device snapshot"), { status: 409 });
        }
        server = { bundle: nextBundle, revision: server.revision + 1 };
        return server.revision;
      },
      readLatest: async () => server,
    });

    const [deviceA, deviceB] = await Promise.all([
      writeFromDevice(bundle({ "1": "epoch-one", "2": "epoch-two" })),
      writeFromDevice(bundle({ "1": "epoch-one", "3": "epoch-three" })),
    ]);

    expect(server).toEqual({
      bundle: bundle({ "1": "epoch-one", "2": "epoch-two", "3": "epoch-three" }),
      revision: 3,
    });
    expect([deviceA.revision, deviceB.revision].sort()).toEqual([2, 3]);
  });

  it("does not reconcile deterministic client errors", async () => {
    const base = bundle();
    const save = vi.fn().mockRejectedValue(Object.assign(new Error("invalid bundle"), { status: 400 }));
    const readLatest = vi.fn().mockResolvedValue({ bundle: base, revision: 1 });

    await expect(persistBundleWithCAS({
      baseBundle: base,
      candidateBundle: bundle({ "1": "epoch-one" }),
      baseRevision: 1,
      save,
      readLatest,
    })).rejects.toThrow("invalid bundle");
    expect(readLatest).toHaveBeenCalledTimes(1);
  });


  it("fails closed before any mutation when the authenticated CAS snapshot is unavailable", async () => {
    const base = bundle({ "1": "epoch-one" });
    const save = vi.fn();
    const readLatest = vi.fn().mockRejectedValue(new Error("server does not advertise authenticated bundle CAS"));

    await expect(persistBundleWithCAS({
      baseBundle: base,
      candidateBundle: bundle({ "1": "epoch-one", "2": "epoch-two" }),
      baseRevision: 1,
      save,
      readLatest,
    })).rejects.toThrow("server does not advertise authenticated bundle CAS");
    expect(save).not.toHaveBeenCalled();
  });

  it("rejects a latest snapshot that removed or replaced a previously committed room key", () => {
    const base = bundle({ "1": "epoch-one", "2": "epoch-two" });
    const candidate = bundle({ "1": "epoch-one", "2": "epoch-two", "3": "epoch-three" });
    expect(() => mergeRoomKeyDelta(base, candidate, bundle({ "1": "changed", "2": "epoch-two" })))
      .toThrow(/latest encrypted bundle removed or replaced existing epoch 1/);
    expect(() => mergeRoomKeyDelta(base, candidate, bundle({ "2": "epoch-two" })))
      .toThrow(/latest encrypted bundle removed or replaced existing epoch 1/);
  });

  it("classifies only conflicts, retryable responses and transport failures as ambiguous", () => {
    expect(shouldReconcileBundleWriteError(Object.assign(new Error("conflict"), { status: 409 }))).toBe(true);
    expect(shouldReconcileBundleWriteError(Object.assign(new Error("unavailable"), { status: 503 }))).toBe(true);
    expect(shouldReconcileBundleWriteError(new TypeError("network error"))).toBe(true);
    expect(shouldReconcileBundleWriteError(Object.assign(new Error("invalid"), { status: 400 }))).toBe(false);
  });

  it("never installs an older or same-revision completion over the current session", () => {
    expect(shouldInstallBundleRevision(3, 2)).toBe(false);
    expect(shouldInstallBundleRevision(3, 3)).toBe(false);
    expect(shouldInstallBundleRevision(2, 3)).toBe(true);
  });
});
