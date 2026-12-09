import { describe, expect, it } from "vitest";

import { getChatMessageContent, formatMessagePreview } from "./chat-message-content";
import { createCoreMessageLookup } from "./localization/core-messages";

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

  it("parses E2EE poll payloads and marker fallback", () => {
    expect(
      getChatMessageContent({
        text: "📊POLL:::Время релиза?:::Сегодня|||Завтра",
        poll: { question: "Время релиза?", options: ["Сегодня", "Завтра"], multi: false },
        poll_votes: [{ option_idx: 0, user_id: "u1" }],
      }),
    ).toEqual({
      kind: "poll",
      question: "Время релиза?",
      options: ["Сегодня", "Завтра"],
      multi: false,
      votes: [{ option_idx: 0, user_id: "u1" }],
    });

    expect(
      getChatMessageContent({
        text: "📊POLL:::Пицца?:::Да|||Нет",
      }),
    ).toEqual({
      kind: "poll",
      question: "Пицца?",
      options: ["Да", "Нет"],
      multi: false,
      votes: [],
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


describe("localized message previews", () => {
  const en = createCoreMessageLookup("en");
  const ja = createCoreMessageLookup("ja", {ja: {"preview.call": "{duration} · {peer}", "preview.file": "ファイル: {name}"}});
  it("localizes application text but preserves user fields and parser behavior", () => {
    const members = [{user_id: "peer", username: "peer", display_name: "Имя {duration} 日本語"}];
    const call = {text: "📞CALL:::peer:::01:23"};
    expect(formatMessagePreview(call, members, en)).toBe("Call with Имя {duration} 日本語 · 01:23");
    expect(formatMessagePreview(call, members, ja)).toBe("01:23 · Имя {duration} 日本語");
    expect(formatMessagePreview(call, members)).toBe("Звонок с Имя {duration} 日本語 · 01:23");
    expect(formatMessagePreview({text: "📋TODO:::Release {name}:::A|||B"}, [], en)).toBe("Task list: Release {name} (0/2)");
    expect(formatMessagePreview({text: "📊POLL:::日本語 {question}:::A|||B"}, [], ja)).toBe("Poll: 日本語 {question}");
    expect(formatMessagePreview({text: "", file_name: "{name}.txt"}, [], ja)).toBe("ファイル: {name}.txt");
    expect(formatMessagePreview({text: "  Файл: {name}.txt  ", file_name: "{name}.txt"}, [], en)).toBe("Файл: {name}.txt");
    expect(formatMessagePreview({text: "📊POLL:::malformed"}, [], en)).toBe("📊POLL:::malformed");
  });
  it("preserves unknown peer handling and rejects invalid placeholders", () => {
    expect(formatMessagePreview({text: "📞CALL:::12345678-1234-1234-1234-123456789abc:::00:02"}, [], en)).toBe("Call with a member · 00:02");
    expect(formatMessagePreview({text: "📞CALL:::"}, [], en)).toBe("Call with a participant · 00:00");
    const bad = createCoreMessageLookup("ja", {ja: {"preview.file": "{wrong}"}});
    expect(formatMessagePreview({text: "", file_name: "x"}, [], bad)).toBe("File: x");
  });
});
