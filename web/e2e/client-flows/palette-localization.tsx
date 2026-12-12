import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { PaletteDialog, type PaletteCommand } from "../../src/components/template/TemplateDialogs";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runPaletteLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const calls: string[] = [];
  const commands: PaletteCommand[] = [
    {id: "one", group: "Fixture {group}", title: "Проект 日本語", detail: "First detail", icon: "hash", keys: "find shared", run: () => calls.push("one")},
    {id: "three", group: "Plugin group", title: "Third command", detail: "Third detail", icon: "puzzle", keys: "other", run: () => calls.push("three")},
    {id: "two", group: "Fixture {group}", title: "Second command", detail: "Second detail", icon: "hash", keys: "find shared", run: () => calls.push("two")},
  ];
  const catalogs = {ru: LEGACY_RUSSIAN, ja: {"dialogs.palette.title": "コマンドパレット", "dialogs.palette.count": "{count} 件", "dialogs.palette.close": "閉じる"}};
  let choose: (locale: string) => void = () => {};
  function Fixture() {
    const [locale, setLocale] = useState("en");
    const [open, setOpen] = useState(false);
    choose = setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
      <button type="button" data-testid="palette-trigger" onClick={() => setOpen(true)}>Open fixture</button>
      <PaletteDialog open={open} onClose={() => setOpen(false)} commands={commands}/>
    </CoreMessageProvider>;
  }
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("Palette locale fixture: " + label);
  };
  const dialog = () => host.querySelector<HTMLDialogElement>("#palette-dialog");
  const input = () => dialog()?.querySelector<HTMLInputElement>("#palette-query");
  const title = () => dialog()?.querySelector("h3")?.textContent;
  const count = () => dialog()?.querySelector("#palette-count")?.textContent?.trim();
  const rows = () => Array.from(dialog()?.querySelectorAll('[role="option"]') ?? []);
  const selected = () => rows().findIndex(row => row.getAttribute("aria-selected") === "true");
  const setQuery = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input()!.dispatchEvent(new Event("input", {bubbles: true}));
  };
  const key = (value: string) => input()!.dispatchEvent(new KeyboardEvent("keydown", {key: value, bubbles: true, cancelable: true}));
  try {
    root.render(<Fixture/>);
    await wait(() => !!host.querySelector('[data-testid="palette-trigger"]'), "fixture ready");
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="palette-trigger"]')!;
    trigger.focus(); trigger.click();
    await wait(() => dialog()?.open === true, "dialog opens");
    if (title() !== "Command palette" || input()?.placeholder !== "Action, channel, voice or module…" || input()?.getAttribute("aria-label") !== "Search actions, channels and modules" || count() !== "Found: 3") throw new Error("English palette chrome missing");
    const original = input()!;
    if (original.getAttribute("aria-activedescendant")!==rows()[0].id) throw Error("Initial active descendant missing");
    key("ArrowDown");
    await wait(()=>selected()===1,"interleaved groups follow visual order");
    if (rows()[1].querySelector(".palette-title")?.textContent!=="Second command" ||
        original.getAttribute("aria-activedescendant")!==rows()[1].id) throw Error("Wrong visual command selection");
    key("ArrowDown");
    await wait(()=>selected()===2,"next visible group");
    key("ArrowDown");
    await wait(()=>selected()===0,"wrap in visual order");

    setQuery("FIND shared");
    await wait(() => rows().length === 2 && count() === "Found: 2", "multi-token matching");
    key("ArrowDown"); await wait(() => selected() === 1, "keyboard selection");
    const previousRows = rows(); original.focus(); choose("ja");
    await wait(() => title() === "コマンドパレット" && count() === "2 件", "Japanese partial catalog");
    if (input() !== original || original.value !== "FIND shared" || document.activeElement !== original || selected() !== 1 || previousRows.some((row, i) => row !== rows()[i]) || !dialog()?.textContent?.includes("Проект 日本語") || !dialog()?.textContent?.includes("Fixture {group}") || original.placeholder !== "Action, channel, voice or module…") throw new Error("Locale switch changed command identity, filter, selection, focus or user text");
    key("Enter"); await wait(() => dialog()?.open === false && calls.join() === "two" && document.activeElement === trigger, "selected command executes once");
    choose("ru"); trigger.click();
    await wait(() => dialog()?.open === true && title() === "Командная палитра" && input()?.value === "" && selected() === 0, "legacy reopen");
    setQuery("no match"); await wait(() => rows().length === 0 && count() === "Нет результатов", "empty result");
    key("Enter"); key("ArrowDown");
    if (calls.join() !== "two" || input()?.getAttribute("aria-expanded") !== "false" || !dialog()?.textContent?.includes("Ничего не найдено. Попробуйте другой запрос.")) throw new Error("Empty results executed an action or missing status");
    return ["palette-catalog-query-selection-and-live-locale", "palette-keyboard-dispatch-and-empty-result"];
  } finally {root.unmount();host.remove();}
}
