import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import {
  VirtualizedMessageList,
  type VirtualizedMessageListHandle,
} from "../../src/components/VirtualizedMessageList";
import {
  captureChatScrollAnchor,
  restoreChatScrollAnchor,
} from "../../src/lib/chat-scroll-anchor";

interface TestMessage {
  message_id: string;
  height: number;
  media: boolean;
}

declare global {
  interface Window {
    runChatVirtualizationE2E?: () => Promise<Record<string, number | boolean>>;
    getChatVirtualizationCleanupStatus?: () => {
      activeResizeObservers: number;
      activeScrollListeners: number;
    };
    unmountChatVirtualizationFixture?: () => void;
  }
}

let activeResizeObservers = 0;
const NativeResizeObserver = window.ResizeObserver;
window.ResizeObserver = class extends NativeResizeObserver {
  private observing = false;

  observe(target: Element, options?: ResizeObserverOptions) {
    if (!this.observing) {
      this.observing = true;
      activeResizeObservers += 1;
    }
    super.observe(target, options);
  }

  disconnect() {
    if (this.observing) {
      this.observing = false;
      activeResizeObservers -= 1;
    }
    super.disconnect();
  }
};

let activeScrollListeners = 0;
const instrumentedFeeds = new WeakSet<HTMLDivElement>();
const initialMessages: TestMessage[] = Array.from({ length: 160 }, (_, index) => ({
  message_id: `message-${String(index).padStart(3, "0")}`,
  height: [36, 76, 142, 232][index % 4],
  media: index % 7 === 0,
}));

function App() {
  const [messages, setMessages] = useState(initialMessages);
  const scrollElementRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<VirtualizedMessageListHandle | null>(null);
  const isAtBottomRef = useRef(true);
  const testStateRef = useRef({
    messages,
    setMessages,
    scrollElementRef,
    listRef,
    isAtBottomRef,
  });
  testStateRef.current = {
    messages,
    setMessages,
    scrollElementRef,
    listRef,
    isAtBottomRef,
  };

  useEffect(() => {
    const waitFor = async (
      condition: () => boolean,
      label: string,
      diagnostics?: () => unknown,
    ) => {
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(
        `Timed out waiting for ${label}${diagnostics ? `: ${JSON.stringify(diagnostics())}` : ""}`,
      );
    };

    window.runChatVirtualizationE2E = async () => {
      const current = testStateRef.current;
      const feed = current.scrollElementRef.current;
      if (!feed || !current.listRef.current) {
        throw new Error("Chat fixture did not mount");
      }

      await waitFor(
        () =>
          Number(
            document
              .querySelector("[data-testid='chat-virtualized-list']")
              ?.getAttribute("data-rendered-messages"),
          ) < initialMessages.length,
        "initial virtualization",
      );
      const initialRendered = Number(
        document
          .querySelector("[data-testid='chat-virtualized-list']")
          ?.getAttribute("data-rendered-messages"),
      );
      if (
        !document.querySelector("[data-testid='chat-virtual-top-spacer']") &&
        !document.querySelector("[data-testid='chat-virtual-bottom-spacer']")
      ) {
        throw new Error("Virtualized list did not preserve its offscreen extent");
      }

      if (!(await current.listRef.current?.scrollToMessage("message-075"))) {
        throw new Error("Jump to an offscreen message failed");
      }
      await waitFor(
        () => {
          const target = document.querySelector<HTMLElement>(
            "[data-message-id='message-075']",
          );
          if (!target) return false;
          const feedRect = feed.getBoundingClientRect();
          const targetRect = target.getBoundingClientRect();
          return targetRect.top >= feedRect.top && targetRect.bottom <= feedRect.bottom;
        },
        "jumped message visibility",
      );
      let previousScrollTop = feed.scrollTop;
      let stableSince = Date.now();
      await waitFor(() => {
        if (Math.abs(feed.scrollTop - previousScrollTop) > 0.5) {
          previousScrollTop = feed.scrollTop;
          stableSince = Date.now();
        }
        return Date.now() - stableSince >= 400;
      }, "jump scroll to settle");
      const scrollAnchor = captureChatScrollAnchor(feed);
      if (!scrollAnchor) throw new Error("No visible anchor before history prepend");
      const anchorId = scrollAnchor.messageId;
      const anchorTop = scrollAnchor.top;
      const olderMessages: TestMessage[] = Array.from({ length: 12 }, (_, index) => ({
        message_id: `older-${String(index).padStart(3, "0")}`,
        height: [44, 118, 204][index % 3],
        media: index % 4 === 0,
      }));
      current.setMessages((existing) => [...olderMessages, ...existing]);
      await waitFor(
        () =>
          document
            .querySelector("[data-testid='chat-virtualized-list']")
            ?.getAttribute("data-total-messages") === "172",
        "prepended history render",
      );
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => {
          restoreChatScrollAnchor(
            feed,
            scrollAnchor,
            (messageId) =>
              Array.from(
                feed.querySelectorAll<HTMLElement>("[data-message-id]"),
              ).find((element) => element.dataset.messageId === messageId) ??
              null,
          );
          resolve();
        }),
      );
      await waitFor(() => {
        const anchoredElement = Array.from(
          feed.querySelectorAll<HTMLElement>("[data-message-id]"),
        ).find((element) => element.dataset.messageId === anchorId);
        return Boolean(
          anchoredElement &&
            Math.abs(anchoredElement.getBoundingClientRect().top - anchorTop) < 2,
        );
      }, "history scroll anchor preservation", () => {
        const anchoredElement = Array.from(
          feed.querySelectorAll<HTMLElement>("[data-message-id]"),
        ).find((element) => element.dataset.messageId === anchorId);
        return {
          anchorId,
          expectedTop: anchorTop,
          actualTop: anchoredElement?.getBoundingClientRect().top,
          scrollTop: feed.scrollTop,
          scrollHeight: feed.scrollHeight,
          renderedIds: Array.from(
            feed.querySelectorAll<HTMLElement>("[data-message-id]"),
          ).map((element) => element.dataset.messageId),
        };
      });

      if (!(await current.listRef.current?.scrollToMessage("message-003"))) {
        throw new Error("Jump to a message outside the current virtual range failed");
      }
      await waitFor(
        () =>
          Boolean(
            document.querySelector("[data-message-id='message-003']"),
          ),
        "second jump target mount",
      );

      feed.scrollTop = feed.scrollHeight;
      feed.dispatchEvent(new Event("scroll"));
      await waitFor(
        () =>
          current.isAtBottomRef.current &&
          feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80,
        "scroll to latest before live insertion",
      );
      current.setMessages((existing) => [
        ...existing,
        { message_id: "pending-optimistic", height: 164, media: true },
      ]);
      await waitFor(
        () =>
          document
            .querySelector("[data-testid='chat-virtualized-list']")
            ?.getAttribute("data-total-messages") === "173",
        "optimistic message insertion",
      );
      await waitFor(
        () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 2,
        "live insertion staying pinned to bottom",
        () => ({
          scrollTop: feed.scrollTop,
          scrollHeight: feed.scrollHeight,
          clientHeight: feed.clientHeight,
          isAtBottom: current.isAtBottomRef.current,
          renderedIds: Array.from(
            feed.querySelectorAll<HTMLElement>("[data-message-id]"),
          ).map((element) => element.dataset.messageId),
        }),
      );

      return {
        initialRendered,
        initialTotal: initialMessages.length,
        prependAnchorPreserved: true,
        jumpTargetRendered: Boolean(
          document.querySelector("[data-message-id='message-003']"),
        ),
        liveInsertAtBottom: true,
      };
    };
    window.getChatVirtualizationCleanupStatus = () => ({
      activeResizeObservers,
      activeScrollListeners,
    });

    return () => {
      delete window.runChatVirtualizationE2E;
    };
  }, []);

  return (
    <div
      ref={(element) => {
        if (element && !instrumentedFeeds.has(element)) {
          instrumentedFeeds.add(element);
          const nativeAdd = element.addEventListener.bind(element);
          const nativeRemove = element.removeEventListener.bind(element);
          element.addEventListener = ((
            type: keyof HTMLElementEventMap,
            listener: EventListenerOrEventListenerObject,
            options?: boolean | AddEventListenerOptions,
          ) => {
            if (type === "scroll") activeScrollListeners += 1;
            nativeAdd(type, listener, options);
          }) as typeof element.addEventListener;
          element.removeEventListener = ((
            type: keyof HTMLElementEventMap,
            listener: EventListenerOrEventListenerObject,
            options?: boolean | EventListenerOptions,
          ) => {
            if (type === "scroll") activeScrollListeners -= 1;
            nativeRemove(type, listener, options);
          }) as typeof element.removeEventListener;
        }
        scrollElementRef.current = element;
      }}
      id="feed"
      data-testid="feed"
      onScroll={(event) => {
        const feed = event.currentTarget;
        isAtBottomRef.current =
          feed.scrollHeight - feed.scrollTop - feed.clientHeight < 80;
      }}
      style={{
        height: 380,
        width: 680,
        overflowY: "auto",
        overflowAnchor: "none",
        border: "1px solid #444",
        padding: 12,
        boxSizing: "border-box",
      }}
    >
      <VirtualizedMessageList
        ref={listRef}
        messages={messages}
        scrollElementRef={scrollElementRef}
        isAtBottomRef={isAtBottomRef}
        rowGap={6}
        renderMessage={(message) => (
          <div
            data-message-id={message.message_id}
            style={{
              height: message.height,
              boxSizing: "border-box",
              border: "1px solid #888",
              padding: 8,
              overflow: "hidden",
            }}
          >
            <p>{message.message_id} — markdown-sized row content</p>
            {message.media && (
              <div
                data-testid={`media-${message.message_id}`}
                style={{ height: Math.max(12, message.height / 2), background: "#345" }}
              />
            )}
          </div>
        )}
      />
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
window.unmountChatVirtualizationFixture = () => root.unmount();
root.render(<App />);
