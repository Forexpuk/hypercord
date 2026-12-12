import { describe, expect, it } from "vitest";

import {
  boundChatMessageCache,
  mergeChatHistoryWindow,
  replaceLatestChatHistoryWindow,
} from "./chat-message-window";

interface Message {
  channel_id: string;
  message_id: string;
  seq: number;
  created_at: number;
}

const message = (channel: string, seq: number): Message => ({
  channel_id: channel,
  message_id: `${channel}-${seq}`,
  seq,
  created_at: seq,
});

describe("bounded chat message windows", () => {
  it("keeps the older edge while paging backward and returns to newer pages", () => {
    const current = Array.from({ length: 5 }, (_, i) =>
      message("general", i + 6),
    );
    const older = [message("general", 4), message("general", 5)];
    const previousWindow = mergeChatHistoryWindow(
      current,
      older,
      "general",
      "older",
      5,
      20,
    );

    expect(previousWindow.messages.map((item) => item.seq)).toEqual([
      4, 5, 6, 7, 8,
    ]);
    expect(previousWindow.trimmedNewer).toBe(true);
    expect(previousWindow.trimmedOlder).toBe(false);

    const nextWindow = mergeChatHistoryWindow(
      previousWindow.messages,
      [message("general", 9), message("general", 10)],
      "general",
      "newer",
      5,
      20,
    );
    expect(nextWindow.messages.map((item) => item.seq)).toEqual([
      6, 7, 8, 9, 10,
    ]);
    expect(nextWindow.trimmedOlder).toBe(true);
    expect(nextWindow.trimmedNewer).toBe(false);
  });

  it("bounds each channel and the global cache while prioritizing the active channel", () => {
    const messages = [
      ...Array.from({ length: 4 }, (_, i) => message("active", i + 1)),
      ...[5, 7, 9, 11].map((seq) => message("other", seq)),
      ...[6, 8, 10, 12].map((seq) => message("older", seq)),
    ];

    const bounded = boundChatMessageCache(messages, "active", 3, 5);
    expect(bounded).toHaveLength(5);
    expect(bounded.filter((item) => item.channel_id === "active").map((m) => m.seq))
      .toEqual([2, 3, 4]);
    expect(bounded.map((item) => item.seq)).toEqual([2, 3, 4, 11, 12]);
  });

  it("retains pending messages while trimming confirmed history", () => {
    const pending = { ...message("general", 0), message_id: "pending" };
    const result = mergeChatHistoryWindow(
      [message("general", 1), message("general", 2), pending],
      [message("general", 3)],
      "general",
      "older",
      3,
      10,
    );

    expect(result.messages.map((item) => item.message_id)).toEqual([
      "general-1",
      "general-2",
      "pending",
    ]);
    expect(result.trimmedNewer).toBe(true);
  });
});

describe("explicit newest history window", () => {
  it("replaces a disjoint window, preserves pending sends and unrelated channels", () => {
    const current = [message("general", 1), message("general", 2), message("general", 50),
      message("other", 61), { ...message("general", 0), message_id: "pending" }];
    const latest = [message("general", 51), message("general", 52)];
    const result = replaceLatestChatHistoryWindow(current, latest, "general");
    expect(result.messages.filter(m => m.channel_id === "general").map(m => m.message_id))
      .toEqual(["general-51", "general-52", "pending"]);
    expect(result.messages.some(m => m.message_id === "other-61")).toBe(true);
    expect(result.trimmedNewer).toBe(false);
  });
  it("does not resurrect rows missing in an authoritative newest page", () => {
    const current = [message("general", 50), message("general", 51), message("general", 52), message("general", 55)];
    const result = replaceLatestChatHistoryWindow(current, [message("general", 50), message("general", 52)], "general");
    expect(result.messages.map(m => m.seq)).toEqual([50, 52]);
    expect(replaceLatestChatHistoryWindow(current, [], "general").messages).toEqual([]);
  });
  it("leaves a pending-only bounded window unchanged when no slot remains for confirmed history", () => {
    const current = Array.from({ length: 500 }, (_, i) => ({
      ...message("general", 0),
      message_id: "pending-" + i,
    }));
    const newest = message("general", 501);
    const result = replaceLatestChatHistoryWindow(current, [newest], "general");

    expect(result.messages).toEqual(current);
    expect(result.messages.some(item => item.message_id === newest.message_id)).toBe(false);
    expect(result.messages.every(item => item.seq <= 0)).toBe(true);
  });
});
