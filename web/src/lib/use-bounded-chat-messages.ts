import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { boundChatMessageCache, type WindowedChatMessage } from "./chat-message-window";

export function useBoundedChatMessages<T extends WindowedChatMessage>(
  activeChannelRef: { current: string },
) {
  const [messages, setRawMessages] = useState<T[]>([]);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

  const setMessages = useCallback<Dispatch<SetStateAction<T[]>>>(
    (update) => {
      setRawMessages((prev) => {
        const next = typeof update === "function" ? update(prev) : update;
        return boundChatMessageCache(next, activeChannelRef.current);
      });
    },
    [activeChannelRef],
  );

  return { messages, messagesRef, setMessages, setRawMessages };
}
