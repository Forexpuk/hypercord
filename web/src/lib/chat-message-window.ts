import { mergeOrderedChatMessages } from "./chat-message-order";

export const MAX_CHAT_MESSAGES_PER_CHANNEL = 500;
export const MAX_RETAINED_CHAT_MESSAGES = 2000;

export interface WindowedChatMessage {
  channel_id: string;
  message_id: string;
  seq: number;
  created_at: number;
}

export type ChatHistoryDirection = "older" | "newer" | "latest";

export interface ChatHistoryWindowResult<T> {
  messages: T[];
  trimmedOlder: boolean;
  trimmedNewer: boolean;
}

function takeLast<T>(items: readonly T[], count: number): T[] {
  return count > 0 ? items.slice(-count) : [];
}

function compareWindowMessages(
  left: WindowedChatMessage,
  right: WindowedChatMessage,
): number {
  const leftSeq = left.seq > 0 ? left.seq : Number.MAX_SAFE_INTEGER;
  const rightSeq = right.seq > 0 ? right.seq : Number.MAX_SAFE_INTEGER;
  return leftSeq - rightSeq || left.created_at - right.created_at;
}

function retainBoundedMessages<T extends WindowedChatMessage>(
  messages: readonly T[],
  activeChannelId: string,
  activeMessages: readonly T[],
  perChannelLimit: number,
  totalLimit: number,
): T[] {
  const byChannel = new Map<string, T[]>();
  for (const message of messages) {
    if (message.channel_id === activeChannelId) continue;
    const channelMessages = byChannel.get(message.channel_id) || [];
    channelMessages.push(message);
    byChannel.set(message.channel_id, channelMessages);
  }

  const inactiveMessages = [...byChannel.values()].flatMap((channelMessages) =>
    channelMessages.slice(-perChannelLimit),
  );
  inactiveMessages.sort(compareWindowMessages);
  const inactiveBudget = Math.max(0, totalLimit - activeMessages.length);
  const retainedInactive = takeLast(inactiveMessages, inactiveBudget);
  return mergeOrderedChatMessages(activeMessages, retainedInactive);
}

export function boundChatMessageCache<T extends WindowedChatMessage>(
  messages: readonly T[],
  activeChannelId: string,
  perChannelLimit = MAX_CHAT_MESSAGES_PER_CHANNEL,
  totalLimit = MAX_RETAINED_CHAT_MESSAGES,
): T[] {
  const activeMessages = messages
    .filter((message) => message.channel_id === activeChannelId)
    .slice(-Math.min(perChannelLimit, totalLimit));
  return retainBoundedMessages(
    messages,
    activeChannelId,
    activeMessages,
    perChannelLimit,
    totalLimit,
  );
}

export function mergeChatHistoryWindow<T extends WindowedChatMessage>(
  current: readonly T[],
  incoming: readonly T[],
  channelId: string,
  direction: ChatHistoryDirection,
  perChannelLimit = MAX_CHAT_MESSAGES_PER_CHANNEL,
  totalLimit = MAX_RETAINED_CHAT_MESSAGES,
): ChatHistoryWindowResult<T> {
  const currentChannel = current.filter(
    (message) => message.channel_id === channelId,
  );
  const incomingChannel = incoming.filter(
    (message) => message.channel_id === channelId,
  );
  const merged = mergeOrderedChatMessages(currentChannel, incomingChannel);
  const pending = merged.filter((message) => message.seq <= 0);
  const confirmed = merged.filter((message) => message.seq > 0);
  const pendingToKeep = pending.slice(-perChannelLimit);
  const confirmedBudget = Math.max(0, perChannelLimit - pendingToKeep.length);
  const trimmedOlder = confirmed.length > confirmedBudget && direction !== "older";
  const trimmedNewer = confirmed.length > confirmedBudget && direction === "older";
  const retainedConfirmed =
    confirmed.length <= confirmedBudget
      ? confirmed
      : direction === "older"
        ? confirmed.slice(0, confirmedBudget)
        : takeLast(confirmed, confirmedBudget);
  const activeMessages = mergeOrderedChatMessages(
    retainedConfirmed,
    pendingToKeep,
  );
  const messages = retainBoundedMessages(
    current.filter((message) => message.channel_id !== channelId),
    channelId,
    activeMessages,
    perChannelLimit,
    totalLimit,
  );
  return { messages, trimmedOlder, trimmedNewer };
}


/** An explicit jump must discard a disjoint old window rather than manufacture
 * adjacency between the old and newest pages. Pending local sends survive. */
export function replaceLatestChatHistoryWindow<T extends WindowedChatMessage>(
  current: readonly T[], incoming: readonly T[], channelId: string,
  perChannelLimit = MAX_CHAT_MESSAGES_PER_CHANNEL,
  totalLimit = MAX_RETAINED_CHAT_MESSAGES,
): ChatHistoryWindowResult<T> {
  const retained = current.filter(message => message.channel_id !== channelId || message.seq <= 0);
  return mergeChatHistoryWindow(retained, incoming, channelId, "latest", perChannelLimit, totalLimit);
}
