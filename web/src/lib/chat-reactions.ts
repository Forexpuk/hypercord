import type { Reaction } from "./chat-types";

export interface ReactionGroup {
  emoji: string;
  count: number;
  mine: boolean;
}

export function groupChatReactions(
  reactions: readonly Reaction[] | undefined,
  currentUserId: string,
): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  for (const reaction of reactions || []) {
    const group = groups.get(reaction.emoji) || {
      emoji: reaction.emoji,
      count: 0,
      mine: false,
    };
    group.count += 1;
    if (reaction.user_id === currentUserId) group.mine = true;
    groups.set(reaction.emoji, group);
  }
  return Array.from(groups.values());
}
