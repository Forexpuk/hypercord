"use client";

import {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";

interface IdentifiedMessage {
  message_id: string;
}

interface MessageAnchor {
  messageId: string;
  offset: number;
}

interface Viewport {
  scrollTop: number;
  height: number;
  listOffset: number;
}

export interface VirtualizedMessageListHandle {
  scrollToMessage(messageId: string): Promise<boolean>;
}

interface VirtualizedMessageListProps<T extends IdentifiedMessage> {
  messages: readonly T[];
  ref?: Ref<VirtualizedMessageListHandle>;
  scrollElementRef: RefObject<HTMLDivElement | null>;
  isAtBottomRef: RefObject<boolean>;
  rowGap: number;
  renderMessage: (
    message: T,
    index: number,
    messages: readonly T[],
  ) => ReactNode;
}

const ESTIMATED_MESSAGE_HEIGHT = 88;
const OVERSCAN_ROWS = 6;

function findIndexAtOffset(offsets: readonly number[], offset: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (offsets[middle + 1] <= offset) low = middle + 1;
    else high = middle;
  }
  return Math.max(0, Math.min(low, offsets.length - 2));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

export function VirtualizedMessageList<T extends IdentifiedMessage>({
  messages,
  ref,
  scrollElementRef,
  isAtBottomRef,
  rowGap,
  renderMessage,
}: VirtualizedMessageListProps<T>) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const measuredHeightsRef = useRef(new Map<string, number>());
  const anchorRef = useRef<MessageAnchor | null>(null);
  const previousMessagesRef = useRef(messages);
  const pinToBottomAfterUpdateRef = useRef(false);
  if (previousMessagesRef.current !== messages) {
    pinToBottomAfterUpdateRef.current = isAtBottomRef.current;
    previousMessagesRef.current = messages;
  }
  const [measurementsVersion, setMeasurementsVersion] = useState(0);
  const [jumpMessageId, setJumpMessageId] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>({
    scrollTop: 0,
    height: 0,
    listOffset: 0,
  });

  const offsets = useMemo(() => {
    const next = new Array<number>(messages.length + 1);
    next[0] = 0;
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      const height =
        measuredHeightsRef.current.get(message.message_id) ??
        ESTIMATED_MESSAGE_HEIGHT;
      next[index + 1] =
        next[index] + height + (index < messages.length - 1 ? rowGap : 0);
    }
    return next;
  }, [messages, measurementsVersion, rowGap]);

  const indexById = useMemo(
    () =>
      new Map(
        messages.map((message, index) => [message.message_id, index]),
      ),
    [messages],
  );

  const refreshViewport = useCallback(
    (captureAnchor: boolean) => {
      const feed = scrollElementRef.current;
      const list = listRef.current;
      if (!feed || !list) return;

      const listOffset =
        list.getBoundingClientRect().top -
        feed.getBoundingClientRect().top +
        feed.scrollTop;
      const scrollTop = feed.scrollTop;
      const localTop = scrollTop - listOffset;
      const visibleIndex =
        messages.length > 0
          ? findIndexAtOffset(offsets, Math.max(0, localTop))
          : -1;

      if (captureAnchor && visibleIndex >= 0) {
        const feedTop = feed.getBoundingClientRect().top;
        const firstVisibleElement = Array.from(
          feed.querySelectorAll<HTMLElement>("[data-message-id]"),
        ).find(
          (element) => element.getBoundingClientRect().bottom >= feedTop,
        );
        const visibleMessageId = firstVisibleElement?.dataset.messageId;
        const actualMessageIndex = visibleMessageId
          ? indexById.get(visibleMessageId)
          : undefined;
        if (
          firstVisibleElement &&
          visibleMessageId &&
          actualMessageIndex !== undefined
        ) {
          anchorRef.current = {
            messageId: visibleMessageId,
            offset:
              firstVisibleElement.getBoundingClientRect().top - feedTop,
          };
        } else {
          anchorRef.current = {
            messageId: messages[visibleIndex].message_id,
            offset: offsets[visibleIndex] - localTop,
          };
        }
      }

      setViewport((current) =>
        current.scrollTop === scrollTop &&
        current.height === feed.clientHeight &&
        current.listOffset === listOffset
          ? current
          : {
              scrollTop,
              height: feed.clientHeight,
              listOffset,
            },
      );
    },
    [indexById, messages, offsets, scrollElementRef],
  );

  const visibleStart = Math.max(
    0,
    viewport.scrollTop - viewport.listOffset,
  );
  const visibleEnd = Math.max(
    0,
    viewport.scrollTop + viewport.height - viewport.listOffset,
  );
  const firstVisible =
    messages.length > 0
      ? findIndexAtOffset(offsets, visibleStart)
      : 0;
  const lastVisible =
    messages.length > 0
      ? findIndexAtOffset(offsets, visibleEnd)
      : 0;
  let start = Math.max(0, firstVisible - OVERSCAN_ROWS);
  let end = Math.min(messages.length, lastVisible + OVERSCAN_ROWS + 1);
  const rangeAnchor = anchorRef.current;
  const anchoredIndex = rangeAnchor
    ? indexById.get(rangeAnchor.messageId)
    : undefined;
  if (
    anchoredIndex !== undefined &&
    anchoredIndex >= start - OVERSCAN_ROWS &&
    anchoredIndex <= end + OVERSCAN_ROWS
  ) {
    start = Math.min(start, anchoredIndex);
    end = Math.max(end, anchoredIndex + 1);
  }
  const totalHeight = offsets[offsets.length - 1] || 0;
  const jumpIndex = jumpMessageId
    ? indexById.get(jumpMessageId)
    : undefined;

  useLayoutEffect(() => {
    refreshViewport(false);
  });

  useLayoutEffect(() => {
    const feed = scrollElementRef.current;
    if (!feed) return;
    const onScroll = () => refreshViewport(true);
    feed.addEventListener("scroll", onScroll, { passive: true });

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => refreshViewport(false));
    observer?.observe(feed);
    return () => {
      feed.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [refreshViewport, scrollElementRef]);

  useLayoutEffect(() => {
    const liveIds = new Set(messages.map((message) => message.message_id));
    for (const id of measuredHeightsRef.current.keys()) {
    if (!liveIds.has(id)) measuredHeightsRef.current.delete(id);
    }
  }, [messages]);

  useLayoutEffect(() => {
    const feed = scrollElementRef.current;
    if (
      feed &&
      (pinToBottomAfterUpdateRef.current || isAtBottomRef.current)
    ) {
      feed.scrollTop = feed.scrollHeight;
      pinToBottomAfterUpdateRef.current = false;
      refreshViewport(false);
    }
  }, [isAtBottomRef, messages, offsets, refreshViewport, scrollElementRef]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const anchor = anchorRef.current;
      const anchorIndex = anchor
        ? indexById.get(anchor.messageId)
        : undefined;
      let scrollCorrection = 0;
      let changed = false;

      for (const entry of entries) {
        const row = entry.target as HTMLElement;
        const id = row.dataset.virtualMessageId;
        const index = Number(row.dataset.virtualIndex);
        if (!id || !Number.isInteger(index)) continue;
        const height = entry.borderBoxSize?.[0]?.blockSize ?? row.offsetHeight;
        if (!Number.isFinite(height) || height <= 0) continue;

        const previousHeight =
          measuredHeightsRef.current.get(id) ?? ESTIMATED_MESSAGE_HEIGHT;
        if (Math.abs(previousHeight - height) < 0.5) continue;
        measuredHeightsRef.current.set(id, height);
        changed = true;
        if (anchorIndex !== undefined && index < anchorIndex) {
          scrollCorrection += height - previousHeight;
        }
      }

      if (!changed) return;
      const feed = scrollElementRef.current;
      if (feed) {
        if (isAtBottomRef.current) {
          feed.scrollTop = feed.scrollHeight;
        } else if (scrollCorrection !== 0) {
          feed.scrollTop += scrollCorrection;
        }
      }
      setMeasurementsVersion((version) => version + 1);
      refreshViewport(false);
    });

    for (const row of list.querySelectorAll<HTMLElement>(
      "[data-virtual-message-id]",
    )) {
      observer.observe(row);
    }
    return () => observer.disconnect();
  }, [
    end,
    jumpMessageId,
    indexById,
    isAtBottomRef,
    messages,
    refreshViewport,
    scrollElementRef,
    start,
  ]);

  const scrollToMessage = useCallback(
    async (messageId: string): Promise<boolean> => {
      const index = indexById.get(messageId);
      const feed = scrollElementRef.current;
      const list = listRef.current;
      if (index === undefined || !feed || !list) return false;

      const listOffset =
        list.getBoundingClientRect().top -
        feed.getBoundingClientRect().top +
        feed.scrollTop;
      setJumpMessageId(messageId);
      feed.scrollTop = Math.max(0, listOffset + offsets[index]);
      anchorRef.current = { messageId, offset: 0 };
      refreshViewport(false);

      for (let attempt = 0; attempt < 8; attempt += 1) {
        await nextFrame();
        const target = Array.from(
          feed.querySelectorAll<HTMLElement>("[data-message-id]"),
        ).find((element) => element.dataset.messageId === messageId);
        if (target) {
          const feedTop = feed.getBoundingClientRect().top;
          const targetTop = target.getBoundingClientRect().top - feedTop;
          const centeredTop =
            feed.scrollTop +
            targetTop -
            (feed.clientHeight - target.offsetHeight) / 2;
          feed.scrollTop = Math.max(0, centeredTop);
          refreshViewport(true);
          return true;
        }
      }
      return false;
    },
    [indexById, offsets, refreshViewport, scrollElementRef],
  );

  useImperativeHandle(ref, () => ({ scrollToMessage }), [scrollToMessage]);

  return (
    <div
      ref={listRef}
      data-testid="chat-virtualized-list"
      data-total-messages={messages.length}
      data-rendered-messages={end - start}
      style={{
        height: totalHeight,
        overflowAnchor: "none",
        position: "relative",
      }}
    >
      {start > 0 && (
        <div
          aria-hidden="true"
          data-testid="chat-virtual-top-spacer"
          style={{ height: offsets[start] }}
        />
      )}
      {messages.slice(start, end).map((message, visibleIndex) => {
        const index = start + visibleIndex;
        return (
          <div
            key={message.message_id}
            data-virtual-message-id={message.message_id}
            data-virtual-index={index}
            style={{
              display: "flow-root",
              marginBottom: index < messages.length - 1 ? rowGap : 0,
            }}
          >
            {renderMessage(message, index, messages)}
          </div>
        );
      })}
      {jumpIndex !== undefined && (jumpIndex < start || jumpIndex >= end) && (
        <div
          key={`jump-${messages[jumpIndex].message_id}`}
          data-virtual-message-id={messages[jumpIndex].message_id}
          data-virtual-index={jumpIndex}
          style={{
            display: "flow-root",
            left: 0,
            position: "absolute",
            right: 0,
            top: offsets[jumpIndex],
          }}
        >
          {renderMessage(messages[jumpIndex], jumpIndex, messages)}
        </div>
      )}
      {end < messages.length && (
        <div
          aria-hidden="true"
          data-testid="chat-virtual-bottom-spacer"
          style={{ height: totalHeight - offsets[end] }}
        />
      )}
    </div>
  );
}
