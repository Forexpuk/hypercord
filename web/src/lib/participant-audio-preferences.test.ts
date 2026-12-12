import { describe, expect, it } from "vitest";
import {
  applyParticipantAudioChange, changeParticipantAudioPrefs, effectiveStreamAudioPrefs,
  participantAudioStorageKey, parseAudioPreference, readParticipantAudioPrefs, resolveStreamOwners,
} from "./participant-audio-preferences";

const pref = (volume: number, muted = false) => ({ volume, muted });
describe("participant-local audio preferences", () => {
  it("validates persisted preferences, bounds their count and scopes storage to exact local accounts", () => {
    const values = readParticipantAudioPrefs(JSON.stringify([
      ["self", pref(.2, true)], ["bob", pref(.37, true)], ["__proto__", pref(.8)], ["bad", { volume: 2, muted: false }],
      ["bad2", { volume: 0.1, muted: "false" }],
    ]), "self");
    expect([...values]).toEqual([["bob", pref(.37, true)], ["__proto__", pref(.8)]]);
    expect(readParticipantAudioPrefs("{bad", "self").size).toBe(0);
    expect(parseAudioPreference({ volume: NaN, muted: false })).toBeUndefined();
    expect(participantAudioStorageKey("alice:one")).not.toBe(participantAudioStorageKey("alice%3Aone"));
    const many = Array.from({ length: 205 }, (_, i) => ["p" + i, pref(.4)]);
    expect(readParticipantAudioPrefs(JSON.stringify(many), "self").size).toBe(200);
    expect(readParticipantAudioPrefs(JSON.stringify(many), "self").has("p4")).toBe(false);
  });
  it("preserves independent volume/mute and rejects self/invalid updates", () => {
    const old = new Map([["bob", pref(.37)]]);
    const muted = changeParticipantAudioPrefs(old, "self", "bob", { muted: true })!;
    expect(muted.get("bob")).toEqual(pref(.37, true));
    expect(old.get("bob")).toEqual(pref(.37));
    expect(changeParticipantAudioPrefs(muted, "self", "bob", { volume: 1.5 })?.get("bob")).toEqual(pref(1, true));
    expect(changeParticipantAudioPrefs(muted, "self", "self", { muted: true })).toBeUndefined();
    expect(changeParticipantAudioPrefs(muted, "self", "bob", { volume: NaN })).toBeUndefined();
  });
  it("uses explicit metadata or exact direct peer, never a stream-ID guess", () => {
    const ids = ["bob", "s1", "s2", "self"];
    const metadata = { s1: { userId: "bob" }, s2: { userId: "eve" }, self: { userId: "self" } };
    expect([...resolveStreamOwners(ids, "self", true, null, metadata)]).toEqual([["s1", "bob"], ["s2", "eve"]]);
    expect([...resolveStreamOwners(ids, "self", true, "bob", metadata)]).toEqual([["bob", "bob"], ["s1", "bob"]]);
    expect(resolveStreamOwners(ids, "self", false, "bob", metadata).size).toBe(0);
    expect(resolveStreamOwners(ids, null, true, "bob", metadata).size).toBe(0);
  });
  it("applies saved preferences before playback, retains current overrides, and rejects owner reuse", () => {
    const peers = new Map([["bob", pref(.37, true)], ["eve", pref(.8)]]);
    const overrides = new Map([["old", { owner: "bob", pref: pref(.2) }]]);
    const ids = ["old", "new", "unknown"];
    const owners = new Map([["old", "bob"], ["new", "bob"]]);
    expect(effectiveStreamAudioPrefs(ids, owners, peers, overrides)).toEqual({
      old: pref(.2, true), new: pref(.37, true), unknown: pref(1, true),
    });
    const updated = applyParticipantAudioChange(overrides, owners, "bob", { volume: .5 });
    expect(updated.get("old")).toEqual({ owner: "bob", pref: pref(.5) });
    expect(effectiveStreamAudioPrefs(["old"], new Map([["old", "eve"]]), peers, overrides)).toEqual({ old: pref(.8) });
  });
});
