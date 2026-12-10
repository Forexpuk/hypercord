import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { CustomModuleDialog, InviteDialog } from "../../src/components/template/TemplateDialogs";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { CORE_ENGLISH, createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import type { ModuleState } from "../../src/modules/contracts";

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
        actions: [{ id: "ev1", label: "Emit {topic}", event_topic: "demo.topic" }],
      },
      server: { actions: ["ping"] },
    },
  },
};

export async function runInviteCustomModuleLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);

  const catalogs = {
    ru: LEGACY_RUSSIAN,
    ja: {
      "dialogs.invite.title": "メンバーを招待",
      "dialogs.invite.creating": "作成中…",
      "dialogs.invite.error.empty": "招待コードが空です。",
      "dialogs.invite.error.failed": "招待コードの作成に失敗しました。",
      "dialogs.customModule.eventsUnavailable": "このコンテキストではモジュールイベントを使用できません。",
      "dialogs.customModule.execError": "アクション実行エラー",
      "dialogs.customModule.runAction": "実行: {action}",
    },
  };

  let choose: (locale: string) => void = () => {};
  let setOpenInvite: (v: boolean) => void = () => {};
  let setOpenMod: (v: boolean) => void = () => {};
  let inviteHandler: () => Promise<Record<string, unknown>> = async () => ({});
  let invokeHandler: (moduleId: string, action: string) => Promise<Record<string, unknown>> = async () => ({});

  function Fixture() {
    const [locale, setLocale] = useState("en");
    const [inviteOpen, setInviteOpen] = useState(true);
    const [modOpen, setModOpen] = useState(false);
    choose = setLocale;
    setOpenInvite = setInviteOpen;
    setOpenMod = setModOpen;
    return (
      <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
        <InviteDialog
          open={inviteOpen}
          isAdmin={true}
          apiFetch={() => inviteHandler()}
          onCopyText={() => {}}
          onClose={() => setInviteOpen(false)}
        />
        <CustomModuleDialog
          mod={modOpen ? SAMPLE_MODULE : null}
          onClose={() => setModOpen(false)}
          onInvokeAction={(id, act) => invokeHandler(id, act)}
        />
      </CoreMessageProvider>
    );
  }

  const wait = async (cond: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (cond()) return;
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
    throw new Error("Invite/CustomModule locale fixture: " + label);
  };

  try {
    root.render(<Fixture />);
    const inviteDlg = () => host.querySelector<HTMLDialogElement>("#invite-dialog");
    const invitePrimary = () => inviteDlg()?.querySelector<HTMLButtonElement>("footer .actions button.primary");
    const inviteStatus = () => inviteDlg()?.querySelector('[role="status"]')?.textContent?.trim();

    await wait(() => inviteDlg()?.open === true && inviteDlg()?.textContent?.includes("Invite a member") === true, "InviteDialog mounted");

    // 1. Existing semantic error (empty code) updates live across en -> ja -> ru without re-fetching
    let inviteCalls = 0;
    inviteHandler = async () => {
      inviteCalls++;
      return {};
    };
    invitePrimary()!.click();
    await wait(() => inviteStatus() === CORE_ENGLISH["dialogs.invite.error.empty"], "English empty invite error");
    choose("ja");
    await wait(() => inviteStatus() === "招待コードが空です。", "Japanese empty invite error");
    choose("ru");
    await wait(() => inviteStatus() === LEGACY_RUSSIAN["dialogs.invite.error.empty"], "Russian empty invite error");
    if (inviteCalls !== 1) throw new Error("Locale switch re-triggered invite fetch");

    // 2. Deferred non-Error failure initiated in English resolves after switching to Japanese
    choose("en");
    await wait(() => inviteDlg()?.querySelector("h3")?.textContent === "Invite a member", "Back to English");
    let rejectInvite!: (reason?: unknown) => void;
    inviteHandler = () =>
      new Promise<Record<string, unknown>>((_, rej) => {
        rejectInvite = rej;
      });
    invitePrimary()!.click();
    await wait(() => invitePrimary()?.disabled === true && invitePrimary()?.textContent?.trim() === "Creating…", "Invite pending in English");
    choose("ja");
    await wait(() => invitePrimary()?.textContent?.trim() === "作成中…", "Invite pending label translated to Japanese");
    rejectInvite("network_drop");
    await wait(() => inviteStatus() === "招待コードの作成に失敗しました。", "Deferred invite failure resolved in current Japanese locale");

    // 3. Literal external Error message is preserved verbatim across locale switches
    inviteHandler = async () => {
      throw new Error("invite_quota_exceeded {code}");
    };
    invitePrimary()!.click();
    await wait(() => inviteStatus() === "invite_quota_exceeded {code}", "Literal external invite error in Japanese");
    choose("en");
    await wait(() => inviteDlg()?.querySelector("h3")?.textContent === "Invite a member", "English heading with literal error");
    if (inviteStatus() !== "invite_quota_exceeded {code}") throw new Error("External invite error was altered on locale switch");

    // 4. CustomModuleDialog: semantic eventsUnavailable, deferred execError across locale change, and literal JSON/Error preservation
    setOpenInvite(false);
    setOpenMod(true);
    const modDlg = () => host.querySelector<HTMLDialogElement>("#custom-module-dialog");
    const modOutput = () => modDlg()?.querySelector("#custom-module-output")?.textContent?.trim();
    await wait(() => modDlg()?.open === true && modDlg()?.textContent?.includes("Run: ping") === true, "CustomModuleDialog mounted");

    // Trigger event action without onEmitEvent -> semantic eventsUnavailable updates live on locale switch
    const eventSubmitBtn = modDlg()!.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    eventSubmitBtn.click();
    await wait(() => modOutput() === CORE_ENGLISH["dialogs.customModule.eventsUnavailable"], "English eventsUnavailable");
    choose("ja");
    await wait(() => modOutput() === "このコンテキストではモジュールイベントを使用できません。", "Japanese eventsUnavailable");
    choose("ru");
    await wait(() => modOutput() === LEGACY_RUSSIAN["dialogs.customModule.eventsUnavailable"], "Russian eventsUnavailable");

    // Deferred non-Error server action failure across en -> ja locale switch
    choose("en");
    await wait(() => modDlg()?.textContent?.includes("Run: ping") === true, "English Run: ping");
    let rejectInvoke!: (reason?: unknown) => void;
    invokeHandler = () =>
      new Promise<Record<string, unknown>>((_, rej) => {
        rejectInvoke = rej;
      });
    const pingBtn = () => Array.from(modDlg()!.querySelectorAll("button")).find((b) => b.textContent?.includes("ping"))!;
    pingBtn().click();
    await wait(() => pingBtn().disabled === true, "Module action running");
    choose("ja");
    await wait(() => pingBtn().textContent?.trim() === "実行: ping", "Running button translated to Japanese");
    rejectInvoke(null);
    await wait(() => modOutput() === "アクション実行エラー", "Deferred module failure resolved in Japanese");

    // Literal JSON result and external Error message preserved across locale changes
    invokeHandler = async () => ({ echo: "literal {action} 日本語" });
    pingBtn().click();
    await wait(() => Boolean(modOutput()?.includes('"echo": "literal {action} 日本語"')), "Literal JSON output");
    const savedJson = modOutput();
    choose("en");
    await wait(() => pingBtn().textContent?.trim() === "Run: ping", "Back to English after JSON output");
    if (modOutput() !== savedJson) throw new Error("JSON output changed on locale switch");

    return [
      "invite-dialog-semantic-errors-and-deferred-locale-switch",
      "custom-module-dialog-semantic-output-and-literal-results",
    ];
  } finally {
    root.unmount();
    host.remove();
  }
}
