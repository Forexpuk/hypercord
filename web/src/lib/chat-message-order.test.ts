import { describe, expect, it } from "vitest";
import {
  mergeOrderedChatMessages,
  upsertOrderedChatMessage,
} from "./chat-message-order";

type TestMessage = {
  message_id: string;
  seq: number;
  created_at: number;
  text: string;
};

const message = (
  message_id: string,
  seq: number,
  created_at: number,
  text = message_id,
): TestMessage => ({ message_id, seq, created_at, text });

describe("upsertOrderedChatMessage", () => {
  it("inserts by sequence while keeping unconfirmed outbox items last", () => {
    const current = [message("one", 1, 10), message("pending", 0, 30)];

    expect(
      upsertOrderedChatMessage(current, message("two", 2, 20)),
    ).toEqual([
      message("one", 1, 10),
      message("two", 2, 20),
      message("pending", 0, 30),
    ]);
    expect(current).toEqual([message("one", 1, 10), message("pending", 0, 30)]);
  });

  it("replaces a duplicate and moves it when its server sequence arrives", () => {
    const current = [
      message("first", 1, 10),
      message("confirmed-later", 0, 20, "sending"),
      message("last", 3, 30),
    ];

    expect(
      upsertOrderedChatMessage(
        current,
        message("confirmed-later", 2, 20, "sent"),
      ),
    ).toEqual([
      message("first", 1, 10),
      message("confirmed-later", 2, 20, "sent"),
      message("last", 3, 30),
    ]);
  });

  it("keeps stable order for equal sequence and timestamp values", () => {
    const current = [message("first", 1, 10), message("second", 1, 10)];

    expect(
      upsertOrderedChatMessage(current, message("third", 1, 10)),
    ).toEqual([...current, message("third", 1, 10)]);
  });

  it("merges a sorted history page and replaces duplicate pending messages", () => {
    const current = [
      message("one", 1, 10),
      message("pending", 0, 20, "sending"),
      message("five", 5, 50),
    ];
    const incoming = [
      message("two", 2, 20),
      message("pending", 3, 30, "sent"),
      message("four", 4, 40),
    ];

    expect(mergeOrderedChatMessages(current, incoming)).toEqual([
      message("one", 1, 10),
      message("two", 2, 20),
      message("pending", 3, 30, "sent"),
      message("four", 4, 40),
      message("five", 5, 50),
    ]);
    expect(current[1]).toEqual(message("pending", 0, 20, "sending"));
  });
});
