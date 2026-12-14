import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmojiPicker } from "./EmojiPicker";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";

describe("EmojiPicker localization", () => {
  it("renders English, partial Japanese fallback and legacy Russian headings and placeholder", () => {
    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <EmojiPicker onSelect={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("Choose emoji");
    expect(enHtml).toContain('placeholder="Search emoji..."');
    expect(enHtml).toContain("Frequently used");
    expect(enHtml).toContain("Emotions");
    expect(enHtml).toContain("Gestures");
    expect(enHtml).toContain("Symbols &amp; hearts");
    expect(enHtml).toContain("Food &amp; animals");
    expect(enHtml).toContain("Objects &amp; games");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ja", { ja: { "emojiPicker.title": "絵文字を選択", "emojiPicker.category.emotions": "感情" } })}>
        <EmojiPicker onSelect={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain("絵文字を選択");
    expect(jaHtml).toContain("感情");
    expect(jaHtml).toContain("Gestures");

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <EmojiPicker onSelect={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain("Выбор эмодзи");
    expect(ruHtml).toContain('placeholder="Поиск эмодзи..."');
    expect(ruHtml).toContain("Часто используемые");
    expect(ruHtml).toContain("Символы и сердца");
  });
});
