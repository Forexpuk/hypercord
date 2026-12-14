import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ManagedWidgetPresentation } from "./ManagedWidgetPresentation";
import { parseWidgetPresentation, type PresentationFacts } from "./widget-presentation";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";
import type { WidgetPresentationView } from "./widget-presentation-session";

const facts: PresentationFacts = {
  connected: true,
  latencyMs: 25,
  idleSeconds: 0,
  loadHigh: false,
  hasServerVersion: true,
  updateAvailable: false,
};

const presentation = parseWidgetPresentation(
  JSON.stringify({
    format: "hypercord.widget-presentation.prototype/2",
    name: "demo-widget",
    size: { width: 16, height: 16, viewBox: "0 0 16 16" },
    axes: [{ id: "status", rules: [{ select: "alert", any: [[]] }] }],
    frames: [
      {
        id: "alert",
        motion: "none",
        badge: true,
        nodes: [{ tag: "circle", attrs: { cx: "8", cy: "8", r: "4", fill: "#ffffff" } }],
      },
    ],
  }),
);

describe("ManagedWidgetPresentation localization", () => {
  it("localizes attention badge title and aria-description in English, Japanese and legacy Russian", () => {
    const session: WidgetPresentationView = {
      identity: {
        accountId: "acc-1",
        moduleId: "community.demo",
        moduleVersion: "1.0.0",
        artifactSha256: "0".repeat(64),
        bindingId: "binding-1",
      },
      subscribe: () => () => {},
      getSnapshot: () => 0,
      canSelect: () => true,
      canOpen: () => true,
      open: () => true,
      select: () => ({
        presentation,
        frame: presentation.frames[0],
      }),
    };

    const enHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <ManagedWidgetPresentation session={session} facts={facts} label="Demo Widget" moduleId="community.demo" />
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain('title="Demo Widget · Requires attention"');
    expect(enHtml).toContain('aria-description="Requires attention"');
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderToStaticMarkup(
      <CoreMessageProvider
        value={createCoreMessageLookup("ja", {
          ja: { "widget.requiresAttention": "注意が必要" },
        })}
      >
        <ManagedWidgetPresentation session={session} facts={facts} label="Demo Widget" moduleId="community.demo" />
      </CoreMessageProvider>,
    );
    expect(jaHtml).toContain('title="Demo Widget · 注意が必要"');
    expect(jaHtml).toContain('aria-description="注意が必要"');

    const ruHtml = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <ManagedWidgetPresentation session={session} facts={facts} label="Demo Widget" moduleId="community.demo" />
      </CoreMessageProvider>,
    );
    expect(ruHtml).toContain('title="Demo Widget · Требует внимания"');
    expect(ruHtml).toContain('aria-description="Требует внимания"');
  });
});
