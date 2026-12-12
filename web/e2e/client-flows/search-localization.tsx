import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { MessageSearchDialog } from "../../src/components/template/TemplateDialogs";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runSearchLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const base: ChatMessage = { seq: 1, message_id: "text", channel_id: "fixture", sender_user_id: "unknown", sender_device_id: "fixture", key_epoch: 1, text: "Report {name} 日本語", created_at: 1700000000 };
  const attachment: ChatMessage = { ...base, seq: 2, message_id: "file", text: "", file_name: "report 日本語.txt", file_blob_id: "fixture-file" };
  const call: ChatMessage = {...base, seq: 3, message_id: "call", text: "📞CALL:::peer-日本語:::01:23"};
  const catalogs = { ru: LEGACY_RUSSIAN, ja: { "preview.call": "{duration} · {peer}", "dialogs.search.title": "メッセージ検索", "dialogs.search.filter.attachment": "添付ファイル", "dialogs.search.count": "{count} 件" } };
  let choose: (locale: string) => void = () => {};
  const jumps: ChatMessage[] = [];
  function Fixture() {
    const [locale, setLocale] = useState("en");
    const [open, setOpen] = useState(false);
    choose = setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
      <button data-testid="search-trigger" onClick={() => setOpen(true)}>Open fixture</button>
      <MessageSearchDialog open={open} onClose={() => setOpen(false)} scopeLabel="Проект 日本語" messages={[base, attachment, call]} members={[]} onJumpToMessage={message => jumps.push(message)} />
    </CoreMessageProvider>;
  }
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("Search locale fixture: " + label);
  };
  const dialog = () => host.querySelector<HTMLDialogElement>("#message-search-dialog");
  const input = () => dialog()?.querySelector<HTMLInputElement>("#message-search-input");
  const title = () => dialog()?.querySelector("h3")?.textContent;
  const summary = () => dialog()?.querySelector("#message-search-summary")?.textContent?.trim();
  const rows = () => Array.from(dialog()?.querySelectorAll<HTMLButtonElement>("#message-search-results button") ?? []);
  const filters = () => Array.from(dialog()?.querySelectorAll<HTMLButtonElement>(".filter-pill") ?? []);
  const go = () => dialog()?.querySelector<HTMLButtonElement>("#search-go");
  const setQuery = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input()!.dispatchEvent(new Event("input", { bubbles: true }));
  };
  try {
    root.render(<Fixture />);
    await wait(() => !!host.querySelector('[data-testid="search-trigger"]'), "fixture mounted");
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="search-trigger"]')!;
    trigger.focus(); trigger.click();
    await wait(() => dialog()?.open === true, "dialog opens");
    if (title() !== "Search messages" || input()?.placeholder !== "Word, author name or file…" || input()?.getAttribute("aria-label") !== "Search query" || !go()?.disabled || summary() !== "Local E2EE search in the open conversation") throw new Error("English search chrome missing");
    const original = input()!;
    setQuery("REPORT");
    await wait(() => rows().length === 2 && summary() === "Found: 2", "case-insensitive results and count");
    if (rows()[0].querySelector("small")?.textContent !== "📎 report 日本語.txt" || !rows()[1].textContent?.includes("Report {name} 日本語")) throw new Error("Search order or user text changed");
    if(rows()[0].querySelector("mark")?.textContent!=="report" || rows()[1].querySelector("mark")?.textContent!=="Report") throw new Error("Missing case-insensitive literal highlight");
    setQuery("{name}");
    await wait(()=>rows().length===1 && rows()[0].querySelector("mark")?.textContent==="{name}","literal metacharacter highlight");
    setQuery("REPORT");
    await wait(()=>rows().length===2,"restore query");
    filters()[2].click();
    await wait(() => rows().length === 1 && summary() === "Found: 1", "attachment filter");
    original.focus(); choose("ja");
    await wait(() => title() === "メッセージ検索" && summary() === "1 件", "Japanese active locale");
    if (input() !== original || original.value !== "REPORT" || document.activeElement !== original || filters()[2].getAttribute("aria-pressed") !== "true" || filters()[2].textContent?.trim() !== "添付ファイル" || rows().length !== 1 || !rows()[0].textContent?.includes("report 日本語.txt") || !dialog()?.textContent?.includes("Проект 日本語") || go()?.textContent?.trim() !== "Go to message") throw new Error("Locale switch changed search state or fallback");
    choose("ru");
    await wait(() => title() === "Поиск по сообщениям" && summary() === "Найдено: 1", "legacy Russian");
    go()!.click();
    await wait(() => dialog()?.open === false && jumps.length === 1 && document.activeElement === trigger, "jump and focus restoration");
    if (jumps[0] !== attachment) throw new Error("Jump payload changed");
    trigger.click();
    await wait(() => dialog()?.open === true && input()?.value === "" && filters()[0]?.getAttribute("aria-pressed") === "true", "reopen resets query and kind");
    setQuery("no match");
    await wait(() => summary() === "Ничего не найдено" && go()?.disabled === true, "empty result");
    if (jumps.length !== 1) throw new Error("Unexpected jump");
    setQuery("Звонок с");
    await wait(() => rows().length === 1 && rows()[0].querySelector("small")?.textContent === "Звонок с peer-日本語 · 01:23", "legacy generated preview query");
    const callRow = rows()[0];
    choose("en");
    await wait(() => rows()[0]?.querySelector("small")?.textContent === "Call with peer-日本語 · 01:23", "English generated preview");
    if (rows()[0] !== callRow || input()?.value !== "Звонок с") throw new Error("Locale changed search results or query");
    choose("ja");
    await wait(() => rows()[0]?.querySelector("small")?.textContent === "01:23 · peer-日本語", "Japanese reordered preview");
    if (rows()[0] !== callRow || rows().length !== 1 || input()?.value !== "Звонок с") throw new Error("Locale changed search identity");
    go()!.click();
    await wait(() => dialog()?.open === false && jumps.length === 2, "localized preview jump");
    if (jumps[1] !== call) throw new Error("Localized preview changed jump object");
    return ["search-catalog-filter-and-live-locale", "search-jump-reopen-and-empty-result", "search-localized-preview-and-legacy-matching"];
  } finally { root.unmount(); host.remove(); }
}
