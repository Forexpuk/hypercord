export interface ChatScrollAnchor {
  messageId: string;
  top: number;
}

export function captureChatScrollAnchor(feed: HTMLElement | null): ChatScrollAnchor | null {
  if (!feed) return null;

  const feedTop = feed.getBoundingClientRect().top;
  const firstVisible = Array.from(
    feed.querySelectorAll<HTMLElement>("[data-message-id]"),
  ).find((element) => element.getBoundingClientRect().bottom >= feedTop);
  const messageId = firstVisible?.dataset.messageId;

  return messageId
    ? { messageId, top: firstVisible.getBoundingClientRect().top }
    : null;
}

export function restoreChatScrollAnchor(
  feed: HTMLElement | null,
  anchor: ChatScrollAnchor | null,
  findMessageElement: (messageId: string) => HTMLElement | null,
): boolean {
  if (!feed || !anchor) return false;
  const element = findMessageElement(anchor.messageId);
  if (!element) return false;

  feed.scrollTop += element.getBoundingClientRect().top - anchor.top;
  return true;
}
