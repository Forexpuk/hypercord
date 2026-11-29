"use client";

import { memo } from "react";

import { groupChatReactions } from "@/lib/chat-reactions";
import type { Reaction } from "@/lib/chat-types";

interface ChatMessageReactionsProps {
  messageId: string;
  reactions?: Reaction[];
  currentUserId: string;
  onToggle: (messageId: string, emoji: string) => void;
}

export const ChatMessageReactions = memo(function ChatMessageReactions({
  messageId,
  reactions,
  currentUserId,
  onToggle,
}: ChatMessageReactionsProps) {
  const groups = groupChatReactions(reactions, currentUserId);
  if (groups.length === 0) return null;

  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {groups.map((group) => (
        <button
          key={group.emoji}
          data-testid="reaction-pill"
          onClick={() => onToggle(messageId, group.emoji)}
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition ${
            group.mine
              ? "border-indigo-500 bg-indigo-500/20 text-indigo-200"
              : "border-zinc-700 bg-[#2b2d31] text-zinc-300 hover:border-zinc-500"
          }`}
        >
          <span>{group.emoji}</span>
          <span className="text-[11px]">{group.count}</span>
        </button>
      ))}
    </div>
  );
});
