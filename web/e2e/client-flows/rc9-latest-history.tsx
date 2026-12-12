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
  const signals: (AbortSignal | null | undefined)[] = [];
  let respond: ((value: Record<string, unknown>) => void) | null = null;
  let reject: ((reason: Error) => void) | null = null;
  const apiFetch = (path: string, opts?: RequestInit) => {
    requests.push(path); signals.push(opts?.signal);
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
        onLoadLatest={signal => chat.loadChannelMessages(active, 0, undefined, "older", true, signal)}
        onCachedLatestStart={chat.startCachedLatestNavigation}
        onLatestReached={chat.completeLatestNavigation}
        hasMore={Boolean(chat.hasMoreByChannel[active])} loadingOlder={chat.loadingOlder}
        onLoadOlder={()=>{void chat.loadChannelMessages(active,chat.channelMsgs[0]?.seq??0).catch(()=>{});}}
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
    const composer = query<HTMLTextAreaElement>("#draft");
    composer.focus();
    composer.dispatchEvent(new KeyboardEvent("keydown", {key:"x", bubbles:true}));
    await wait(() => !button()?.disabled && signals[2]?.aborted === true, "typing cancels pending latest");
    respond!({ messages: latest, has_more: true });
    await frame(); await frame();
    if (document.activeElement !== composer || !chat.messages.some(m => m.message_id === "old-0") || !chat.hasNewerByChannel["dm-bob"]) {
      throw new Error("Cancelled latest request changed history or focus");
    }
    await load(4);
    chat.setMessages(prev => [...prev, {...general[0], message_id:"other-arrival",seq:123}], "general");
    chat.setHasNewerByChannel(prev => ({...prev,general:true}), "general");
    respond!({ messages: latest, has_more: true });
    await wait(() => !!query('[data-message-id="latest-550"]') && bottom() && !button() && chat.isAtBottomRef.current && chat.unreadBelow === 0, "server newest rendered and follow synchronized");
    if (chat.messages.some(m => m.message_id.startsWith("old-")) || !chat.messages.some(m => m.message_id === "local-pending") ||
        !chat.messages.some(m => m.channel_id === "general") || !chat.messages.some(m => m.text === "Newest 550") ||
        !chat.hasMoreByChannel["dm-bob"]) throw new Error("Newest window/decryption or pending preservation incorrect");
    if (!chat.messages.some(m => m.message_id === "other-arrival")) throw new Error("Other channel arrival lost");
    const savedWindow = chat.messages;
    const fullPendingWindow = Array.from({length:500},(_,i) => ({...pending,message_id:"pending-capacity-"+i,created_at:pending.created_at+i}));
    chat.setMessages([...general,...fullPendingWindow]);
    chat.setHasNewerByChannel({"dm-bob":true});
    await wait(() => chat.channelMsgs.length===500 && !!button(), "pending-only cache full");
    const pendingOnlyIds = chat.channelMsgs.map(message => message.message_id);
    await load(5);
    respond!({messages:latest,has_more:true});
    await wait(() => button()?.textContent?.includes("Retry loading latest messages")===true,"newest page does not fit");
    if (!chat.hasNewerByChannel["dm-bob"] || chat.channelMsgs.length!==500 || chat.channelMsgs.some(m=>m.seq>0) ||
        chat.channelMsgs.map(message => message.message_id).join("|") !== pendingOnlyIds.join("|")) {
      throw new Error("Uninstallable newest page changed pending rows or cleared newer marker");
    }
    chat.setMessages(savedWindow);
    // Switching channels while a request is pending must not navigate the destination
    // or carry a previous channel's unread-below label.
    chat.setHasNewerByChannel({ "dm-bob": true, general: true });
    chat.setUnreadBelow(11);
    await wait(() => !!button() && Number(chat.unreadBelow)===11, "known newer marker");
    await load(6);
    chooseChannel("general");
    await wait(() => !!query('[data-message-id="general-1"]') && feed().scrollTop === 0 && !chat.isAtBottomRef.current, "channel switch restores old position");
    respond!({ messages: latest, has_more: true });
    await frame(); await frame();
    if (feed().scrollTop !== 0 || chat.isAtBottomRef.current || button()?.disabled || Number(chat.unreadBelow)!==0 || button()?.textContent?.includes("New messages: 11")) throw new Error("Stale navigation or unread count touched new channel");
    chat.setHasNewerByChannel(prev => ({...prev,general:false}));
    // Resume before the React commit is guaranteed. The button also exists
    // while hasNewer is true, so neither its presence nor one animation frame
    // establishes that the cached navigation branch is ready.
    await Promise.resolve();
    await wait(() => chat.hasNewerByChannel.general === false && !!button() &&
      !button().disabled && !bottom() && !chat.isAtBottomRef.current, "committed cached latest action visible");
    // The off profile completes synchronously even within restore suppression.
    const count = requests.length;
    button().click();
    if (requests.length !== count) throw Error("Cached latest action unexpectedly requested network history");
    await wait(() => bottom() && chat.isAtBottomRef.current && !button(), "cached jump updates parent under restore suppression");
    if (requests.length !== count || JSON.parse(localStorage.getItem("hc_scroll_general") || "{}").atBottom !== true) throw new Error("Cached path requested history or failed to persist actual position");
    // Reproduce review 4899471187 with a genuinely full 500-message
    // window. The cached jump must supersede a pending older page.
    localStorage.setItem(keys[1],JSON.stringify({atBottom:false,scrollTop:0}));
    chooseChannel("dm-bob");
    const fullLatest:ChatMessage[]=Array.from({length:500},(_,i)=>({...old[0],message_id:"full-"+(i+51),seq:i+51,created_at:1700000000+(i+51)*120,text:"Cached "+(i+51)}));
    const olderWire=Array.from({length:50},(_,i)=>{
      const seq=i+1,message_id="older-page-"+seq;
      return {...latest[0],message_id,seq,created_at:1700000000+seq*120,...encryptMessage(roomKey,message_id,"dev-2",1,{text:"Older "+seq})};
    });
    chat.setMessages([...fullLatest,...general]);
    chat.setHasNewerByChannel({"dm-bob":false,general:false});
    chat.setHasMoreByChannel({"dm-bob":true});
    await wait(()=>chat.channelMsgs.length===500&&!!query('[data-message-id="full-550"]')&&feed().scrollTop===0&&!chat.isAtBottomRef.current,"full cached latest and restored top");
    await wait(()=>!!button()&&!bottom(),"cached jump visible");
    const olderIndex=requests.length;
    const olderRequest=chat.loadChannelMessages("dm-bob",51);
    const olderResponse=respond!;
    await wait(()=>chat.loadingOlder,"older page pending");
    if(requests[olderIndex]!=="/api/messages?channel_id=dm-bob&before_seq=51&limit=50")throw Error("Wrong older cursor");
    button().click();
    await wait(()=>bottom()&&!button()&&!chat.loadingOlder&&chat.isAtBottomRef.current,"cached jump supersedes older load");
    if(!signals[olderIndex]?.aborted||requests.length!==olderIndex+1)throw Error("Cached jump did not cancel older request");
    olderResponse({messages:olderWire,has_more:false});
    if(await olderRequest)throw Error("Superseded older page reported success");
    await frame();await frame();
    if(chat.channelMsgs.length!==500||!chat.channelMsgs.some(m=>m.seq===550)||chat.channelMsgs.some(m=>m.seq<51)||
      !bottom()||chat.hasNewerByChannel["dm-bob"]||!chat.isAtBottomRef.current)throw Error("Late older page undid cached latest");
    // A truncated cache needs a network jump. Both pagination directions
    // are superseded, but a different channel's read is not.
    chat.setMessages([...old,...general,pending]);
    chat.setHasNewerByChannel({"dm-bob":true,general:false});
    await wait(()=>chat.channelMsgs.some(m=>m.message_id==="old-0")&&!!button(),"truncated cache restored");
    const otherIndex=requests.length;
    const otherRequest=chat.loadChannelMessages("general",10);
    const otherResponse=respond!;
    const oldIndex=requests.length;
    const oldRequest=chat.loadChannelMessages("dm-bob",1);
    const oldResponse=respond!;
    const newIndex=requests.length;
    const newRequest=chat.loadChannelMessages("dm-bob",60,undefined,"newer");
    const newResponse=respond!;
    await wait(()=>chat.loadingOlder&&chat.loadingNewer,"both pagination directions pending");
    await load(requests.length+1);
    const firstLatestIndex=requests.length-1, firstLatestResponse=respond!;
    if(!signals[oldIndex]?.aborted||!signals[newIndex]?.aborted||signals[otherIndex]?.aborted)throw Error("Latest preemption was not channel-local");
    await wait(()=>!chat.loadingOlder&&!chat.loadingNewer,"pagination indicators clear");
    const blockedCount=requests.length;
    if(await chat.loadChannelMessages("dm-bob",1)||await chat.loadChannelMessages("dm-bob",0)||
      requests.length!==blockedCount)throw Error("Ordinary history load raced explicit latest");
    oldResponse({messages:olderWire,has_more:false});
    newResponse({messages:latest,has_more:false});
    if(await oldRequest||await newRequest)throw Error("Superseded pagination response accepted");
    await frame();
    if(!chat.channelMsgs.some(m=>m.message_id==="old-0")||!chat.hasNewerByChannel["dm-bob"]||!button()?.disabled)throw Error("Late pagination changed pending latest window");
    // The aborted transport deliberately ignores AbortSignal. A new
    // explicit navigation must be admitted before it resolves.
    composer.focus();composer.dispatchEvent(new KeyboardEvent("keydown",{key:"x",bubbles:true}));
    await wait(()=>signals[firstLatestIndex]?.aborted===true&&!button()?.disabled,"cancel pending network latest");
    await load(requests.length+1);
    const retryResponse=respond!;
    firstLatestResponse({messages:olderWire,has_more:false});
    otherResponse({messages:[],has_more:false});
    if(!await otherRequest)throw Error("Unrelated channel load was cancelled");
    await frame();
    if(!button()?.disabled||!chat.hasNewerByChannel["dm-bob"])throw Error("Old request released new owner's state");
    retryResponse({messages:latest,has_more:true});
    await wait(()=>!!query('[data-message-id="latest-550"]')&&bottom()&&!button()&&chat.isAtBottomRef.current,"latest retry succeeds before old transport matters");
    if(chat.channelMsgs.some(m=>m.message_id.startsWith("older-page-"))||!chat.channelMsgs.some(m=>m.message_id===pending.message_id))throw Error("Stale history or pending delivery lost");
    // Ordinary pagination must still work when it is not superseded.
    localStorage.setItem(keys[2],JSON.stringify({atBottom:false,scrollTop:0}));
    chooseChannel("general");
    await wait(()=>!!query('[data-message-id="general-1"]')&&!chat.isAtBottomRef.current,"leave latest");
    localStorage.setItem(keys[1],JSON.stringify({atBottom:false,scrollTop:0}));
    chooseChannel("dm-bob");
    await wait(()=>!!query('[data-message-id="latest-501"]')&&feed().scrollTop===0&&!chat.isAtBottomRef.current&&!!button(),"restore latest window top");
    const previousPage=olderWire.map((m,i)=>{
      const seq=451+i,message_id="preceding-"+seq;
      return {...m,seq,message_id,...encryptMessage(roomKey,message_id,"dev-2",1,{text:"Preceding "+seq})};
    });
    const normalOlder=chat.loadChannelMessages("dm-bob",501);
    await wait(()=>chat.loadingOlder,"normal pagination loading");
    respond!({messages:previousPage,has_more:true});
    if(!await normalOlder)throw Error("Unsuperseded older page rejected");
    await wait(()=>!!query('[data-message-id="preceding-451"]')&&!chat.loadingOlder,"ordinary older page merged");
    await frame();
    if(chat.hasNewerByChannel["dm-bob"]||!chat.channelMsgs.some(m=>m.seq===550))throw Error("Normal pagination corrupted a retained newest window");
    // The response can already have committed a page and queued its
    // animation frame before the user jumps. The page itself is valid,
    // but its old anchor is no longer the user's navigation intent.
    feed().scrollTo({top:0,behavior:"instant"});
    await wait(()=>!!button()&&!bottom(),"cached jump after ordinary pagination");
    const earlierPage=olderWire.map((m,i)=>{
      const seq=401+i,message_id="earlier-"+seq;
      return {...m,seq,message_id,...encryptMessage(roomKey,message_id,"dev-2",1,{text:"Earlier "+seq})};
    });
    const completedOlder=chat.loadChannelMessages("dm-bob",451);
    await wait(()=>chat.loadingOlder,"page with queued anchor");
    respond!({messages:earlierPage,has_more:true});
    if(!await completedOlder)throw Error("Completed older page rejected");
    // Promise continuation runs before the scheduled animation frame.
    button().click();
    await wait(()=>!!query('[data-message-id="earlier-401"]')&&bottom()&&!button()&&chat.isAtBottomRef.current,"completed page and superseded anchor");
    await frame();await frame();
    if(!bottom()||button()||!chat.isAtBottomRef.current)throw Error("Old scheduled anchor undid latest navigation");
    // A cached jump must not cancel an in-progress ordinary newest read.
    localStorage.setItem(keys[2],JSON.stringify({atBottom:false,scrollTop:0}));
    chooseChannel("general");
    await wait(()=>!!query('[data-message-id="general-1"]')&&!chat.isAtBottomRef.current,"leave cached latest again");
    localStorage.setItem(keys[1],JSON.stringify({atBottom:false,scrollTop:0}));
    chooseChannel("dm-bob");
    await wait(()=>!!query('[data-message-id="earlier-401"]')&&!!button()&&!bottom()&&!chat.isAtBottomRef.current,"cached jump before reconciliation");
    const reconcileIndex=requests.length;
    const reconcile=chat.loadChannelMessages("dm-bob");
    const reconcileResponse=respond!;
    button().click();
    await wait(()=>bottom()&&!button(),"cached jump while reconciliation pending");
    if(signals[reconcileIndex]?.aborted)throw Error("Cached jump cancelled useful newest reconciliation");
    const newMessageId="reconcile-551";
    const reconciled=[...latest,{...latest[49],seq:551,message_id:newMessageId,...encryptMessage(roomKey,newMessageId,"dev-2",1,{text:"Reconciled 551"})}];
    reconcileResponse({messages:reconciled,has_more:true});
    if(!await reconcile)throw Error("Ordinary newest reconciliation rejected");
    await wait(()=>!!query('[data-message-id="reconcile-551"]')&&bottom()&&chat.isAtBottomRef.current,"reconciled latest and follow preserved");
    // Reproduce review 4899471191: a reconnect overlaps the retained
    // window, clears hasNewer, and must re-enable follow at the bottom.
    // Force the previously scheduled restoration frame to run before
    // React's pending commit, a permitted ordering for an async frame.
    localStorage.setItem(keys[1],JSON.stringify({atBottom:true,scrollTop:feed().scrollHeight}));
    chat.setHasNewerByChannel(prev=>({...prev,"dm-bob":true}));
    chat.setUnreadBelow(4);
    await wait(()=>!!button()&&bottom()&&!chat.isAtBottomRef.current&&chat.hasNewerByChannel["dm-bob"],"reconnect starts detached at old bottom");
    const reconnectRead=chat.loadChannelMessages("dm-bob");
    const nativeFrame=window.requestAnimationFrame;
    let forcedFrame=false;
    try {
      window.requestAnimationFrame=(callback:FrameRequestCallback)=>{
        window.requestAnimationFrame=nativeFrame;
        forcedFrame=true;
        callback(performance.now());
        return 0;
      };
      respond!({messages:reconciled,has_more:true});
      if(!await reconnectRead)throw Error("Overlapping reconnect read failed");
      await wait(()=>!chat.hasNewerByChannel["dm-bob"]&&!button(),"overlapping reconnect marker cleared");
      if(!bottom()||!chat.isAtBottomRef.current||Number(chat.unreadBelow)!==0)throw Error("Reconnect restored before committed newer marker");
    }finally{window.requestAnimationFrame=nativeFrame;}
    if(!forcedFrame)throw Error("Reconnect frame ordering regression did not exercise a frame");
    // Follow must actually track a subsequent arrival without user input.
    chat.setMessages(prev=>[...prev,{...old[0],message_id:"after-reconnect-552",seq:552,text:"After reconnect",created_at:1700300000}]);
    await wait(()=>!!query('[data-message-id="after-reconnect-552"]')&&bottom()&&chat.isAtBottomRef.current,"follow resumes after overlapping reconnect");
    // A genuine disjoint window must not claim to be caught up.
    chat.setMessages([...old,...general]);
    chat.setHasNewerByChannel({"dm-bob":true});
    await wait(()=>!!query('[data-message-id="old-0"]')&&!!button(),"disjoint window before reconnect");
    const disjoint=chat.loadChannelMessages("dm-bob");
    respond!({messages:latest,has_more:true});
    if(!await disjoint)throw Error("Disjoint reconnect read failed");
    await wait(()=>!!query('[data-message-id="latest-550"]')&&chat.hasNewerByChannel["dm-bob"]&&!chat.isAtBottomRef.current&&!!button(),"disjoint reconnect remains detached");
    // A saved reading position remains detached even when the response
    // overlaps, whereas forward pagination follows only its final page.
    localStorage.setItem(keys[1],JSON.stringify({atBottom:false,scrollTop:0}));
    const readingReconnect=chat.loadChannelMessages("dm-bob");
    respond!({messages:latest,has_more:true});
    if(!await readingReconnect)throw Error("Reading-position reconnect failed");
    await wait(()=>!chat.hasNewerByChannel["dm-bob"]&&feed().scrollTop===0&&!chat.isAtBottomRef.current,"overlapping reconnect preserves reading position");
    chat.setHasNewerByChannel({"dm-bob":true});
    await wait(()=>!!button()&&chat.hasNewerByChannel["dm-bob"],"forward pagination starts detached");
    const more=chat.loadChannelMessages("dm-bob",550,undefined,"newer");
    respond!({messages:[reconciled[reconciled.length-1]],has_more:true});
    if(!await more)throw Error("Forward pagination failed");
    await wait(()=>!!query('[data-message-id="reconcile-551"]')&&bottom()&&!chat.isAtBottomRef.current&&!!button(),"intermediate forward page remains detached");
    const last=chat.loadChannelMessages("dm-bob",551,undefined,"newer");
    const lastId="forward-552";
    respond!({messages:[{...latest[49],seq:552,message_id:lastId,...encryptMessage(roomKey,lastId,"dev-2",1,{text:"Forward 552"})}],has_more:false});
    if(!await last)throw Error("Last forward page failed");
    await wait(()=>!!query('[data-message-id="forward-552"]')&&bottom()&&chat.isAtBottomRef.current&&!button(),"final forward page resumes follow after commit");
    return ["rc9-latest-replaces-window-and-preserves-pending", "rc9-latest-retries-and-rejects-stale-snapshot", "rc9-latest-channel-switch-and-follow-state",
      "rc9-latest-supersedes-pending-cached-and-network-pagination","rc9-reconnect-restores-after-history-commit","rc9-pending-only-window-preserves-pending-ids"];
  } finally {
    root.unmount(); host.remove(); style.remove();
    keys.forEach((key, i) => saved[i] === null ? localStorage.removeItem(key) : localStorage.setItem(key, saved[i]!));
    attrs.forEach((name, i) => savedAttrs[i] === null ? html.removeAttribute(name) : html.setAttribute(name, savedAttrs[i]!));
  }
}
