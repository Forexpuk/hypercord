import { describe, expect, it, vi } from "vitest";
import { chooseDirectPreview, createDirectPreviewLoader, DIRECT_PREVIEW_REQUEST_TIMEOUT_MS, decodeDirectPreviewResponse, directPreviewChannelIds, previewMessage, type DirectPreview } from "./direct-message-previews";
import type { ChatMessage } from "./chat-types";
import type { Channel } from "./app-types";

const dm = (id: string, a = "self", b = "peer"): Channel => ({ channel_id: id, name: "DM", kind: "dm", allowed_users: [a, b] });
const message = (channel = "a", seq = 5, patch: Partial<ChatMessage> = {}): ChatMessage => ({
  message_id: "m-" + channel + "-" + seq, channel_id: channel, seq, sender_user_id: "peer",
  sender_device_id: "dev", key_epoch: 1, text: "hello", created_at: seq, ...patch,
});
const ready = (channel: string, seq = 5): DirectPreview => ({ status: "ready", message: previewMessage(message(channel, seq)) });
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
describe("direct preview authority and projection", () => {
  it("only requests exact self-member DM pairs", () => {
    expect(directPreviewChannelIds([dm("a"), dm("b", "other", "peer"),
      { ...dm("c"), kind: "text" }, { ...dm("d"), dm_peer_key: "self:other" }, dm("a")], "self")).toEqual(["a"]);
  });
  it("requires a single matching response and never retains file encryption keys", () => {
    const m = message("a", 5, { file_key: "fixture-not-for-preview", file_name: "test.txt" });
    const decode = vi.fn(() => m);
    expect(decodeDirectPreviewResponse({ messages: [m] }, "a", decode)).toEqual({ status: "ready", message: previewMessage(m) });
    expect(previewMessage(m)).not.toHaveProperty("file_key");
    expect(decodeDirectPreviewResponse({ messages: [] }, "a", decode)).toEqual({ status: "empty" });
    expect(decodeDirectPreviewResponse({ messages: [m] }, "b", decode)).toEqual({ status: "unavailable" });
    expect(decodeDirectPreviewResponse({ messages: [m, m] }, "a", decode)).toEqual({ status: "unavailable" });
    expect(decodeDirectPreviewResponse({}, "a", decode)).toEqual({ status: "unavailable" });
    expect(decodeDirectPreviewResponse({ messages: [m] }, "a", () => null)).toEqual({ status: "unavailable" });
    expect(decode).toHaveBeenCalledTimes(1);
  });
  it("prefers authoritative empty/latest data to stale confirmed cache and never displays denied content", () => {
    const stale = message("a", 99);
    const pending = message("a", 0, { sender_user_id: "self", created_at: 100, delivery_status: "sending" });
    expect(chooseDirectPreview(stale, ready("a"), "self")).toEqual(ready("a"));
    expect(chooseDirectPreview(stale, { status: "empty" }, "self")).toEqual({ status: "empty" });
    expect(chooseDirectPreview(pending, { status: "empty" }, "self")).toEqual({ status: "ready", message: previewMessage(pending) });
    expect(chooseDirectPreview(stale, { status: "denied" }, "self")).toEqual({ status: "denied" });
    expect(chooseDirectPreview(stale, undefined, "self")).toEqual({ status: "ready", message: previewMessage(stale) });
  });
});
describe("bounded session preview loader", () => {
  it("limits concurrency, deduplicates, ignores stale edited/deleted snapshots and cancels outstanding requests", async () => {
    const calls: { id: string; signal: AbortSignal; resolve: (value: DirectPreview) => void }[] = [];
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const publish = vi.fn((next: ReadonlyMap<string, DirectPreview>) => { visible = next; });
    const loader = createDirectPreviewLoader({
      channelIds: ["a", "b", "c", "d", "a"],
      load: (id, signal) => new Promise(resolve => calls.push({ id, signal, resolve })),
      onChange: publish,
    });
    loader.start();
    await flush();
    expect(calls.map(c => c.id)).toEqual(["a", "b", "c"]);
    loader.invalidate({ channelId: "not-authorized" });
    loader.invalidate({ channelId: "a" });
    loader.invalidate({ channelId: "a" });
    calls[0].resolve(ready("a", 9));
    await flush();
    expect(visible.has("a")).toBe(false);
    expect(calls.map(c => c.id)).toEqual(["a", "b", "c", "d"]);
    calls[1].resolve(ready("b", 7));
    await flush();
    expect(calls[4].id).toBe("a");
    expect(visible.get("b")).toEqual(ready("b", 7));
    // An edit/delete event only carries a message ID. Known snapshots and
    // unknown in-flight snapshots must be invalidated before completion.
    loader.invalidate({ messageId: "m-b-7" });
    expect(visible.has("b")).toBe(false);
    calls[2].resolve(ready("c"));
    calls[3].resolve(ready("d"));
    calls[4].resolve(ready("a", 10));
    await flush();
    expect(visible.size).toBe(0);
    expect(calls.slice(5).map(c => c.id)).toEqual(["c", "d", "a"]);
    const beforeClose = publish.mock.calls.length;
    loader.close();
    expect(calls.slice(5).every(c => c.signal.aborted)).toBe(true);
    for (const call of calls.slice(5)) call.resolve(ready(call.id));
    await flush();
    expect(publish.mock.calls.length).toBe(beforeClose);
    expect(calls.length).toBe(8);
  });
  it("keeps a previous denial through unsuccessful revalidation", async () => {
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const load = vi.fn(async () => ({ status: "unavailable" } as const));
    const loader = createDirectPreviewLoader({ channelIds: ["a"], initialSnapshots: new Map([["a", {status: "denied"}], ["removed", {status: "denied"}]]),
      load, onChange: values => { visible = values; } });
    loader.start(); await flush();
    expect(visible.get("a")).toEqual({ status: "denied" });
    expect(visible.has("removed")).toBe(false);
    loader.invalidate({ channelId: "a" }); await flush();
    expect(visible.get("a")).toEqual({ status: "denied" });
    loader.close();
  });

  it("retains settled same-session snapshots through unsuccessful refresh, replaces them on denial", async () => {
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const load = vi.fn(async (_id: string): Promise<DirectPreview> => ({ status: "unavailable" }));
    const loader = createDirectPreviewLoader({ channelIds: ["a", "b"], initialSnapshots: new Map([
      ["a", ready("a")], ["b", {status: "empty"}], ["removed", ready("removed")],
    ]), load, onChange: values => { visible = values; } });
    loader.start(); await flush();
    expect(visible.get("a")).toEqual(ready("a"));
    expect(visible.get("b")).toEqual({status: "empty"});
    expect(visible.has("removed")).toBe(false);
    load.mockResolvedValueOnce({status: "denied"});
    loader.invalidate({channelId: "a"}); await flush();
    expect(visible.get("a")).toEqual({status: "denied"});
    loader.close();
  });
  it("advances only settled authorized snapshots with newer confirmed events, without history reads", async () => {
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const load = vi.fn(async (id: string): Promise<DirectPreview> => id === "b" ? {status: "denied"} : ready(id, 5));
    const loader = createDirectPreviewLoader({channelIds: ["a", "b"], load, onChange: values => { visible = values; }});
    loader.start(); await flush();
    loader.invalidate({message: message("a", 9)});
    expect(visible.get("a")).toEqual(ready("a", 9));
    loader.invalidate({message: message("a", 7)});
    loader.invalidate({message: message("outside", 99)});
    expect(visible.get("a")).toEqual(ready("a", 9));
    expect(visible.has("outside")).toBe(false);
    expect(load).toHaveBeenCalledTimes(2);
    loader.invalidate({message: message("b", 12)}); await flush();
    expect(load).toHaveBeenCalledTimes(3);
    expect(visible.get("b")).toEqual({status: "denied"});
    loader.close();
  });
  it("retains a settled snapshot when a live event supersedes an unfinished refresh", async () => {
    const calls: ((value: DirectPreview) => void)[] = [];
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const loader = createDirectPreviewLoader({
      channelIds: ["a"], initialSnapshots: new Map([["a", ready("a",10)]]),
      load: () => new Promise(resolve => calls.push(resolve)),
      onChange: values => { visible = values; },
    });
    try {
      loader.start(); await flush();
      loader.invalidate({message: message("a",11)});
      expect(visible.get("a")).toEqual(ready("a",10));
      calls[0](ready("a",9)); await flush();
      expect(calls).toHaveLength(2);
      expect(visible.get("a")).toEqual(ready("a",10));
      calls[1]({status:"unavailable"}); await flush();
      expect(visible.get("a")).toEqual(ready("a",10));
      loader.invalidate({revalidateChannelId:"a"}); await flush();
      loader.invalidate({message:message("a",12)});
      calls[2](ready("a",12)); await flush();
      calls[3]({status:"denied"}); await flush();
      expect(visible.get("a")).toEqual({status:"denied"});
    } finally { loader.close(); }
  });
  it("does not bypass pending authorization with a live event", async () => {
    const calls: ((value: DirectPreview) => void)[] = [];
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const loader = createDirectPreviewLoader({
      channelIds: ["a"], load: () => new Promise(resolve => calls.push(resolve)),
      onChange: values => { visible = values; },
    });
    loader.start(); await flush();
    loader.invalidate({message: message("a", 9)});
    expect(visible.has("a")).toBe(false);
    calls[0](ready("a", 8)); await flush();
    expect(visible.has("a")).toBe(false);
    expect(calls).toHaveLength(2);
    calls[1]({status: "denied"}); await flush();
    expect(visible.get("a")).toEqual({status: "denied"});
    loader.close();
  });
  it("accepts authoritative newest HTTP history without an extra read and handles an empty page", async () => {
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const load = vi.fn(async (id:string):Promise<DirectPreview> => ready(id,5));
    const loader=createDirectPreviewLoader({channelIds:["a"],load,onChange:values=>{visible=values;}});
    loader.start();await flush();
    loader.beginHistory("a")(ready("a",6));
    expect(visible.get("a")).toEqual(ready("a",6));
    loader.beginHistory("a")({status:"empty"});
    expect(visible.get("a")).toEqual({status:"empty"});
    loader.beginHistory("unauthorized")(ready("unauthorized"));
    expect(visible.has("unauthorized")).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
    loader.close();
  });
  it("reconciles instead of overwriting newer live events or resurrecting deleted snapshots",async()=>{
    let visible:ReadonlyMap<string,DirectPreview>=new Map();
    const load=vi.fn(async(id:string):Promise<DirectPreview>=>ready(id,5));
    const loader=createDirectPreviewLoader({channelIds:["a"],load,onChange:values=>{visible=values;}});
    loader.start();await flush();
    const old=loader.beginHistory("a");
    loader.invalidate({message:message("a",9)});
    load.mockResolvedValueOnce(ready("a",9));
    old(ready("a",6));
    expect(visible.get("a")).toEqual(ready("a",9));
    await flush();
    expect(visible.get("a")).toEqual(ready("a",9));
    expect(load).toHaveBeenCalledTimes(2);
    const deleted=loader.beginHistory("a");
    load.mockResolvedValue({status:"empty"});
    loader.invalidate({messageId:"m-a-9"});
    deleted(ready("a",9));
    expect(visible.get("a")).toBeUndefined();
    await vi.waitFor(() => {
      expect(load.mock.calls.length).toBe(4);
      expect(visible.get("a")).toEqual({status:"empty"});
    });
    loader.close();
  });
  it("refreshes only a matching authorized conversation after a settled message event", async () => {
    const load = vi.fn(async (id: string) => ready(id, 1));
    const loader = createDirectPreviewLoader({ channelIds: ["a", "b"], load, onChange: vi.fn() });
    loader.start(); await flush();
    loader.invalidate({ messageId: "unrelated" }); await flush();
    expect(load).toHaveBeenCalledTimes(2);
    loader.invalidate({ messageId: "m-a-1" }); await flush();
    expect(load).toHaveBeenCalledTimes(3);
    expect(load.mock.calls[2][0]).toBe("a");
    loader.close();
  });
});


describe("preview request deadline and pending history authority", () => {
  it("releases stalled requests, aborts body reads, retains settled authority and ignores late completion", async () => {
    vi.useFakeTimers();
    const calls: { id: string; signal: AbortSignal; resolve: (value: DirectPreview) => void }[] = [];
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const loader = createDirectPreviewLoader({
      channelIds: ["a", "b", "c", "d"],
      initialSnapshots: new Map([["a", ready("a")], ["b", {status:"denied"}]]),
      load: (id, signal) => new Promise(resolve => calls.push({id, signal, resolve})),
      onChange: values => { visible = values; },
    });
    try {
      loader.start();
      await flush();
      expect(calls.map(c => c.id)).toEqual(["a","b","c"]);
      await vi.advanceTimersByTimeAsync(DIRECT_PREVIEW_REQUEST_TIMEOUT_MS - 1);
      expect(calls).toHaveLength(3);
      expect(calls.some(c => c.signal.aborted)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls.slice(0,3).every(c => c.signal.aborted)).toBe(true);
      expect(calls.map(c=>c.id)).toEqual(["a","b","c","d"]);
      expect(visible.get("a")).toEqual(ready("a"));
      expect(visible.get("b")).toEqual({status:"denied"});
      expect(visible.get("c")).toEqual({status:"unavailable"});
      calls[0].resolve(ready("a",99));
      calls[1].resolve(ready("b",99));
      calls[3].resolve(ready("d",7));
      await flush();
      expect(visible.get("a")).toEqual(ready("a"));
      expect(visible.get("b")).toEqual({status:"denied"});
      expect(visible.get("d")).toEqual(ready("d",7));
      expect(vi.getTimerCount()).toBe(0);
      loader.invalidate({revalidateChannelId:"d"});
      await flush();
      expect(vi.getTimerCount()).toBe(1);
      loader.close();
      await flush();
      expect(calls[4].signal.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      loader.close();
      vi.useRealTimers();
    }
  });

  it("does not commit an unseen deleted message from pending full history over a settled empty snapshot", async () => {
    let visible: ReadonlyMap<string, DirectPreview> = new Map();
    const load = vi.fn(async (): Promise<DirectPreview> => ({status:"empty"}));
    const loader = createDirectPreviewLoader({channelIds:["a"],load,onChange:values=>{visible=values;}});
    try {
      loader.start(); await flush();
      expect(visible.get("a")).toEqual({status:"empty"});
      const pendingHistory = loader.beginHistory("a");
      loader.invalidate({messageId:"m-a-8"});
      pendingHistory(ready("a",8));
      expect(visible.get("a")).toEqual({status:"empty"});
      await flush();
      expect(load).toHaveBeenCalledTimes(2);
      expect(visible.get("a")).toEqual({status:"empty"});
    } finally { loader.close(); }
  });
});

describe("message-specific preview invalidation", () => {
  it("keeps the settled newest preview when an older known message changes", async () => {
    let visible: ReadonlyMap<string,DirectPreview> = new Map();
    const load = vi.fn(async (id:string):Promise<DirectPreview> => ready(id,10));
    const loader=createDirectPreviewLoader({channelIds:["a","b"],load,onChange:v=>{visible=v;}});
    try {
      loader.start(); await flush();
      loader.invalidate({channelId:"a",messageId:"m-a-5"});
      expect(visible.get("a")).toEqual(ready("a",10));
      await flush();
      expect(load).toHaveBeenCalledTimes(2);
      loader.invalidate({channelId:"outside",messageId:"m-a-10"});
      expect(visible.get("a")).toEqual(ready("a",10));
      load.mockResolvedValueOnce({status:"empty"});
      loader.invalidate({channelId:"a",messageId:"m-a-10"});
      expect(visible.get("a")).toBeUndefined();
      await vi.waitFor(()=>expect(visible.get("a")).toEqual({status:"empty"}));
      expect(visible.get("b")).toEqual(ready("b",10));
    } finally {loader.close();}
  });

  it("supersedes conflicting reads without dropping a different settled snapshot",async()=>{
    const retained = new Map<string, DirectPreview>([["a",ready("a",10)],["b",ready("b",20)]]);
    // The production hook publishes retained snapshots before starting reads.
    let visible: ReadonlyMap<string,DirectPreview> = retained;
    const requests: {id:string;resolve:(p:DirectPreview)=>void}[]=[];
    const loader=createDirectPreviewLoader({channelIds:["a","b"],initialSnapshots:retained,
      load:id=>new Promise(resolve=>requests.push({id,resolve})),onChange:v=>{visible=v;}});
    try {
      loader.start();await flush();
      const pendingHistory=loader.beginHistory("a");
      loader.invalidate({channelId:"a",messageId:"m-a-5"});
      expect(visible.get("a")).toEqual(ready("a",10));
      pendingHistory(ready("a",5));
      expect(visible.get("a")).toEqual(ready("a",10));
      requests[0].resolve(ready("a",5));requests[1].resolve(ready("b",21));
      await vi.waitFor(()=>expect(requests).toHaveLength(3));
      expect(requests[2].id).toBe("a");
      requests[2].resolve({status:"unavailable"});
      await flush();
      expect(visible.get("a")).toEqual(ready("a",10));
      expect(visible.get("b")).toEqual(ready("b",21));
    } finally {loader.close();}
  });

  it("invalidates a pending full-history projection without a queued preview read",async()=>{
    let visible: ReadonlyMap<string,DirectPreview> = new Map();
    const load=vi.fn(async ():Promise<DirectPreview>=>({status:"empty"}));
    const loader=createDirectPreviewLoader({channelIds:["a"],load,onChange:v=>{visible=v;}});
    try {
      loader.start();await flush();
      const pendingHistory=loader.beginHistory("a");
      loader.invalidate({channelId:"a",messageId:"m-a-8"});
      expect(load).toHaveBeenCalledTimes(1);
      pendingHistory(ready("a",8));
      expect(visible.get("a")).toEqual({status:"empty"});
      await vi.waitFor(()=>expect(load).toHaveBeenCalledTimes(2));
      await flush();
      expect(visible.get("a")).toEqual({status:"empty"});
    } finally {loader.close();}
  });
});

describe("DM preview expiry", () => {
  it("retains the wire expiry and rejects expired or malformed explicit deadlines", () => {
    const now = Math.floor(Date.now()/1000);
    const m=message("a",8);
    const decode=vi.fn(()=>m);
    const future=decodeDirectPreviewResponse({messages:[{...m,expires_at:now+60}]},"a",decode);
    expect(future).toMatchObject({status:"ready",message:{expires_at:now+60}});
    expect(decodeDirectPreviewResponse({messages:[{...m,expires_at:now}]},"a",decode)).toEqual({status:"unavailable"});
    expect(decodeDirectPreviewResponse({messages:[{...m,expires_at:"invalid"}]},"a",decode)).toEqual({status:"unavailable"});
    expect(decodeDirectPreviewResponse({messages:[{...m,expires_at:null}]},"a",decode)).toEqual(ready("a",8));
    expect(decode).toHaveBeenCalledTimes(2);
  });
  it("never displays an expired cached or snapshot message, even if a timer has not run",()=>{
    const now=Math.floor(Date.now()/1000);
    const expired=message("a",10,{expires_at:now});
    const snapshot:DirectPreview={status:"ready",message:previewMessage(expired)};
    expect(chooseDirectPreview(expired,snapshot,"self")).toEqual({status:"unavailable"});
    const older=message("a",9);
    expect(chooseDirectPreview(older,snapshot,"self")).toEqual(ready("a",9));
    expect(chooseDirectPreview(expired,{status:"denied"},"self")).toEqual({status:"denied"});
  });
  it("expires settled text at the deadline, refreshes once and ignores expired late responses",async()=>{
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const expiry=1_800_000_002;
    const expiring:DirectPreview={status:"ready",message:previewMessage(message("a",10,{expires_at:expiry}))};
    let visible:ReadonlyMap<string,DirectPreview>=new Map();
    const load=vi.fn(async ():Promise<DirectPreview>=>expiring);
    const loader=createDirectPreviewLoader({channelIds:["a"],load,onChange:v=>{visible=v;}});
    try{
      loader.start();await flush();
      expect(visible.get("a")).toEqual(expiring);
      await vi.advanceTimersByTimeAsync(1999);
      expect(visible.get("a")).toEqual(expiring);
      expect(load).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(visible.get("a")).toEqual({status:"unavailable"});
      expect(load).toHaveBeenCalledTimes(2);
      loader.invalidate({message:message("a",11,{expires_at:expiry})});
      await vi.advanceTimersByTimeAsync(60000);
      expect(load).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    }finally{loader.close();vi.useRealTimers();}
  });
  it("rechecks on resume, rejects expired initial snapshots and cancels the expiry timer on close",async()=>{
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    const expiring:DirectPreview={status:"ready",message:previewMessage(message("a",10,{expires_at:1_800_000_003}))};
    const expired:DirectPreview={status:"ready",message:previewMessage(message("b",20,{expires_at:1_799_999_999}))};
    let visible:ReadonlyMap<string,DirectPreview>=new Map();
    const load=vi.fn(async ():Promise<DirectPreview>=>({status:"unavailable"}));
    const loader=createDirectPreviewLoader({channelIds:["a","b"],initialSnapshots:new Map([["a",expiring],["b",expired]]),load,onChange:v=>{visible=v;}});
    try{
      loader.start();await flush();
      expect(visible.get("a")).toEqual(expiring);
      expect(visible.get("b")).toEqual({status:"unavailable"});
      vi.setSystemTime(1_800_000_004_000);
      loader.expire();await flush();
      expect(visible.get("a")).toEqual({status:"unavailable"});
      expect(visible.get("b")).toEqual({status:"unavailable"});
      load.mockResolvedValueOnce({status:"ready",message:previewMessage(message("a",11,{expires_at:1_800_000_030}))});
      loader.invalidate({revalidateChannelId:"a"});await flush();
      expect(visible.get("a")?.status).toBe("ready");
      expect(vi.getTimerCount()).toBe(1);
      loader.close();await flush();
      expect(vi.getTimerCount()).toBe(0);
    }finally{loader.close();vi.useRealTimers();}
  });
});
