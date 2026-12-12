/** Unicode Emoji 15.1, fully-qualified entries only. See public/emoji/LICENSE.txt. */
export type EmojiEntry = {emoji: string; name: string; search: string; reactionAllowed: boolean};

const aliases: Record<string,string> = {
  "😀":"улыбка весело smile happy", "😂":"смех ржу слёзы lol", "🤣":"смех ржу rofl",
  "👍":"палец вверх лайк класс thumbsup", "👎":"палец вниз дизлайк thumbsdown",
  "❤️":"сердце любовь heart", "🔥":"огонь пламя fire", "😮":"удивление вау wow",
  "🎉":"праздник поздравляю party", "🙏":"спасибо молитва pray", "💀":"череп skull",
  "🤔":"думаю think", "👀":"глаза смотрю", "😭":"плач грусть", "🐱":"кот кошка cat",
  "🐈":"кот кошка cat", "🐕":"пёс собака dog", "🚗":"авто машина car",
  "🥶":"холод мороз", "✅":"галочка да", "❌":"крест нет", "🤝":"рукопожатие",
  "💯":"сто", "💩":"какашка poop doodoo", "🚀":"ракета rocket",
};
let loading: Promise<readonly EmojiEntry[]> | undefined;
export function loadEmojiCatalog(): Promise<readonly EmojiEntry[]> {
  // Keep the 15.1 index out of the initial workspace bundle. Share a
  // successful load across both pickers; allow retry after import failure.
  return loading ??= import("./emoji-15.1.json").then(({default: groups}) => {
    const encoder = new TextEncoder();
    return Object.entries(groups).flatMap(([group,items]) => items.map(([emoji,name]) => ({
      emoji, name, search: [emoji,name,group,aliases[emoji] ?? ""].join(" ").toLowerCase(),
      // Existing server msg.react contract limits UTF-8 payload to 32 bytes.
      reactionAllowed: encoder.encode(emoji).byteLength <= 32,
    })));
  }).catch(error => { loading = undefined; throw error; });
}
export function searchEmoji(catalog: readonly EmojiEntry[], query: string, reaction: boolean): EmojiEntry[] {
  const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return catalog.filter(e=>(!reaction||e.reactionAllowed)&&words.every(word=>e.search.includes(word)));
}
