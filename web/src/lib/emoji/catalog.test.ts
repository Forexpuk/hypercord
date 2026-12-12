import {describe,expect,it} from "vitest";
import {loadEmojiCatalog,searchEmoji} from "./catalog";

describe("approved Unicode Emoji 15.1 catalog",()=>{
  it("keeps all 3773 unique fully-qualified entries and the existing reaction byte limit",async()=>{
    const entries=await loadEmojiCatalog();
    expect(entries).toHaveLength(3773);
    expect(new Set(entries.map(e=>e.emoji)).size).toBe(3773);
    const reaction=searchEmoji(entries,"",true);
    expect(reaction).toHaveLength(3678);
    expect(reaction.every(e=>new TextEncoder().encode(e.emoji).byteLength<=32)).toBe(true);
    expect(entries.filter(e=>!e.reactionAllowed)).toHaveLength(95);
    expect(await loadEmojiCatalog()).toBe(entries);
  });
  it("searches unmounted entries, native emoji, multiple terms and legacy Russian aliases",async()=>{
    const entries=await loadEmojiCatalog();
    expect(searchEmoji(entries,"flag wales",false).map(e=>e.name)).toEqual(["flag: Wales"]);
    expect(searchEmoji(entries,"КОТ",true).some(e=>e.emoji==="🐱")).toBe(true);
    expect(searchEmoji(entries,"👍",false).length).toBeGreaterThan(1);
    expect(searchEmoji(entries,"no such emoji fixture",false)).toEqual([]);
  });
});
