import { describe, expect, it, vi } from "vitest";
import {
  commitInlineImageUrl,
  isInlineImageResultAuthorized,
  type InlineImageCurrentState,
  type InlineImageSessionIdentity,
} from "./inline-image-barrier";

function makeCaptured(
  overrides: Partial<InlineImageSessionIdentity> = {},
): InlineImageSessionIdentity {
  return {
    userId: "user-1",
    deviceId: "dev-1",
    generation: 2,
    ...overrides,
  };
}

function makeCurrent(
  overrides: Partial<InlineImageCurrentState> = {},
): InlineImageCurrentState {
  return {
    userId: "user-1",
    deviceId: "dev-1",
    generation: 2,
    blobId: "blob-1",
    allFilesDeleted: false,
    deletedBlobIds: new Set<string>(),
    ...overrides,
  };
}

describe("inline image session & generation barrier", () => {
  it("authorizes result matching active user, device, generation, and undeleted blob", () => {
    expect(isInlineImageResultAuthorized(makeCaptured(), makeCurrent())).toBe(true);
  });

  it("rejects stale generation after revokeInlineImages barrier", () => {
    expect(
      isInlineImageResultAuthorized(
        makeCaptured({ generation: 2 }),
        makeCurrent({ generation: 3 }),
      ),
    ).toBe(false);
  });

  it("rejects logout or switched user/device session", () => {
    expect(
      isInlineImageResultAuthorized(
        makeCaptured(),
        makeCurrent({ userId: null, deviceId: null }),
      ),
    ).toBe(false);
    expect(
      isInlineImageResultAuthorized(
        makeCaptured(),
        makeCurrent({ userId: "user-2" }),
      ),
    ).toBe(false);
    expect(
      isInlineImageResultAuthorized(
        makeCaptured(),
        makeCurrent({ deviceId: "dev-2" }),
      ),
    ).toBe(false);
    expect(
      isInlineImageResultAuthorized(
        makeCaptured({ userId: "" }),
        makeCurrent(),
      ),
    ).toBe(false);
  });

  it("rejects blobs deleted before commit", () => {
    expect(
      isInlineImageResultAuthorized(
        makeCaptured(),
        makeCurrent({ allFilesDeleted: true }),
      ),
    ).toBe(false);
    expect(
      isInlineImageResultAuthorized(
        makeCaptured(),
        makeCurrent({ deletedBlobIds: new Set(["blob-1"]) }),
      ),
    ).toBe(false);
  });

  it("commits new URL and immediately revokes duplicate URL for existing blob", () => {
    const revoke = vi.fn();
    const firstState = commitInlineImageUrl({}, "blob-1", "blob:first", revoke);
    expect(firstState).toEqual({ "blob-1": "blob:first" });
    expect(revoke).not.toHaveBeenCalled();

    const secondState = commitInlineImageUrl(firstState, "blob-1", "blob:duplicate", revoke);
    expect(secondState).toBe(firstState);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:duplicate");
  });
});
