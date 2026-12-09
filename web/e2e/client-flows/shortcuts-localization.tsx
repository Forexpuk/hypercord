import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ShortcutsDialog } from "../../src/components/template/TemplateDialogs";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";

export async function runShortcutsLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  let choose: (locale: string)=>void = ()=>{};
  const catalogs = {ja: {"dialogs.shortcuts.title":"キーボードショートカット", "dialogs.shortcuts.close":"ショートカットを閉じる", "dialogs.shortcuts.resize.keys":"区切り線の矢印キー", "dialogs.shortcuts.resize":"パネルのサイズを変更"}};
  function Fixture(){
    const [locale,setLocale]=useState("en");
    const [open,setOpen]=useState(false);
    choose=setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><button type="button" data-testid="shortcuts-trigger" onClick={()=>setOpen(true)}>Open fixture</button><ShortcutsDialog open={open} onClose={()=>setOpen(false)}/></CoreMessageProvider>;
  }
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Shortcuts locale fixture: "+label);};
  const dialog=()=>host.querySelector<HTMLDialogElement>("#shortcuts-dialog");
  const rows=()=>Array.from(dialog()?.querySelectorAll(".ctx-sheet-item")??[]);
  const keyText=()=>rows().map(row=>row.querySelector("kbd")?.textContent?.trim());
  const title=()=>dialog()?.querySelector("h3")?.textContent;
  try {
    root.render(<Fixture/>);
    await wait(()=>Boolean(host.querySelector('[data-testid="shortcuts-trigger"]')),"Fixture ready");
    const trigger=host.querySelector<HTMLButtonElement>('[data-testid="shortcuts-trigger"]')!;
    trigger.focus();trigger.click();
    await wait(()=>dialog()?.open===true && title()==="Keyboard shortcuts","English dialog");
    const initial=dialog()!;const originalRows=rows();const originalKeys=keyText();
    const close=initial.querySelector<HTMLButtonElement>('button[aria-label="Close keyboard shortcuts"]')!;
    if(!close || originalRows.length!==7 || initial.getAttribute("aria-labelledby")!=="shortcuts-dialog-heading" || /[А-Яа-яЁё]/u.test(initial.textContent??"") || originalKeys[0]!=="Ctrl + K / ⌘ + K" || originalKeys[1]!=="Enter / Shift + Enter" || originalKeys[2]!=="Shift + F10" || originalKeys[3]!=="Escape")throw new Error("Shortcuts English baseline");
    close.focus();choose("ja");
    await wait(()=>title()==="キーボードショートカット" && keyText()[4]==="区切り線の矢印キー","Japanese partial catalog");
    if(dialog()!==initial || originalRows.some((row,i)=>row!==rows()[i]) || document.activeElement!==close || close.getAttribute("aria-label")!=="ショートカットを閉じる" || keyText().slice(0,4).join()!==originalKeys.slice(0,4).join() || !initial.textContent?.includes("Open the command palette and quick navigation") || !initial.textContent?.includes("パネルのサイズを変更"))throw new Error("Locale switch changed row identity, key bindings, focus or fallback");
    choose("en");await wait(()=>title()==="Keyboard shortcuts" && keyText()[4]===originalKeys[4],"English restored");
    close.click();await wait(()=>dialog()?.open===false && document.activeElement===trigger,"Close restores focus");
    return ["shortcuts-catalog-labels-and-fallback","shortcuts-key-identity-and-dialog-focus"];
  } finally {root.unmount();host.remove();}
}
