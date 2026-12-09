import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { BASE_MEMBERS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import { loadChannelNotifyModes } from "../../src/lib/channel-notifications";

export async function runWorkspaceDmLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const storageKeys=["hc_muted_channels","hc_channel_notify_v1"];
  const prior=storageKeys.map(key=>localStorage.getItem(key));storageKeys.forEach(key=>localStorage.removeItem(key));
  const file:ChatMessage={seq:1,message_id:"dm-file",channel_id:"dm-bob",sender_user_id:"u-bob",sender_device_id:"dev-2",key_epoch:1,text:"",created_at:1700000000,file_blob_id:"fixture-blob",file_name:"Report {count} 日本語.zip",file_size:2048};
  const pin:ChatMessage={...file,seq:2,message_id:"dm-pin",file_blob_id:undefined,file_name:undefined,text:"Pinned {count} 日本語",pinned:true};
  const members=BASE_MEMBERS.map(m=>m.user_id==="u-bob"?{...m,display_name:"Боб {name} 日本語",status_text:"Status {name}",bio:"Bio {count}",presence_status:"idle" as const}:m);
  const calls:Array<[string,boolean]>=[];
  const props=makeWorkspaceProps({messages:[file,pin],members,onStartP2PCall:(id,video)=>calls.push([id,video])});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.dm.title":"相手の情報","workspace.dm.files":"{count} 件のファイル","workspace.dm.mute":"通知をオフ","workspace.presence.idle":"離席中"}};
  let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace DM fixture: "+label);};
  const toggle=()=>host.querySelector<HTMLButtonElement>("#members-toggle")!;const mobile=()=>host.querySelector<HTMLDialogElement>("#dm-panel-dialog");
  const card=()=> (mobile()?.open ? mobile() : host.querySelector("#team-pane"))?.querySelector<HTMLElement>(".dm-card");
  const utility=()=>card()?.querySelector<HTMLButtonElement>(".dm-utility");const fileButton=()=>Array.from(card()?.querySelectorAll<HTMLButtonElement>(".dm-item")||[]).find(b=>b.textContent?.includes(file.file_name!));
  const open=async()=>{if(toggle().getAttribute("aria-expanded")!=="true")toggle().click();await wait(()=>toggle().getAttribute("aria-expanded")==="true"&&!!card(),"DM card open");};
  try {root.render(<Fixture/>);await wait(()=>!!toggle(),"mounted");await open();
    if(card()?.getAttribute("aria-label")!=="About your contact"||!card()?.textContent?.includes("Shared files · 1")||!card()?.textContent?.includes("Away")||utility()?.textContent?.trim()!=="Disable notifications")throw new Error("English DM card missing");
    const original=card(), originalFile=fileButton()!, originalMute=utility()!;originalFile.focus();choose("ja");await wait(()=>card()?.getAttribute("aria-label")==="相手の情報"&&utility()?.textContent?.trim()==="通知をオフ","Japanese DM card");
    if(card()!==original||fileButton()!==originalFile||utility()!==originalMute||document.activeElement!==originalFile||!card()?.textContent?.includes("1 件のファイル")||!card()?.textContent?.includes("離席中")||card()?.querySelector('[data-presence-dot="idle"]')?.getAttribute("aria-label")!=="離席中"||!card()?.textContent?.includes("Боб {name} 日本語")||!card()?.textContent?.includes("Bio {count}")||!card()?.textContent?.includes("Status {name}")||!card()?.textContent?.includes("Pinned {count} 日本語")||!originalFile.textContent?.includes("2.0 KiB"))throw new Error("Locale changed contact, file, pin or focus identity");
    const notice=()=>host.querySelector("#notice")?.textContent?.trim();
    originalMute.click();await wait(()=>utility()?.textContent?.trim()==="Enable notifications"&&loadChannelNotifyModes()["dm-bob"]==="muted"&&notice()==="Chat notifications disabled","mute persisted");choose("ru");await wait(()=>utility()?.textContent?.trim()==="Включить уведомления"&&card()?.textContent?.includes("Не на месте")===true&&notice()==="Уведомления чата отключены","Russian mute state and live notice");
    if(loadChannelNotifyModes()["dm-bob"]!=="muted")throw new Error("Locale changed notification mode");utility()!.click();await wait(()=>loadChannelNotifyModes()["dm-bob"]==="all"&&utility()?.textContent?.trim()==="Выключить уведомления","unmute persisted");
    choose("en");await wait(()=>card()?.getAttribute("aria-label")==="About your contact","English restored");fileButton()!.click();const files=()=>host.querySelector<HTMLDialogElement>("#files-dialog");await wait(()=>files()?.open===true&&files()?.querySelector<HTMLSelectElement>("#file-channel-filter")?.value==="dm-bob","open exact file scope");
    if(!Array.from(files()!.querySelectorAll('[data-testid="files-list-item"]')).some(row=>row.getAttribute("aria-pressed")==="true"&&row.textContent?.includes(file.file_name!)))throw new Error("Selected file changed");files()!.querySelector<HTMLButtonElement>('button[aria-label="Close file manager"]')!.click();await wait(()=>!files()?.open,"close file manager");await open();
    card()!.querySelector<HTMLButtonElement>(".dm-call-actions button")!.click();await wait(()=>calls.length===1,"audio action");await open();card()!.querySelectorAll<HTMLButtonElement>(".dm-call-actions button")[1].click();await wait(()=>calls.length===2,"video action");if(JSON.stringify(calls)!==JSON.stringify([["u-bob",false],["u-bob",true]]))throw new Error("Call callback changed");
    return ["workspace-dm-localized-contact-presence-and-stable-files","workspace-dm-notification-file-and-call-actions"];
  }finally{root.unmount();host.remove();storageKeys.forEach((key,i)=>prior[i]===null?localStorage.removeItem(key):localStorage.setItem(key,prior[i]!));}
}
