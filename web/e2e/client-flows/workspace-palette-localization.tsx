import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspacePaletteLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const selected: string[] = [];
  const props = makeWorkspaceProps({onSelectChannel: id => selected.push(id)});
  const catalogs = {
    ru: LEGACY_RUSSIAN,
    ja: {"palette.group.actions": "同じ", "palette.group.text": "同じ", "palette.action.search.title": "共通 検索", "palette.action.settings.title": "共通 設定"},
    fr: {"palette.action.settings.title": "共通 Paramètres"},
    de: {"palette.action.search.title": "共通 Suche", "palette.action.files.title": "共通 Dateien"},
  };
  let choose: (locale: string) => void = () => {};
  function Fixture() {
    const [locale, setLocale] = useState("en");
    choose = setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;
  }
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("Workspace palette fixture: " + label);
  };
  const dialog = () => host.querySelector<HTMLDialogElement>("#palette-dialog");
  const input = () => dialog()?.querySelector<HTMLInputElement>("#palette-query");
  const rows = () => Array.from(dialog()?.querySelectorAll('[role="option"]') ?? []);
  const titles = () => rows().map(row => row.querySelector(".palette-title")?.textContent);
  const groups = () => Array.from(dialog()?.querySelectorAll('[role="group"]') ?? []);
  const setQuery = (value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
    input()!.dispatchEvent(new Event("input", {bubbles: true}));
  };
  const key = (value: string) => input()!.dispatchEvent(new KeyboardEvent("keydown", {key: value, bubbles: true, cancelable: true}));
  try {
    root.render(<Fixture/>);
    await wait(() => !!host.querySelector("[data-open-palette]"), "workspace mounted");
    host.querySelector<HTMLButtonElement>("[data-open-palette]")!.click();
    await wait(() => dialog()?.open === true, "palette opens");
    if (!titles().includes("Search conversation") || !titles().includes("Open settings") || !titles().includes("# общий") || !titles().includes("Гостиная") || !titles().includes("Боб") || !groups().some(g => g.getAttribute("aria-label") === "Quick actions")) throw new Error("English workspace commands missing");
    const initialGroups = groups(); const initialRows = rows(); const originalInput = input()!;
    originalInput.focus(); choose("ja");
    await wait(() => titles().includes("共通 設定"), "Japanese labels");
    if (groups().filter(g => g.getAttribute("aria-label") === "同じ").length !== 2 || groups().some((g,i) => g !== initialGroups[i]) || rows().some((row,i) => row !== initialRows[i]) || document.activeElement !== originalInput) throw new Error("Translated group label changed group identity or merged distinct groups");
    setQuery("共通"); await wait(() => titles().join("|") === "共通 検索|共通 設定", "translated title search");
    key("ArrowDown"); await wait(() => rows()[1]?.getAttribute("aria-selected") === "true", "select settings");
    choose("fr"); await wait(() => titles().join() === "共通 Paramètres", "preceding result removed by locale");
    if (rows()[0]?.getAttribute("aria-selected") !== "true") throw new Error("Selected command identity lost when its index changed");
    choose("de"); await wait(() => titles().join("|") === "共通 Suche|共通 Dateien", "selected command removed and replaced by other results");
    key("Enter");
    if (!dialog()?.open || host.querySelector<HTMLDialogElement>("#message-search-dialog")?.open || host.querySelector<HTMLDialogElement>("#settings-dialog")?.open || rows().some(r => r.getAttribute("aria-selected") === "true")) throw new Error("Locale switch dispatched a different command");
    key("ArrowDown"); await wait(() => rows()[0]?.getAttribute("aria-selected") === "true", "explicit reselection");
    setQuery("НАЙТИ СООБЩЕНИЕ"); await wait(() => titles().join() === "共通 Suche", "old Russian description still searchable");
    choose("en"); await wait(() => titles().join() === "Search conversation", "English restored with same alias");
    setQuery("channel общий"); await wait(() => titles().join() === "# общий", "literal channel name and existing aliases");
    key("Enter"); await wait(() => dialog()?.open === false && selected.join() === "general", "exact channel callback");
    return ["workspace-palette-host-labels-and-stable-groups", "workspace-palette-legacy-aliases-and-safe-selection"];
  } finally {root.unmount();host.remove();}
}
