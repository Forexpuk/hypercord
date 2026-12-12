import { describe, expect, it } from "vitest";
import { findDirectChannel, latestCachedDirectMessages, peerAudioStreamIds, updatePeerAudio } from "./workspace-peer-controls";
import type { ChatMessage } from "./chat-types";
import type { Channel } from "./app-types";

const dm: Channel = { channel_id: "dm-b", kind: "dm", name: "DM", allowed_users: ["self", "bob"], dm_peer_key: "bob:self" };
const message = (seq: number, patch: Partial<ChatMessage> = {}): ChatMessage => ({
  seq, message_id: String(seq), channel_id: dm.channel_id, sender_user_id: "bob",
  sender_device_id: "dev", key_epoch: 1, text: "hello", created_at: seq, ...patch,
});
describe("RC9 direct-message projection", () => {
  it("matches the exact authorized pair, not a substring or a conflicting membership", () => {
    expect(findDirectChannel([dm], "self", "bob")).toBe(dm);
    expect(findDirectChannel([dm], "self", "bo")).toBeUndefined();
    expect(findDirectChannel([dm], "other", "bob")).toBeUndefined();
    expect(findDirectChannel([{ ...dm, allowed_users: ["self", "eve"] }], "self", "bob")).toBeUndefined();
    expect(findDirectChannel([{ ...dm, allowed_users: undefined }], "self", "bob")).toBeDefined();
    expect(findDirectChannel([{ ...dm, allowed_users: ["self", "bob", "eve"] }], "self", "bob")).toBeUndefined();
  });
  it("uses only accessible DM cache entries, excludes deletes and incomplete newer windows", () => {
    const messages = [message(8), message(5), message(10, { deleted: true }),
      message(99, { channel_id: "public" }), message(100, { channel_id: "other-dm" })];
    expect([...latestCachedDirectMessages([dm], messages, "self", {}).values()].map(m => m.seq)).toEqual([8]);
    expect(latestCachedDirectMessages([dm], messages, "self", { "dm-b": true }).size).toBe(0);
    expect(latestCachedDirectMessages([dm], messages, "other", {}).size).toBe(0);
  });
  it("keeps only own pending messages when the latest confirmed window is missing", () => {
    const own = message(0, { sender_user_id: "self", created_at: 20, delivery_status: "sending" });
    const foreign = message(0, { sender_user_id: "bob", created_at: 30 });
    const rows = [message(8), own, foreign, message(0, { sender_user_id: "self", deleted: true, created_at: 40 })];
    expect(latestCachedDirectMessages([dm], rows, "self", {"dm-b":true}).get("dm-b")).toBe(own);
    expect(latestCachedDirectMessages([dm], rows, "other", {"dm-b":true}).size).toBe(0);
  });
  it("excludes expired messages before selecting the latest cached DM", () => {
    const older=message(7);
    const expiring=message(8,{expires_at:200});
    expect(latestCachedDirectMessages([dm],[older,expiring],"self",{},199999).get("dm-b")).toBe(expiring);
    expect(latestCachedDirectMessages([dm],[older,expiring],"self",{},200000).get("dm-b")).toBe(older);
  });
  it("prefers pending conversation order over a tied confirmed timestamp", () => {
    const confirmed = message(8, { created_at: 20 });
    const pending = message(0, { sender_user_id: "self", created_at: 20, delivery_status: "sending" });
    const later = { ...pending, message_id: "later-pending" };
    expect(latestCachedDirectMessages([dm], [confirmed, pending], "self", {}).get("dm-b")).toBe(pending);
    expect(latestCachedDirectMessages([dm], [pending, confirmed], "self", {}).get("dm-b")).toBe(pending);
    expect(latestCachedDirectMessages([dm], [pending, later], "self", {}).get("dm-b")).toBe(later);
    const confirmedLater = message(9, { created_at: 19 });
    expect(latestCachedDirectMessages([dm], [confirmed, confirmedLater], "self", {}).get("dm-b")).toBe(confirmedLater);
  });
  it("allows a newer pending local message to appear without inventing a sequence", () => {
    const own = message(0, { sender_user_id: "self", created_at: 20, delivery_status: "sending" });
    expect(latestCachedDirectMessages([dm], [message(8), own, message(6)], "self", {}).get("dm-b")).toBe(own);
  });
});

describe("RC9 participant-local audio", () => {
  const stream = (id: string, live = true) => ({
    id, stream: { getAudioTracks: () => [{ readyState: live ? "live" : "ended" } as MediaStreamTrack] },
  });
  const streams = [stream("a"), stream("b"), stream("c"), stream("bob"), stream("ended", false)];
  const meta = { a: { userId: "bob", deviceId: "1" }, b: { userId: "bob", deviceId: "2" }, c: { userId: "eve", deviceId: "3" } };
  it("only controls live streams of the chosen peer; SFU requires exact metadata", () => {
    expect(peerAudioStreamIds("bob", "self", true, null, streams, meta)).toEqual(["a", "b"]);
    expect(peerAudioStreamIds("self", "self", true, null, streams, meta)).toEqual([]);
    expect(peerAudioStreamIds("bob", "self", false, null, streams, meta)).toEqual([]);
    expect(peerAudioStreamIds("bob", "self", true, "bob", streams, meta)).toEqual(["a", "b", "bob"]);
    expect(peerAudioStreamIds("eve", "self", true, "bob", streams, meta)).toEqual([]);
  });
  it("updates every selected stream only, keeps volume through mute/unmute and ignores invalid numbers", () => {
    const original = { a: { volume: 0.3, muted: false }, c: { volume: 0.8, muted: false } };
    const muted = updatePeerAudio(original, ["a", "b"], { muted: true });
    expect(muted).toEqual({ a: { volume: 0.3, muted: true }, b: { volume: 1, muted: true }, c: original.c });
    const quiet = updatePeerAudio(muted, ["a", "b"], { volume: 0.4 });
    expect(updatePeerAudio(quiet, ["a", "b"], { muted: false })).toEqual({
      a: { volume: 0.4, muted: false }, b: { volume: 0.4, muted: false }, c: original.c,
    });
    expect(updatePeerAudio(original, ["a"], { volume: NaN })).toBe(original);
    expect(original.a.volume).toBe(0.3);
  });
});
