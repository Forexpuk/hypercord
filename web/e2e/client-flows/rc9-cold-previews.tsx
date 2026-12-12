import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { ADMIN_SESSION, BASE_MEMBERS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { useAuthSession } from "../../src/hooks/useAuthSession";
import { useChatMessages } from "../../src/hooks/useChatMessages";
import { encryptMessage, b64uDecode } from "../../src/lib/crypto";
import type { Channel, SessionData } from "../../src/lib/app-types";
import type { ChatMessage } from "../../src/lib/chat-types";
import { MAX_CHAT_MESSAGES_PER_CHANNEL } from "../../src/lib/chat-message-window";
import { createDirectPreviewLoader, DIRECT_PREVIEW_REQUEST_TIMEOUT_MS, type DirectPreview } from "../../src/lib/direct-message-previews";

const noop = () => {};
const sessionA: SessionData = { ...ADMIN_SESSION, token: "fixture-preview-session-a", kekB64: "" };
const sessionB: SessionData = { ...sessionA, token: "fixture-preview-session-b", userId: "u-bob", username: "bob", role: "member", deviceId: "new-device" };
const peer = (id: string) => ({ ...BASE_MEMBERS[1], user_id: id, username: id, display_name: id });
const dm = (id: string, owner: string, other: string): Channel => ({ channel_id: id, kind: "dm", name: id, allowed_users: [owner, other] });
const publicRoom: Channel = { channel_id: "general", name: "General", kind: "text" };
const channelsA = [publicRoom, dm("cold-bob", sessionA.userId, "u-bob"), dm("cold-empty", sessionA.userId, "empty-peer"),
  dm("cold-denied", sessionA.userId, "denied-peer"), dm("not-ours", "someone-else", "u-bob")];
const channelsB = [publicRoom, dm("cold-bob", sessionA.userId, sessionB.userId)];
const roomKey = b64uDecode(sessionA.bundle.room_keys["1"]);
function wire(channel: string, seq: number, sender: string, text: string) {
  const message_id = channel + "-" + seq;
  return { message_id, channel_id: channel, seq, sender_user_id: sender, sender_device_id: "fixture-device",
    key_epoch: 1, created_at: 1700000000 + seq, ...encryptMessage(roomKey, message_id, "fixture-device", 1, { text }) };
}
const storageSnapshot = (storage: Storage) => Array.from({ length: storage.length }, (_, i) => storage.key(i)!)
  .map(key => [key, storage.getItem(key)!] as const);

export async function runRC9ColdPreviewFlow(): Promise<string[]> {
  const host = document.createElement("section");
  const style = document.createElement("style");
  const savedLocal = storageSnapshot(localStorage);
  const savedSession = storageSnapshot(sessionStorage);
  const attrs = ["data-layout", "data-compact", "data-smooth-scroll", "data-scroll-level", "data-season"];
  const savedAttrs = attrs.map(name => document.documentElement.getAttribute(name));
  const originalFetch = window.fetch;
  const root = createRoot(host);
  const requests: { path: string; token: string; signal?: AbortSignal | null; resolve: (value: Response) => void; done: boolean }[] = [];
  let auth!: ReturnType<typeof useAuthSession>;
  let chat!: ReturnType<typeof useChatMessages>;
  let setConnected: (connected: boolean) => void = noop;
  let cleanupCalls = 0;
  const members = [...BASE_MEMBERS, peer("empty-peer"), peer("denied-peer"), peer("new-owner")];
  const fixture = makeWorkspaceProps({ members, activeChannelId: "general" });
  function Fixture() {
    const [active, setActive] = useState("general");
    const [connected, updateConnected] = useState(false);
    setConnected = updateConnected;
    auth = useAuthSession({
      onChannelFromBroadcast: noop, onInitialChannelRestored: noop,
      onLogoutCleanup: () => { cleanupCalls++; chat?.setMessages([]); chat?.setChannels([]); },
    });
    const activeRef = useRef(active);
    activeRef.current = active;
    const wsRef = useRef<WebSocket | null>(null);
    const reconnect = useRef<(() => void) | null>(null);
    chat = useChatMessages({
      session: auth.session, sessionRef: auth.sessionRef, wsRef, forceReconnectRef: reconnect,
      wsConnected: connected, activeChannelId: active, setActiveChannelId: setActive, activeChannelRef: activeRef,
      currentRoomKey: auth.currentRoomKey, currentRoomKeyRef: auth.currentRoomKeyRef, apiFetch: auth.apiFetch,
      setCallError: noop, silentSend: false, setShowMediaPlayer: noop, setShowSoundpad: noop,
      setShowBoard: noop, setShowKanban: noop, setShowFilesDrawer: noop, setCipherEmojis: noop, onClearComposer: noop,
    });
    if (!auth.session) return <div data-testid="rc9-logged-out">Logged out</div>;
    return <CoreMessageProvider value={createCoreMessageLookup("en", {})}>
      <TemplateWorkspace {...fixture} session={auth.session} apiFetch={auth.apiFetch}
        channels={chat.channels} activeChannelId={active} onSelectChannel={setActive}
        messages={chat.channelMsgs} cachedMessages={chat.messages} hasNewerByChannel={chat.hasNewerByChannel}
        directMessagePreviews={chat.directMessagePreviews} feedRef={chat.feedRef}
        feedContentRef={chat.feedContentRef} msgRefs={chat.msgRefs} />
    </CoreMessageProvider>;
  }
  const query = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const subtitle = (id: string) => query<HTMLElement>('[data-view="dm:' + id + '"] .nav-subtitle-text');
  const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) { if (condition()) return; await nextFrame(); }
    throw new Error("RC9 cold preview: " + label);
  };
  const pending = (id: string, token = sessionA.token) => requests.find(r => !r.done && r.token === token && r.path.includes("channel_id=" + id + "&"));
  const answer = (request: NonNullable<ReturnType<typeof pending>>, data: Record<string, unknown>, status = 200) => {
    request.done = true;
    request.resolve(new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } }));
  };
  try {
    const css = await originalFetch("/signed-widget-test-theme.css");
    if (!css.ok) throw new Error("Missing actual stylesheet");
    style.textContent = await css.text(); document.head.appendChild(style); document.body.appendChild(host);
    localStorage.removeItem("hc_web_session");
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      if (path.startsWith("/api/messages?") || path === "/api/rc9-fixture-401") {
        const token = new Headers(init?.headers).get("Authorization")?.replace(/^Bearer /, "") ?? "";
        return new Promise<Response>(resolve => requests.push({ path, token, signal: init?.signal, resolve, done: false }));
      }
      return originalFetch(input, init);
    }) as typeof fetch;
    root.render(<Fixture/>);
    await wait(() => !!auth && !!query('[data-testid="rc9-logged-out"]'), "logged-out mount");
    if (requests.length) throw new Error("Preview requests issued without session");
    auth.persistSession(sessionA); chat.setChannels(channelsA);
    await wait(() => !!pending("cold-bob") && !!pending("cold-empty") && !!pending("cold-denied"), "cold authorized requests");
    if (requests.length !== 3 || requests.some(r => !r.path.endsWith("&before_seq=0&limit=1") || r.token !== sessionA.token)) throw new Error("Preview request scope incorrect");
    const oldRequest = pending("cold-bob")!;
    // An event with only a message ID may affect a still-unknown in-flight preview.
    chat.invalidateDirectPreview({ messageId: "cold-bob-9" });
    answer(oldRequest, { messages: [wire("cold-bob", 9, "u-bob", "STALE_PREVIEW_NEVER_RENDER")] });
    await wait(() => !!pending("cold-bob") && pending("cold-bob") !== oldRequest, "stale snapshot requeued");
    if (host.textContent?.includes("STALE_PREVIEW_NEVER_RENDER")) throw new Error("Invalidated message appeared");
    // All three initial requests were in flight when an unknown message changed.
    answer(pending("cold-empty")!, { messages: [] });
    answer(pending("cold-denied")!, { error: "channel not found" }, 404);
    await wait(() => requests.length === 6 && !!pending("cold-empty") && !!pending("cold-denied"), "other in-flight requests requeued");
    answer(pending("cold-bob")!, { messages: [wire("cold-bob", 10, sessionA.userId, "COLD_AUTHENTICATED_TEXT")] });
    answer(pending("cold-empty")!, { messages: [] });
    answer(pending("cold-denied")!, { error: "channel not found" }, 404);
    await wait(() => subtitle("u-bob")?.textContent === "You: COLD_AUTHENTICATED_TEXT" &&
      subtitle("empty-peer")?.textContent === "No messages" &&
      chat.directMessagePreviews.get("cold-denied")?.status === "denied", "cold preview, authoritative empty and denial");
    if (!subtitle("u-bob").querySelector("strong.dm-preview-prefix") || chat.messages.length || chat.channelMsgs.length ||
        chat.hasMoreByChannel["cold-bob"] || chat.readUpToByChannelPeer["cold-bob"]) throw new Error("Preview changed main history/read receipts");
    const cached: ChatMessage = { message_id: "cached-denied", channel_id: "cold-denied", sender_user_id: "denied-peer",
      sender_device_id: "fixture-device", key_epoch: 1, seq: 100, created_at: 1700000100, text: "DENIED_CACHED_TEXT" };
    chat.setMessages([cached]);
    await wait(() => chat.messages.length === 1, "cache fixture");
    if (host.textContent?.includes("DENIED_CACHED_TEXT")) throw new Error("Denied cache shown");
    await nextFrame();
    const beforeLive = requests.length;
    const live = chat.decodeWireMessage(wire("cold-bob", 11, "u-bob", "LIVE_PREVIEW_WITHOUT_HTTP"), sessionA.bundle)!;
    chat.invalidateDirectPreview({ message: live });
    await wait(() => subtitle("u-bob")?.textContent === "LIVE_PREVIEW_WITHOUT_HTTP", "live event advances settled preview");
    chat.invalidateDirectPreview({ message: chat.decodeWireMessage(wire("cold-bob", 9, "u-bob", "STALE_PREVIEW_NEVER_RENDER"), sessionA.bundle)! });
    await nextFrame();
    if (requests.length !== beforeLive || subtitle("u-bob")?.textContent !== "LIVE_PREVIEW_WITHOUT_HTTP") {
      throw new Error("Live preview issued redundant history read or regressed");
    }
    const beforeOldMutation = requests.length;
    chat.invalidateDirectPreview({channelId:"cold-bob", messageId:"cold-bob-9"});
    await nextFrame();
    if (subtitle("u-bob")?.textContent !== "LIVE_PREVIEW_WITHOUT_HTTP" || requests.length !== beforeOldMutation) {
      throw new Error("Old message mutation displaced newer DM preview");
    }
    const expiresAt = Math.ceil(Date.now()/1000)+1;
    const expiringWire={...wire("cold-bob",12,"u-bob","EXPIRING_PREVIEW"),expires_at:expiresAt};
    const expiring=chat.decodeWireMessage(expiringWire,sessionA.bundle)!;
    if(expiring.expires_at!==expiresAt)throw Error("Wire decoder lost message expiry");
    chat.setMessages(prev=>[...prev,expiring]);
    chat.invalidateDirectPreview({message:expiring});
    await wait(()=>subtitle("u-bob")?.textContent==="EXPIRING_PREVIEW","live expiring snapshot rendered");
    await wait(()=>!!pending("cold-bob")&&subtitle("u-bob")?.textContent!=="EXPIRING_PREVIEW","expired snapshot hidden and refreshed");
    answer(pending("cold-bob")!,{messages:[expiringWire]});
    await wait(()=>chat.directMessagePreviews.get("cold-bob")?.status==="unavailable","expired HTTP response ignored");
    // The main cache can still contain the expired row; the sidebar must
    // not re-expose it or wait for an unrelated UI render.
    const cacheExpiry=Math.ceil(Date.now()/1000)+1;
    const cacheOnly=chat.decodeWireMessage({...wire("cold-bob",12,"u-bob","CACHE_EXPIRING_PREVIEW"),message_id:"cold-bob-12",expires_at:cacheExpiry},sessionA.bundle)!;
    chat.setMessages(prev=>[...prev.filter(m=>m.channel_id!=="cold-bob"),cacheOnly]);
    await wait(()=>subtitle("u-bob")?.textContent==="CACHE_EXPIRING_PREVIEW","cached expiring preview rendered");
    await wait(()=>subtitle("u-bob")?.textContent!=="CACHE_EXPIRING_PREVIEW","cached preview expires without network or input");
    if(host.textContent?.includes("EXPIRING_PREVIEW"))throw Error("Expired DM text remained visible");
    if(!chat.messages.some(m=>m.message_id===cacheOnly.message_id && m.expires_at===cacheExpiry))throw Error("Sidebar expiry unexpectedly changed the main history cache");
    chat.setMessages(prev=>prev.filter(m=>m.channel_id!=="cold-bob"));
    await wait(()=>!chat.messages.some(m=>m.channel_id==="cold-bob"),"cache fixture cleanup");
    // A deletion arrives after a history snapshot was read but before its
    // response reaches the client. A failed preview refresh cannot make
    // the deleted row reappear through the ordinary history cache.
    const raceHistory = chat.loadChannelMessages("cold-bob");
    await wait(() => !!pending("cold-bob") && pending("cold-bob")!.path.endsWith("limit=50"), "deletion-race history read");
    const staleHistory = pending("cold-bob")!;
    // This is the same callback path used by the message-delete handler.
    chat.invalidateDirectPreview({messageId:"cold-bob-15", channelId:"cold-bob", deleted:true});
    chat.invalidateDirectPreview({messageId:"cold-bob-16", deleted:true});
    chat.invalidateDirectPreview({messageId:"cold-empty-99", channelId:"cold-empty", deleted:true});
    chat.setMessages(prev => prev.filter(m => !["cold-bob-15","cold-bob-16"].includes(m.message_id)));
    await wait(() => requests.some(r => !r.done && r.path.includes("channel_id=cold-bob&") && r.path.endsWith("limit=1")), "deletion-race preview read");
    answer(staleHistory, { messages: [wire("cold-bob",14,"u-bob","UNAFFECTED_HISTORY_ROW"),
      wire("cold-bob",15,"u-bob","DELETED_HISTORY_MUST_NOT_RENDER"),
      wire("cold-bob",16,"u-bob","DELETED_UNKNOWN_CHANNEL_MUST_NOT_RENDER")],has_more:false });
    if(!await raceHistory) throw Error("Deletion race lost unaffected history");
    // The full-history conflict may requeue the first preview request.
    for(let i=0;i<2;i++){
      await wait(()=>!!pending("cold-bob"),"deletion-race replacement request");
      answer(pending("cold-bob")!,{error:"temporarily unavailable"},503);
      await nextFrame();await nextFrame();
    }
    await wait(()=>chat.directMessagePreviews.get("cold-bob")?.status==="unavailable","failed refresh");
    await wait(()=>chat.messages.some(m=>m.message_id==="cold-bob-14"),"unaffected cached message retained");
    if(chat.messages.some(m=>["cold-bob-15","cold-bob-16"].includes(m.message_id)) || subtitle("u-bob")?.textContent!=="UNAFFECTED_HISTORY_ROW" ||
      host.textContent?.includes("DELETED_HISTORY_MUST_NOT_RENDER") || host.textContent?.includes("DELETED_UNKNOWN_CHANNEL_MUST_NOT_RENDER"))throw Error("Deleted history row reappeared after concurrent deletion");
    chat.setMessages(prev=>prev.filter(m=>m.channel_id!=="cold-bob"));
    await wait(()=>!chat.messages.some(m=>m.channel_id==="cold-bob"),"deletion race fixture cleanup");
    // A pathological burst of delete events must not retain an unbounded
    // set or silently admit a response after the tracking bound is exceeded.
    const overflowHistory = chat.loadChannelMessages("general");
    await wait(()=>!!pending("general"),"deletion tracking bound history");
    for(let i=0;i<=MAX_CHAT_MESSAGES_PER_CHANNEL*4;i++){
      chat.invalidateDirectPreview({messageId:"general-deleted-"+i, channelId:"general", deleted:true});
    }
    answer(pending("general")!,{messages:[wire("general",20,"u-bob","OVERFLOW_HISTORY_MUST_NOT_RENDER")],has_more:false});
    if(await overflowHistory)throw Error("Incomplete deletion tracking accepted a history response");
    await nextFrame();
    if(chat.messages.some(m=>m.channel_id==="general"))throw Error("Overflow response entered cache");
    const freshHistory=chat.loadChannelMessages("general");
    await wait(()=>!!pending("general"),"fresh read after deletion tracking bound");
    answer(pending("general")!,{messages:[],has_more:false});
    if(!await freshHistory)throw Error("Deletion tracking bound blocked a fresh read");
    const beforeHistory = requests.length;
    const historyLoad = chat.loadChannelMessages("cold-bob");
    await wait(() => !!pending("cold-bob") && pending("cold-bob")!.path.endsWith("limit=50"), "full HTTP history read");
    answer(pending("cold-bob")!, { messages: [wire("cold-bob", 13, "u-bob", "HTTP_NEWEST_PREVIEW")], has_more:false });
    if(!await historyLoad) throw Error("Full history load failed");
    await wait(() => subtitle("u-bob")?.textContent === "HTTP_NEWEST_PREVIEW", "HTTP newest page advances preview");
    if(requests.length!==beforeHistory+1) throw Error("HTTP page generated redundant preview request");
    chat.setMessages(prev => prev.filter(m => m.message_id !== "cold-bob-13"));
    chat.invalidateDirectPreview({channelId:"cold-bob", messageId:"cold-bob-13"});
    await wait(() => !!pending("cold-bob"), "deleted preview reloaded");
    if (subtitle("u-bob")?.textContent === "HTTP_NEWEST_PREVIEW") throw new Error("Deleted snapshot remained visible");
    answer(pending("cold-bob")!, { messages: [] });
    await wait(() => subtitle("u-bob")?.textContent === "No messages", "delete refresh shows authoritative empty");
    await nextFrame();
    chat.invalidateDirectPreview({ message: chat.decodeWireMessage(wire("cold-bob", 12, "u-bob", "RETAIN_DURING_REFRESH"), sessionA.bundle)! });
    await wait(() => subtitle("u-bob")?.textContent === "RETAIN_DURING_REFRESH", "empty preview advances from live event");
    setConnected(true);
    await wait(() => !!pending("cold-bob") && !!pending("cold-empty") && !!pending("cold-denied"), "reconnect refresh");
    if (subtitle("u-bob")?.textContent !== "RETAIN_DURING_REFRESH" || subtitle("empty-peer")?.textContent !== "No messages" ||
        host.textContent?.includes("DENIED_CACHED_TEXT")) throw new Error("Same-session reconnect lost settled preview authority");
    answer(pending("cold-bob")!, { error: "temporarily unavailable" }, 503);
    await nextFrame(); await nextFrame();
    if (subtitle("u-bob")?.textContent !== "RETAIN_DURING_REFRESH") throw new Error("Transient refresh lost settled preview");
    const previous = requests.filter(r => !r.done && r.token === sessionA.token);
    // Start another old-token API response independently; 401 after replacement must not log out B.
    const stale401 = auth.apiFetch("/api/rc9-fixture-401").catch(() => undefined);
    await wait(() => requests.some(r => r.path === "/api/rc9-fixture-401" && !r.done), "old token request");
    auth.persistSession(sessionB);
    chat.setMessages([]); chat.setChannels(channelsB);
    await wait(() => !!pending("cold-bob", sessionB.token) && auth.session?.token === sessionB.token, "new account request");
    if (!subtitle("u-admin") || subtitle("u-admin").textContent?.includes("RETAIN_DURING_REFRESH") ||
        chat.directMessagePreviews.has("cold-bob")) throw new Error("Shared DM leaked previous account preview before its authorized response");
    if (previous.some(r => !r.signal?.aborted)) throw new Error("Previous session requests not aborted");
    for (const r of previous) {
      const id = new URL(r.path, location.href).searchParams.get("channel_id")!;
      answer(r, { messages: [wire(id, 99, sessionA.userId, "OLD_ACCOUNT_MUST_NOT_RENDER")] });
    }
    const old401 = requests.find(r => r.path === "/api/rc9-fixture-401" && !r.done)!;
    answer(old401, { error: "expired" }, 401);
    await stale401;
    if (chat.directMessagePreviews.has("cold-bob") || host.textContent?.includes("OLD_ACCOUNT_MUST_NOT_RENDER") ||
        subtitle("u-admin")?.textContent?.includes("RETAIN_DURING_REFRESH")) throw new Error("Shared DM leaked stale account response");
    answer(pending("cold-bob", sessionB.token)!, { messages: [wire("cold-bob", 14, sessionA.userId, "NEW_ACCOUNT_PREVIEW")] });
    await wait(() => subtitle("u-admin")?.textContent === "NEW_ACCOUNT_PREVIEW", "new account isolated shared DM preview");
    if (auth.session?.token !== sessionB.token || cleanupCalls !== 0 || host.textContent?.includes("OLD_ACCOUNT_MUST_NOT_RENDER") ||
        [...storageSnapshot(localStorage), ...storageSnapshot(sessionStorage)].some(([, value]) => /COLD_AUTHENTICATED_TEXT|NEW_ACCOUNT_PREVIEW|OLD_ACCOUNT_MUST_NOT_RENDER|LIVE_PREVIEW_WITHOUT_HTTP|RETAIN_DURING_REFRESH|EXPIRING_PREVIEW/.test(value))) {
      throw new Error("Stale session response or plaintext storage regression");
    }
    // A real 401 for the active token must retain the existing logout contract.
    const current401 = auth.apiFetch("/api/rc9-fixture-401").catch(() => undefined);
    await wait(() => requests.some(r => r.path === "/api/rc9-fixture-401" && !r.done), "current token request");
    answer(requests.find(r => r.path === "/api/rc9-fixture-401" && !r.done)!, { error: "expired" }, 401);
    await current401;
    await wait(() => !!query('[data-testid="rc9-logged-out"]') && auth.sessionRef.current === null && chat.directMessagePreviews.size === 0, "active 401 clears previews");
    if (Number(cleanupCalls) !== 1) throw new Error("Logout cleanup contract changed");
    return ["rc9-cold-dm-authorized-decryption-and-empty", "rc9-cold-dm-inflight-invalidation-and-denied-cache", "rc9-cold-dm-reconnect-and-account-switch", "rc9-preview-stale-and-current-401-authority", "rc9-preview-retention-and-live-event-deduplication", "rc9-preview-wire-and-cached-expiry", "rc9-preview-concurrent-history-deletion"];
  } finally {
    root.unmount(); host.remove(); style.remove(); window.fetch = originalFetch;
    localStorage.clear(); for (const [k,v] of savedLocal) localStorage.setItem(k,v);
    sessionStorage.clear(); for (const [k,v] of savedSession) sessionStorage.setItem(k,v);
    attrs.forEach((name, i) => savedAttrs[i] === null ? document.documentElement.removeAttribute(name) : document.documentElement.setAttribute(name, savedAttrs[i]!));
  }
}

// Called by the focused Chromium script with a real local HTTP server.
// No fake clock or aborted-fetch mock: the first three bodies really stall.
export async function runRC9PreviewDeadlineFlow() {
  const calls: {id:string;signal:AbortSignal}[] = [];
  const rejectedBodies = new Set<string>();
  let values: ReadonlyMap<string,DirectPreview> = new Map();
  const retained:DirectPreview={status:"ready",message:{
    message_id:"retained",channel_id:"a",sender_user_id:"fixture",seq:1,created_at:1700000000,text:"settled preview",
  }};
  const loader=createDirectPreviewLoader({
    channelIds:["a","b","c","d"],
    initialSnapshots:new Map<string,DirectPreview>([["a",retained],["b",{status:"denied"}]]),
    async load(id,signal) {
      calls.push({id,signal});
      const res=await fetch("/rc9-preview-deadline/"+id,{signal});
      try {
        return await res.json() as DirectPreview;
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError" && signal.aborted) rejectedBodies.add(id);
        throw error;
      }
    },
    onChange:next=>{values=next;},
  });
  const began=performance.now();
  try{
    loader.start();
    while(performance.now()-began<DIRECT_PREVIEW_REQUEST_TIMEOUT_MS+5000){
      if(values.get("d")?.status==="empty" && rejectedBodies.size===3)break;
      await new Promise<void>(r=>requestAnimationFrame(()=>r()));
    }
    if(calls.map(c=>c.id).join(",")!=="a,b,c,d"||
        !calls.slice(0,3).every(c=>c.signal.aborted && rejectedBodies.has(c.id))||
        calls[3].signal.aborted||values.get("a")!==retained||
        values.get("b")?.status!=="denied"||values.get("c")?.status!=="unavailable"||
        values.get("d")?.status!=="empty")throw Error("Real stalled body did not release preview queue with retained authority");
    return {elapsedMs:Math.round(performance.now()-began),abortedBodies:[...rejectedBodies].sort(),checks:["rc9-preview-deadline-real-stalled-http-bodies"]};
  }finally{loader.close();}
}
