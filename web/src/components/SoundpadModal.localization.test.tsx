import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SoundpadModal } from "./SoundpadModal";

describe("LOC-06 SoundpadModal module-owned localization", () => {
  it("renders English baseline, falls back to English for unsupported locales, and preserves Russian compatibility", () => {
    const baseProps = {
      isOpen: true,
      token: "synthetic-token",
      onPlay: () => {},
      onClose: () => {},
    };

    const defaultHtml = renderToStaticMarkup(<SoundpadModal {...baseProps} />);
    expect(defaultHtml).toContain("Soundpad (shared in room)");
    expect(defaultHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const enHtml = renderToStaticMarkup(<SoundpadModal {...baseProps} locale="en" />);
    expect(enHtml).toContain("Soundpad (shared in room)");
    expect(enHtml).toContain('aria-label="Close Soundpad"');
    expect(enHtml).toContain("Built-in sounds");
    expect(enHtml).toContain("👏 Applause");
    expect(enHtml).toContain("Custom sounds on server");
    expect(enHtml).toContain("No uploaded sounds yet");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    // Unsupported locale falls back strictly to module's embedded English
    const jaHtml = renderToStaticMarkup(<SoundpadModal {...baseProps} locale="ja" />);
    expect(jaHtml).toContain("Soundpad (shared in room)");
    expect(jaHtml).not.toMatch(/[А-Яа-яЁё]/u);

    // Explicit Russian compatibility preserved
    const ruHtml = renderToStaticMarkup(<SoundpadModal {...baseProps} locale="ru" />);
    expect(ruHtml).toContain("Soundpad (общий для комнаты)");
    expect(ruHtml).toContain("Встроенные звуки");
    expect(ruHtml).toContain("👏 Аплодисменты");
  });
});
