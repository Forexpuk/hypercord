import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { KanbanBoardModal } from "./KanbanBoardModal";

describe("LOC-06 KanbanBoardModal module-owned localization", () => {
  it("renders English baseline, falls back to English for unsupported locales, and preserves Russian compatibility", () => {
    const baseProps = {
      isOpen: true,
      token: "synthetic-token",
      members: [],
      syncNonce: 0,
      onClose: () => {},
    };

    const defaultHtml = renderToStaticMarkup(<KanbanBoardModal {...baseProps} />);
    expect(defaultHtml).toContain('aria-label="Task board (Kanban)"');
    expect(defaultHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const enHtml = renderToStaticMarkup(<KanbanBoardModal {...baseProps} locale="en" />);
    expect(enHtml).toContain('aria-label="Task board (Kanban)"');
    expect(enHtml).toContain("Task board");
    expect(enHtml).toContain("To do");
    expect(enHtml).toContain("In progress");
    expect(enHtml).toContain("In review");
    expect(enHtml).toContain("Done");
    expect(enHtml).toContain("New task");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(<KanbanBoardModal {...baseProps} locale="ja" />);
    expect(jaHtml).toContain("Task board");
    expect(jaHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const ruHtml = renderToStaticMarkup(<KanbanBoardModal {...baseProps} locale="ru" />);
    expect(ruHtml).toContain("Доска задач");
    expect(ruHtml).toContain("К выполнению");
    expect(ruHtml).toContain("Новая задача");
  });
});
