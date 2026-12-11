import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WhiteboardModal } from "./WhiteboardModal";

describe("LOC-06 WhiteboardModal module-owned localization", () => {
  it("renders English baseline, falls back to English for unsupported locales, and preserves Russian compatibility", () => {
    const baseProps = {
      isOpen: true,
      token: "synthetic-token",
      onUpsertElement: () => {},
      onDeleteElement: () => {},
      onClearBoard: () => {},
      onSendImageToChat: async () => {},
      onClose: () => {},
    };

    const defaultHtml = renderToStaticMarkup(<WhiteboardModal {...baseProps} />);
    expect(defaultHtml).toContain('aria-label="Whiteboard"');
    expect(defaultHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const enHtml = renderToStaticMarkup(<WhiteboardModal {...baseProps} locale="en" />);
    expect(enHtml).toContain('aria-label="Whiteboard"');
    expect(enHtml).toContain("Diagram board");
    expect(enHtml).toContain("Autosave");
    expect(enHtml).toContain("Stroke:");
    expect(enHtml).toContain("Fill:");
    expect(enHtml).toContain("Width:");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(<WhiteboardModal {...baseProps} locale="ja" />);
    expect(jaHtml).toContain("Diagram board");
    expect(jaHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const ruHtml = renderToStaticMarkup(<WhiteboardModal {...baseProps} locale="ru" />);
    expect(ruHtml).toContain('aria-label="Доска (Whiteboard)"');
    expect(ruHtml).toContain("Доска схем");
    expect(ruHtml).toContain("Автосохранение");
  });
});
