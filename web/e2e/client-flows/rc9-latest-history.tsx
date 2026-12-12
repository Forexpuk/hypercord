import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { ADMIN_SESSION, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { useChatMessages } from "../../src/hooks/useChatMessages";
import { encryptMessage, b64uDecode } from "../../src/lib/crypto";
import type { ChatMessage } from "../../src/lib/chat-types";

const session = { ...ADMIN_SESSION, kekB64: "" };
const roomKey = b64uDecode(session.bundle.room_keys["1"]);
const noop = () => {};

export async function runRC9LatestHistoryFlow(): Promise<string[]> {
  const host = document.createElement("section");
  const style = document.createElement("style");
  const keys = ["hc_template_ui_prefs_v2", "hc_scroll_dm-bob", "hc_scroll_general", "hc_last_channel_id"];
  const saved = keys.map(key => localStorage.getItem(key));
  const html = document.documentElement;
  const attrs = ["data-layout", "data-compact", "data-smooth-scroll", "data-scroll-level", "data-season"];
  const savedAttrs = attrs.map(name => html.getAttribute(name));
  localStorage.setItem(keys[0], JSON.stringify({ scrollLevel: "off", smoothScroll: false }));
  localStorage.setItem(keys[1], JSON.stringify({ atBottom: false, scrollTop: 0 }));
  localStorage.setItem(keys[2], JSON.stringify({ atBottom: false, scrollTop: 0 }));
  const root = createRoot(host);
  const old: ChatMessage[] = Array.from({ length: 60 }, (_, i) => ({
    message_id: "old-" + i, channel_id: "dm-bob", sender_user_id: "u-bob", sender_device_id: "dev-2",
    seq: i + 1, key_epoch: 1, text: "Old message " + i, created_at: 1700000000 + i * 120,
  }));
  const pending: ChatMessage = { ...old[0], message_id: "local-pending", seq: 0, sender_user_id: session.userId, delivery_status: "sending", created_at: 1700200000 };
  const general = old.map(m => ({ ...m, message_id: "general-" + m.seq, channel_id: "general" }));
  const latest = Array.from({ length: 50 }, (_, i) => {
    const seq = 501 + i;
    const message_id = "latest-" + seq;
    return {
      message_id, channel_id: "dm-bob", sender_user_id: "u-bob", sender_device_id: "dev-2", seq,
      key_epoch: 1, created_at: 1700100000 + i * 120,
      ...encryptMessage(roomKey, message_id, "dev-2", 1, { text: "Newest " + seq }),
    };
  });
  let requests: string[] = [];
  let respond: ((value: Record<string, unknown>) => void) | null = null;
  let reject: ((reason: Error) => void) | null = null;
  const apiFetch = (path: string) => {
    requests.push(path);
    return new Promise<Record<string, unknown>>((resolve, fail) => { respond = resolve; reject = fail; });
  };
  let chat!: ReturnType<typeof useChatMessages>;
  let chooseChannel: (id: string) => void = noop;
  const props = makeWorkspaceProps({ session, apiFetch, wsConnected: false });
  function Fixture() {
    const [active, setActive] = useState("dm-bob");
    const activeRef = useRef(active);
    activeRef.current = active;
    chooseChannel = setActive;
    const sessionRef = useRef(session);
    const wsRef = useRef<WebSocket | null>(null);
    const reconnect = useRef<(() => void) | null>(null);
    const keyRef = useRef(null);
    chat = useChatMessages({
      session, sessionRef, wsRef, forceReconnectRef: reconnect, wsConnected: false,
      activeChannelId: active, setActiveChannelId: setActive, activeChannelRef: activeRef,
      currentRoomKey: null, currentRoomKeyRef: keyRef, apiFetch, setCallError: noop,
      silentSend: false, setShowMediaPlayer: noop, setShowSoundpad: noop, setShowBoard: noop,
      setShowKanban: noop, setShowFilesDrawer: noop, setCipherEmojis: noop, onClearComposer: noop,
    });
    return <CoreMessageProvider value={createCoreMessageLookup("en", {})}>
      <TemplateWorkspace {...props} activeChannelId={active} onSelectChannel={setActive}
        messages={chat.channelMsgs} cachedMessages={chat.messages} hasNewerByChannel={chat.hasNewerByChannel}
        feedRef={chat.feedRef} feedContentRef={chat.feedContentRef} msgRefs={chat.msgRefs}
        onFeedScroll={chat.handleFeedScroll} unreadBelow={chat.unreadBelow}
        onLoadLatest={() => chat.loadChannelMessages(active, 0, undefined, "older", true)}
        onLatestReached={chat.completeLatestNavigation}
      />
    </CoreMessageProvider>;
  }
  const query = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const feed = () => query<HTMLElement>(".scroll");
  const button = () => query<HTMLButtonElement>("#hc-jump-latest");
  const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) { if (condition()) return; await frame(); }
    throw new Error("RC9 latest history: " + label);
  };
  const bottom = () => feed().scrollHeight - feed().clientHeight - feed().scrollTop <= 1;
  const load = async (count: number) => {
    button().click();
    await wait(() => requests.length === count && button()?.disabled === true, "request begins exactly once");
    if (requests[count - 1] !== "/api/messages?channel_id=dm-bob&before_seq=0&limit=50") throw new Error("Wrong history request");
  };
  try {
    const css = await fetch("/signed-widget-test-theme.css");
    if (!css.ok) throw new Error("Missing actual stylesheet");
    style.textContent = await css.text(); document.head.appendChild(style); document.body.appendChild(host);
    root.render(<Fixture/>);
    await wait(() => !!feed(), "mount");
    chat.setMessages([...old, ...general, pending]);
    chat.setHasNewerByChannel({ "dm-bob": true });
    chat.setUnreadBelow(7);
    chat.setInitialLoading(false);
    await wait(() => button()?.textContent?.includes("New messages: 7") === true, "count from parent");
    feed().scrollTo({ top: feed().scrollHeight, behavior: "instant" as ScrollBehavior });
    await wait(bottom, "bottom of OLD window");
    if (!button() || chat.isAtBottomRef.current) throw new Error("Old window treated as latest");
    await load(1);
    button().click();
    if (requests.length !== 1) throw new Error("Duplicate history request");
    reject!(new Error("fixture unavailable"));
    await wait(() => button()?.textContent?.includes("Retry loading latest messages") === true && !button().disabled, "retry after network failure");
    if (!chat.messages.some(m => m.message_id === "old-0") || chat.unreadBelow !== 7) throw new Error("Failed load discarded old history");
    // A concurrent edit/deferred arrival must invalidate rather than overwrite state.
    await load(2);
    chat.setHasNewerByChannel(prev => ({ ...prev, "dm-bob": true }));
    chat.setMessages(prev => prev.map(m => m.message_id === "old-0" ? { ...m, text: "Edited during request" } : m));
    respond!({ messages: latest, has_more: true });
    await wait(() => button()?.textContent?.includes("Retry loading latest messages") === true, "mutation invalidates snapshot");
    if (!chat.messages.some(m => m.text === "Edited during request")) throw new Error("In-flight edit overwritten");
    await load(3);
    respond!({ messages: latest, has_more: true });
    await wait(() => !!query('[data-message-id="latest-550"]') && bottom() && !button() && chat.isAtBottomRef.current && chat.unreadBelow === 0, "server newest rendered and follow synchronized");
    if (chat.messages.some(m => m.message_id.startsWith("old-")) || !chat.messages.some(m => m.message_id === "local-pending") ||
        !chat.messages.some(m => m.channel_id === "general") || !chat.messages.some(m => m.text === "Newest 550") ||
        !chat.hasMoreByChannel["dm-bob"]) throw new Error("Newest window/decryption or pending preservation incorrect");
    // Switching channels while a request is pending must not navigate the destination.
    chat.setHasNewerByChannel({ "dm-bob": true });
    await wait(() => !!button(), "known newer marker");
    await load(4);
    chooseChannel("general");
    await wait(() => !!query('[data-message-id="general-1"]') && feed().scrollTop === 0 && !chat.isAtBottomRef.current, "channel switch restores old position");
    respond!({ messages: latest, has_more: true });
    await frame(); await frame();
    if (feed().scrollTop !== 0 || chat.isAtBottomRef.current || button()?.disabled) throw new Error("Stale navigation touched new channel");
    // The off profile completes synchronously even within the restore suppression interval.
    await wait(() => !!button(), "cached latest action visible");
    const count = requests.length;
    button().click();
    await wait(() => bottom() && chat.isAtBottomRef.current && !button(), "cached jump updates parent under restore suppression");
    if (requests.length !== count || JSON.parse(localStorage.getItem("hc_scroll_general") || "{}").atBottom !== true) throw new Error("Cached path requested history or failed to persist actual position");
    return ["rc9-latest-replaces-window-and-preserves-pending", "rc9-latest-retries-and-rejects-stale-snapshot", "rc9-latest-channel-switch-and-follow-state"];
  } finally {
    root.unmount(); host.remove(); style.remove();
    keys.forEach((key, i) => saved[i] === null ? localStorage.removeItem(key) : localStorage.setItem(key, saved[i]!));
    attrs.forEach((name, i) => savedAttrs[i] === null ? html.removeAttribute(name) : html.setAttribute(name, savedAttrs[i]!));
  }
}
