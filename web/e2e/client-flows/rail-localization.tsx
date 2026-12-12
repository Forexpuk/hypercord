import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runRailLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const storageKey="hc_pinned_modules_v2",previous=localStorage.getItem(storageKey);localStorage.setItem(storageKey,JSON.stringify(["fixture.rail"]));
  const name="Module {name} 日本語";const selected:string[]=[];let opens=0;
  const props=makeWorkspaceProps({onSelectChannel:id=>selected.push(id),resolveModuleContributions:()=>[{moduleId:"fixture.rail",rail:{moduleId:"fixture.rail",icon:"folder",label:name,viewTitle:name,onOpen:()=>{opens++;}}}]});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.rail.functions":"機能","workspace.rail.commands":"コマンド","workspace.rail.openModule":"{name} を開く","workspace.rail.unpinModule":"{name} の固定を解除","settings.shell.title":"設定"}};
  let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Rail locale fixture: "+label);};
  const el=<T extends HTMLElement=HTMLElement>(s:string)=>host.querySelector<T>(s)!;const rail=()=>el("nav.rail");const popup=()=>el("#functions-popup");const toggle=()=>el<HTMLButtonElement>("#functions-toggle");const actions=()=>Array.from(popup().querySelectorAll<HTMLButtonElement>("button"));const captions=()=>actions().map(b=>b.querySelector("span")?.textContent);const pin=()=>el<HTMLButtonElement>('[data-plugin="fixture.rail"] .pinned-icon');const unpin=()=>el<HTMLButtonElement>('[data-plugin="fixture.rail"] .unpin');const dialog=(id:string)=>el<HTMLDialogElement>(id);
  const dismiss=async(id:string)=>{const dlg=dialog(id);const closed=new Promise<void>(resolve=>dlg.addEventListener("close",()=>resolve(),{once:true}));dlg.querySelector<HTMLButtonElement>("button.x")!.click();await closed;await wait(()=>!dlg.open,"dialog closed "+id);};
  const openAction=async(index:number,id:string)=>{toggle().click();await wait(()=>!popup().hidden,"menu opens");actions()[index].click();await wait(()=>popup().hidden&&dialog(id).open,"action opens "+id);await dismiss(id);};
  try {root.render(<Fixture/>);await wait(()=>!!toggle()&&!!pin(),"mounted");
    if(rail().getAttribute("aria-label")!=="HyperCord sections"||toggle().getAttribute("aria-label")!=="Functions"||captions().join("|")!=="Commands|Quick navigation|Invite member|Keyboard shortcuts"||pin().getAttribute("aria-label")!==`Open module: ${name}`)throw new Error("English rail missing");
    const nodes=actions(),originalPopup=popup(),originalPin=pin(),originalUnpin=unpin();toggle().click();await wait(()=>!popup().hidden,"open menu");nodes[0].focus();choose("ja");await wait(()=>captions()[0]==="コマンド"&&pin().getAttribute("aria-label")===`${name} を開く`,"Japanese labels");
    if(popup()!==originalPopup||popup().hidden||actions().some((b,i)=>b!==nodes[i])||document.activeElement!==nodes[0]||pin()!==originalPin||unpin()!==originalUnpin||pin().title!==name||unpin().getAttribute("aria-label")!==`${name} の固定を解除`||el(".mobile-account [data-open-palette] span").textContent!=="コマンド"||el(".mobile-account [data-open-settings] > span:last-child").textContent!=="設定"||el(".rail-footer [data-open-settings]").getAttribute("aria-label")!=="設定"||captions()[1]!=="Quick navigation")throw new Error("Locale changed rail identity, focus or fallback");
    nodes[0].click();await wait(()=>popup().hidden&&dialog("#palette-dialog").open,"commands");await dismiss("#palette-dialog");await openAction(1,"#palette-dialog");await openAction(2,"#invite-dialog");await openAction(3,"#shortcuts-dialog");
    originalPin.click();if(opens!==1)throw new Error("Module callback changed");originalUnpin.click();await wait(()=>!pin()&&localStorage.getItem(storageKey)==="[]","unpin exact module");el<HTMLButtonElement>('nav.rail button[aria-label="Home"]').click();await wait(()=>selected.length===1,"home callback");if(selected[0]!=="general")throw new Error("Home channel changed");
    const avatar=el<HTMLButtonElement>(".rail-footer .account-avatar");if(avatar!==el(".rail-footer [data-open-settings]")||rail().querySelectorAll("[data-open-settings]").length!==1)throw Error("Duplicate settings entry");avatar.click();await wait(()=>dialog("#settings-dialog").open&&el("#settings-tab-profile").getAttribute("aria-selected")==="true","unified profile");if(host.querySelector("#profile-dialog"))throw Error("Separate profile dialog remains mounted");el<HTMLButtonElement>("#settings-tab-appearance").click();await wait(()=>!el("#settings-panel-appearance").hidden,"appearance available");await dismiss("#settings-dialog");choose("ru");await wait(()=>captions().join("|")==="Команды|Быстрый переход|Пригласить участника|Горячие клавиши","Russian compatibility");
    return ["rail-localized-functions-and-stable-focus","rail-exact-navigation-account-and-pin-actions"];
  }finally{root.unmount();host.remove();if(previous===null)localStorage.removeItem(storageKey);else localStorage.setItem(storageKey,previous);}
}
