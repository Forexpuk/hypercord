"use client";

import { memo } from "react";
import { Phone } from "lucide-react";

import { MarkdownMessage } from "@/components/MarkdownMessage";
import { getChatMessageContent } from "@/lib/chat-message-content";
import type { ChatMessage } from "@/lib/chat-types";

interface ChatMessageBodyProps {
  message: Pick<ChatMessage, "message_id" | "text" | "todo_checks">;
  sessionToken: string;
  callPeerName?: string;
  onTodoToggle: (messageId: string, itemIndex: number, done: boolean) => void;
}

export const ChatMessageBody = memo(function ChatMessageBody({
  message,
  sessionToken,
  callPeerName,
  onTodoToggle,
}: ChatMessageBodyProps) {
  const content = getChatMessageContent(message);

  if (content.kind === "call") {
    return (
      <div data-testid="call-history-card" className="mt-1 inline-flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-950/20 px-3 py-1.5 text-xs text-emerald-300">
        <Phone className="h-3.5 w-3.5" />
        <span>Звонок с <strong>{callPeerName || content.peerId}</strong> • длительность <strong>{content.duration}</strong></span>
      </div>
    );
  }

  if (content.kind === "todo") {
    return (
      <div data-testid="todo-card" className="mt-1 max-w-md rounded-xl border border-zinc-700 bg-[#2b2d31] p-3">
        <div className="mb-2 flex items-center justify-between text-xs font-bold text-indigo-300">
          <span>📋 {content.title}</span>
          <span className="text-zinc-400">{content.doneItemIndexes.size}/{content.items.length}</span>
        </div>
        <div className="space-y-1.5">
          {content.items.map((item, index) => {
            const checked = content.doneItemIndexes.has(index);
            return (
              <label key={index} className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  data-testid={`todo-item-${index}`}
                  type="checkbox"
                  checked={checked}
                  onChange={(event) =>
                    onTodoToggle(message.message_id, index, event.target.checked)
                  }
                  className="h-4 w-4 rounded border-zinc-600 bg-zinc-800 text-indigo-500"
                />
                <span className={checked ? "line-through text-zinc-500" : "text-zinc-200"}>{item}</span>
              </label>
            );
          })}
        </div>
      </div>
    );
  }

  return <MarkdownMessage text={content.text} token={sessionToken} />;
});
