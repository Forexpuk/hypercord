import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ThreadDialog } from "../../src/components/template/TemplateDialogs";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runThreadLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const base: ChatMessage = {seq: 1, message_id: "root", channel_id: "fixture", sender_user_id: "unknown", sender_device_id: "fixture", key_epoch: 1, text: "📋TODO:::Проект {title} 日本語:::A|||B", created_at: 1700000000};
  const reply: ChatMessage = {...base, seq: 2, message_id: "reply", text: "📊POLL:::Вопрос {question}:::A|||B"};
  const catalogs = {ru: LEGACY_RUSSIAN, ja: {"dialogs.thread.title": "スレッド ({count})", "dialogs.thread.sending": "送信中…", "preview.poll": "投票: {question}"}};
  let choose: (locale: string) => void = () => {};
  let setReplies: (replies: ChatMessage[]) => void = () => {};
  let finish: () => void = () => {};
  const calls: Array<[string,string]> = [];
  function Fixture() {
    const [locale, setLocale] = useState("en");
    const [open, setOpen] = useState(false);
    const [replies, updateReplies] = useState<ChatMessage[]>([]);
    choose = setLocale; setReplies = updateReplies;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
      <button type="button" data-testid="thread-trigger" onClick={() => setOpen(true)}>Open fixture</button>
      <ThreadDialog rootMessage={open ? base : null} replies={replies} members={[]} onClose={() => setOpen(false)} onSendReply={(id,text) => {calls.push([id,text]); return new Promise<void>(resolve => {finish = resolve;});}}/>
    </CoreMessageProvider>;
  }
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("Thread locale fixture: " + label);
  };
  const dialog = () => host.querySelector<HTMLDialogElement>("#thread-dialog");
  const input = () => dialog()?.querySelector<HTMLTextAreaElement>("textarea");
  const title = () => dialog()?.querySelector("h3")?.textContent;
  const send = () => dialog()?.querySelector<HTMLButtonElement>('button[type="submit"]');
  const setDraft = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input(), value);
    input()!.dispatchEvent(new Event("input", {bubbles: true}));
  };
  try {
    root.render(<Fixture/>);
    await wait(() => !!host.querySelector('[data-testid="thread-trigger"]'), "fixture ready");
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="thread-trigger"]')!;
    trigger.focus(); trigger.click();
    await wait(() => dialog()?.open === true, "thread opens");
    if (title() !== "Thread (0)" || input()?.placeholder !== "Write a reply…" || !send()?.disabled || !dialog()?.textContent?.includes("No replies in this thread yet.") || !dialog()?.textContent?.includes("Task list: Проект {title} 日本語 (0/2)")) throw new Error("English thread presentation missing");
    setReplies([reply]); await wait(() => title() === "Thread (1)" && !!dialog()?.textContent?.includes("Poll: Вопрос {question}"), "reply appears");
    const original = input()!; original.focus(); setDraft("  Ответ {count} 日本語  ");
    await wait(() => send()?.disabled === false, "draft enabled");
    send()!.click(); await wait(() => calls.length === 1 && send()?.textContent?.trim() === "Sending…", "pending reply");
    original.focus(); choose("ja");
    await wait(() => title() === "スレッド (1)" && send()?.textContent?.trim() === "送信中…", "Japanese pending state");
    if (input() !== original || original.value !== "  Ответ {count} 日本語  " || document.activeElement !== original || !send()?.disabled || !dialog()?.textContent?.includes("投票: Вопрос {question}") || original.placeholder !== "Write a reply…" || calls[0].join("|") !== "root|Ответ {count} 日本語") throw new Error("Locale switch changed pending draft or callback payload");
    send()!.click(); if (calls.length !== 1) throw new Error("Duplicate pending send");
    finish(); await wait(() => input()?.value === "" && send()?.disabled === true && send()?.textContent?.trim() === "Reply", "successful send clears draft");
    choose("ru"); await wait(() => title() === "Тред (1)" && send()?.textContent?.trim() === "Ответить", "Russian legacy");
    dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Закрыть тред"]')!.click();
    await wait(() => dialog()?.open === false && document.activeElement === trigger, "close restores focus");
    return ["thread-localized-previews-and-live-count", "thread-pending-draft-and-exact-reply-payload"];
  } finally {finish();root.unmount();host.remove();}
}
