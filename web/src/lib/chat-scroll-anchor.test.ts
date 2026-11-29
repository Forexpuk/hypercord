import { describe, expect, it } from "vitest";

import {
  captureChatScrollAnchor,
  restoreChatScrollAnchor,
} from "./chat-scroll-anchor";

function messageElement(messageId: string, top: number, bottom: number): HTMLElement {
  return {
    dataset: { messageId },
    getBoundingClientRect: () => ({ top, bottom }),
  } as unknown as HTMLElement;
}

function feedElement(top: number, scrollTop: number, children: HTMLElement[]): HTMLElement {
  return {
    scrollTop,
    getBoundingClientRect: () => ({ top }),
    querySelectorAll: () => children,
  } as unknown as HTMLElement;
}

describe("chat scroll anchoring", () => {
  it("captures the first message intersecting the feed viewport", () => {
    const feed = feedElement(100, 240, [
      messageElement("above", 20, 99),
      messageElement("visible", 72, 131),
      messageElement("below", 140, 180),
    ]);

    expect(captureChatScrollAnchor(feed)).toEqual({ messageId: "visible", top: 72 });
  });

  it("restores the same message offset after older rows are prepended", () => {
    const feed = feedElement(0, 400, []);
    const anchor = { messageId: "stable", top: 120 };
    const shifted = messageElement("stable", 560, 610);

    expect(restoreChatScrollAnchor(feed, anchor, () => shifted)).toBe(true);
    expect(feed.scrollTop).toBe(840);
  });

  it("leaves scroll position unchanged when the anchor is unavailable", () => {
    const feed = feedElement(0, 400, []);

    expect(restoreChatScrollAnchor(feed, { messageId: "missing", top: 12 }, () => null))
      .toBe(false);
    expect(restoreChatScrollAnchor(feed, null, () => null)).toBe(false);
    expect(feed.scrollTop).toBe(400);
  });
});
