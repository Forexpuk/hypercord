import { describe, expect, it } from "vitest";

import { groupChatReactions } from "./chat-reactions";

describe("groupChatReactions", () => {
  it("counts each emoji and records whether the current user reacted", () => {
    expect(
      groupChatReactions(
        [
          { user_id: "peer", emoji: "👍" },
          { user_id: "me", emoji: "👍" },
          { user_id: "peer", emoji: "❤️" },
        ],
        "me",
      ),
    ).toEqual([
      { emoji: "👍", count: 2, mine: true },
      { emoji: "❤️", count: 1, mine: false },
    ]);
  });

  it("returns no groups for missing reactions", () => {
    expect(groupChatReactions(undefined, "me")).toEqual([]);
  });
});
