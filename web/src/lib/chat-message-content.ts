import type { ChatMessage } from "./chat-types";

type MessageContentInput = Pick<ChatMessage, "text" | "todo_checks">;

export type ChatMessageContent =
  | { kind: "call"; peerId: string; duration: string }
  | { kind: "todo"; title: string; items: string[]; doneItemIndexes: Set<number> }
  | { kind: "markdown"; text: string };

export function getChatMessageContent(message: MessageContentInput): ChatMessageContent {
  if (message.text.startsWith("📞CALL:::")) {
    const [, peerId = "", duration = "00:00"] = message.text.split(":::");
    return { kind: "call", peerId, duration };
  }

  if (message.text.startsWith("📋TODO:::")) {
    const [, title = "Список задач", rawItems = ""] = message.text.split(":::");
    return {
      kind: "todo",
      title,
      items: rawItems.split("|||").filter(Boolean),
      doneItemIndexes: new Set(
        (message.todo_checks || []).filter((check) => check.done).map((check) => check.item_idx),
      ),
    };
  }

  return { kind: "markdown", text: message.text };
}
