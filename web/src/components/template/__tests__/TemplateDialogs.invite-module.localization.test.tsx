import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { InviteDialog, CustomModuleDialog } from "../TemplateDialogs";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";
import type { ModuleState } from "@/modules/contracts";

const SAMPLE_MODULE: ModuleState = {
  module_id: "community.sample",
  kind: "hybrid",
  version: "1.2.0",
  builtin: false,
  enabled: true,
  status: "active",
  settings: {},
  manifest: {
    id: "community.sample",
    name: "Sample Module {action}",
    version: "1.2.0",
    kind: "hybrid",
    api_version: "2.0",
    permissions: [],
    entrypoints: {
      client: {
        slot: "modal",
        view_type: "declarative",
        title: "Sample Module {action}",
        actions: [{ id: "a1", label: "Trigger" }],
      },
      server: { actions: ["ping"] },
    },
  },
};

describe("InviteDialog and CustomModuleDialog localization", () => {
  it("localizes InviteDialog for admin and member views in English, Japanese and Russian", () => {
    const enAdmin = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <InviteDialog open={true} isAdmin={true} apiFetch={async () => ({})} onCopyText={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(enAdmin).toContain("Invite a member");
    expect(enAdmin).toContain("One-time invite code for secure registration.");
    expect(enAdmin).toContain('aria-label="Close invite"');
    expect(enAdmin).toContain("Create code");
    expect(enAdmin).not.toMatch(/[А-Яа-яЁё]/u);

    const jaMember = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ja", { ja: { "dialogs.invite.title": "メンバーを招待" } })}>
        <InviteDialog open={true} isAdmin={false} apiFetch={async () => ({})} onCopyText={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(jaMember).toContain("メンバーを招待");
    expect(jaMember).toContain("Only workspace administrators can create one-time invite codes.");

    const ruAdmin = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <InviteDialog open={true} isAdmin={true} apiFetch={async () => ({})} onCopyText={() => {}} onClose={() => {}} />
      </CoreMessageProvider>,
    );
    expect(ruAdmin).toContain("Пригласить участника");
    expect(ruAdmin).toContain("Создать код");
  });

  it("localizes CustomModuleDialog host chrome while keeping module-supplied strings literal", () => {
    const enMod = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <CustomModuleDialog mod={SAMPLE_MODULE} onClose={() => {}} onInvokeAction={async () => ({})} />
      </CoreMessageProvider>,
    );
    expect(enMod).toContain("Sample Module {action}");
    expect(enMod).toContain('aria-label="Close module"');
    expect(enMod).toContain("Module is active.");
    expect(enMod).toContain("no handler");
    expect(enMod).toContain("Run: ping");
    expect(enMod).not.toMatch(/[А-Яа-яЁё]/u);

    const ruMod = renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN })}>
        <CustomModuleDialog mod={SAMPLE_MODULE} onClose={() => {}} onInvokeAction={async () => ({})} />
      </CoreMessageProvider>,
    );
    expect(ruMod).toContain("Модуль активен.");
    expect(ruMod).toContain("нет обработчика");
    expect(ruMod).toContain("Выполнить: ping");
  });
});
