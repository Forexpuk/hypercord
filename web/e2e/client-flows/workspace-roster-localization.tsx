import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { BASE_MEMBERS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspaceRosterLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const pref="hc_template_ui_prefs_v2";const previous=localStorage.getItem(pref);localStorage.setItem(pref,JSON.stringify({layout:"focus"}));
  const members=[{...BASE_MEMBERS[0],display_name:"Алиса {name}"},{...BASE_MEMBERS[1],display_name:"Боб {name} 日本語"},{...BASE_MEMBERS[1],user_id:"offline-fixture",username:"offline",display_name:"  ",online:false,online_device_ids:[]},{...BASE_MEMBERS[1],user_id:"bot-fixture",username:"bot",display_name:"Bot {name}",is_bot:true},{...BASE_MEMBERS[1],user_id:"unnamed-fixture",username:"  ",display_name:"  ",online:false,online_device_ids:[]}];
  const dms:string[]=[];const calls:Array<[string,boolean]>=[];
  const props=makeWorkspaceProps({activeChannelId:"general",members,onOpenOrCreateDM:async id=>{dms.push(id);},onStartP2PCall:(id,video)=>calls.push([id,video])});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.roster.title":"{count} 人のメンバー","workspace.roster.group":"{count} · {status}","workspace.roster.search":"メンバーを検索","workspace.roster.fallback":"利用者","workspace.roster.call":"通話: {name}","dialogs.voiceRoom.self":"{name} (自分)","workspace.presence.online":"オンライン"}};
  let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace roster fixture: "+label);};
  const toggle=()=>host.querySelector<HTMLButtonElement>("#members-toggle")!;const dlg=()=>host.querySelector<HTMLDialogElement>("#members-dialog")!;
  const search=()=>dlg().querySelector<HTMLInputElement>('input[type="search"]')!;const rows=()=>Array.from(dlg().querySelectorAll<HTMLButtonElement>(".roster-member"));const groups=()=>Array.from(dlg().querySelectorAll(".roster-list h3")).map(x=>x.textContent);
  const call=()=>rows().find(x=>x.textContent?.includes("Боб"))?.parentElement?.querySelector<HTMLButtonElement>('button.icon');
  const change=(value:string)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(search(),value);search().dispatchEvent(new Event("input",{bubbles:true}));};
  const open=async()=>{toggle().focus();toggle().click();await wait(()=>dlg().open&&!!search(),"drawer opened");};
  try {root.render(<Fixture/>);await wait(()=>!!toggle(),"mounted");await open();
    if(dlg().querySelector("#roster-title")?.textContent!=="MEMBERS (5)"||search().placeholder!=="Find a member"||groups().join("|")!=="Online · 3|Offline · 2"||dlg().querySelector("#members-dialog-count")?.textContent!=="Total: 5")throw new Error("English roster missing");
    if(rows().length!==5||!rows()[0].textContent?.includes("Алиса {name} (You)")||rows()[3].textContent?.includes("BOT")||!rows().find(x=>x.textContent?.includes("Bot {name}"))?.querySelector(".bot-label")||rows().find(x=>x.textContent?.includes("Bot {name}"))?.parentElement?.querySelector("button.icon"))throw new Error("Roster identity or bot actions changed");
    if(!rows().some(x=>x.textContent?.includes("offline")))throw new Error("Blank display name must fall back to username");
    const original=rows();const unnamed=original.find(x=>x.textContent?.includes("User"));if(!unnamed||unnamed.textContent?.includes("Пользователь"))throw new Error("Unnamed English member missing");const colour=unnamed.querySelector<HTMLElement>(".member-avatar")?.style.background;const originalSearch=search();originalSearch.focus();choose("ja");await wait(()=>search().placeholder==="メンバーを検索"&&groups().join("|")==="3 · オンライン|2 · Offline","Japanese groups");
    if(search()!==originalSearch||document.activeElement!==originalSearch||rows().some((x,i)=>x!==original[i])||!rows()[0].textContent?.includes("Алиса {name} (自分)")||call()?.getAttribute("aria-label")!=="通話: Боб {name} 日本語")throw new Error("Locale changed member identity or focus");
    if(!unnamed.textContent?.includes("利用者")||unnamed.querySelector<HTMLElement>(".member-avatar")?.style.background!==colour)throw new Error("Unnamed member label or avatar colour changed incorrectly");
    change("利用者");await wait(()=>rows().length===1&&rows()[0]===unnamed,"localized unnamed member search");change("Пользователь");await wait(()=>rows().length===1&&rows()[0]===unnamed,"legacy unnamed member search");
    change("БОБ");await wait(()=>rows().length===1&&groups().join()==="1 · オンライン","display name search");const bob=rows()[0];choose("en");await wait(()=>groups().join()==="Online · 1","English filtered group");if(rows()[0]!==bob||search().value!=="БОБ"||document.activeElement!==originalSearch)throw new Error("Locale reset search");
    change("missing");await wait(()=>rows().length===0&&dlg().textContent?.includes("No members found")===true,"empty search");choose("ru");await wait(()=>dlg().textContent?.includes("Никого не найдено")===true,"Russian empty state");change("bob");await wait(()=>rows().length===1,"username search");rows()[0].click();await wait(()=>!dlg().open&&dms.length===1&&document.activeElement===toggle(),"DM and focus restore");if(dms[0]!=="u-bob")throw new Error("DM target changed");
    await open();await wait(()=>!!call(),"call row");call()!.click();await wait(()=>!dlg().open&&calls.length===1,"call action");if(JSON.stringify(calls)!==JSON.stringify([["u-bob",false]]))throw new Error("Call target changed");
    await open();change("");await wait(()=>rows().length===5,"clear search");const bot=rows().find(x=>x.textContent?.includes("Bot {name}"))!;bot.click();await wait(()=>!dlg().open,"bot dismiss");if(dms.length!==1||calls.length!==1)throw new Error("Bot action changed");
    return ["workspace-roster-live-locale-search-and-group-identity","workspace-roster-drawer-exact-member-actions","workspace-roster-unnamed-locale-and-search"];
  }finally{root.unmount();host.remove();if(previous===null)localStorage.removeItem(pref);else localStorage.setItem(pref,previous);}
}
