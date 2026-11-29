export interface OrderedChatMessage {
  message_id: string;
  seq: number;
  created_at: number;
}

function compareMessages(a: OrderedChatMessage, b: OrderedChatMessage): number {
  const seqA = a.seq || Number.MAX_SAFE_INTEGER;
  const seqB = b.seq || Number.MAX_SAFE_INTEGER;
  return seqA - seqB || a.created_at - b.created_at;
}

export function upsertOrderedChatMessage<T extends OrderedChatMessage>(
  messages: readonly T[],
  message: T,
): T[] {
  const existingIndex = messages.findIndex(
    (current) => current.message_id === message.message_id,
  );
  if (
    existingIndex >= 0 &&
    compareMessages(messages[existingIndex], message) === 0
  ) {
    const next = messages.slice();
    next[existingIndex] = message;
    return next;
  }

  const next =
    existingIndex < 0
      ? messages.slice()
      : [
          ...messages.slice(0, existingIndex),
          ...messages.slice(existingIndex + 1),
        ];
  let low = 0;
  let high = next.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (compareMessages(next[middle], message) <= 0) low = middle + 1;
    else high = middle;
  }
  next.splice(low, 0, message);
  return next;
}

export function mergeOrderedChatMessages<T extends OrderedChatMessage>(
  current: readonly T[],
  incoming: readonly T[],
): T[] {
  const incomingById = new Map(
    incoming.map((message) => [message.message_id, message]),
  );
  const retained = current.filter(
    (message) => !incomingById.has(message.message_id),
  );
  const merged: T[] = [];
  let currentIndex = 0;
  let incomingIndex = 0;

  while (currentIndex < retained.length && incomingIndex < incoming.length) {
    if (compareMessages(retained[currentIndex], incoming[incomingIndex]) <= 0) {
      merged.push(retained[currentIndex]);
      currentIndex += 1;
    } else {
      merged.push(incoming[incomingIndex]);
      incomingIndex += 1;
    }
  }
  merged.push(...retained.slice(currentIndex), ...incoming.slice(incomingIndex));
  return merged;
}
