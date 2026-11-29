import { describe, expect, it } from "vitest";

import { getChatMessageContent } from "./chat-message-content";

describe("getChatMessageContent", () => {
  it("parses call history while retaining empty-field defaults", () => {
    expect(getChatMessageContent({ text: "📞CALL:::peer-1:::02:15" })).toEqual({
      kind: "call",
      peerId: "peer-1",
      duration: "02:15",
    });
    expect(getChatMessageContent({ text: "📞CALL:::" })).toEqual({
      kind: "call",
      peerId: "",
      duration: "00:00",
    });
  });

  it("parses todo entries and completed item indexes", () => {
    expect(
      getChatMessageContent({
        text: "📋TODO:::Release:::Write tests|||Ship",
        todo_checks: [
          { item_idx: 0, done: true },
          { item_idx: 1, done: false },
          { item_idx: 0, done: true },
        ],
      }),
    ).toEqual({
      kind: "todo",
      title: "Release",
      items: ["Write tests", "Ship"],
      doneItemIndexes: new Set([0]),
    });
  });

  it("keeps ordinary and malformed marker messages as Markdown", () => {
    expect(getChatMessageContent({ text: "hello **world**" })).toEqual({
      kind: "markdown",
      text: "hello **world**",
    });
    expect(getChatMessageContent({ text: "📋TODO:::Only a title" })).toEqual({
      kind: "todo",
      title: "Only a title",
      items: [],
      doneItemIndexes: new Set(),
    });
  });
});
