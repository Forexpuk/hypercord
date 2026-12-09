import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateFilesDialog } from "../../src/components/template/TemplateFilesDialog";
import type { ChatMessage } from "../../src/lib/chat-types";
import type { Channel } from "../../src/lib/app-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runFilesToolbarLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const channels:Channel[]=[{channel_id:"room",name:"Проект 日本語",kind:"text"},{channel_id:"other",name:"Other",kind:"text"}];
  const base:ChatMessage={seq:1,message_id:"a",channel_id:"room",sender_user_id:"unknown",sender_device_id:"fixture",key_epoch:1,text:"",created_at:1700000000,file_blob_id:"blob-a",file_name:"Report {count} 日本語.zip",file_size:100};
  const second:ChatMessage={...base,seq:2,message_id:"b",file_blob_id:"blob-b",file_name:"Report other.zip",file_size:300,created_at:1700000100};
  const third:ChatMessage={...base,seq:3,message_id:"c",channel_id:"other",file_blob_id:"blob-c",file_name:"Report.txt"};
  const messages=[base,second,third];const members=[] as const;
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"dialogs.files.title":"ファイル管理","dialogs.files.filter.archive":"アーカイブ","dialogs.files.count":"{count} 件","dialogs.files.sort.size":"サイズ"}};
  let choose:(locale:string)=>void=()=>{};const saves:ChatMessage[]=[];const jumps:ChatMessage[]=[];
  function Fixture(){const [locale,setLocale]=useState("en");const [open,setOpen]=useState(false);choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><button data-testid="files-trigger" onClick={()=>setOpen(true)}>Open fixture</button><TemplateFilesDialog open={open} onClose={()=>setOpen(false)} messages={messages} channels={channels} members={members as unknown as []} activeChannelId="room" onSaveFileAs={msg=>{saves.push(msg);}} onJumpToMessage={msg=>jumps.push(msg)} onUploadFile={async()=>{}}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Files toolbar fixture: "+label);};
  const dlg=()=>host.querySelector<HTMLDialogElement>("#files-dialog")!;const input=()=>dlg().querySelector<HTMLInputElement>("#file-search")!;const title=()=>dlg().querySelector("#files-title")?.textContent;const count=()=>dlg().querySelector("#file-count")?.textContent?.trim();
  const rows=()=>Array.from(dlg().querySelectorAll<HTMLButtonElement>('[data-testid="files-list-item"]'));const sort=()=>dlg().querySelector<HTMLSelectElement>("#file-sort")!;const channel=()=>dlg().querySelector<HTMLSelectElement>("#file-channel-filter")!;const archive=()=>dlg().querySelector<HTMLButtonElement>('[data-kind="archive"]')!;
  const setQuery=(value:string)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input(),value);input().dispatchEvent(new Event("input",{bubbles:true}));};
  const setSelect=(el:HTMLSelectElement,value:string)=>{el.value=value;el.dispatchEvent(new Event("change",{bubbles:true}));};
  try{root.render(<Fixture/>);await wait(()=>!!host.querySelector('[data-testid="files-trigger"]'),"mounted");const trigger=host.querySelector<HTMLButtonElement>('[data-testid="files-trigger"]')!;trigger.focus();trigger.click();await wait(()=>dlg().open&&rows().length===3,"open");
    if(title()!=="File manager"||count()!=="Files: 3"||input().placeholder!=="Name, channel or author…"||archive().textContent?.trim()!=="Archives")throw new Error("English file toolbar missing");
    setQuery("REPORT");archive().click();setSelect(channel(),"room");setSelect(sort(),"size");await wait(()=>rows().length===2&&count()==="Files: 2"&&rows()[0].textContent?.includes(second.file_name!)===true,"filter and sort");
    rows()[1].click();await wait(()=>rows()[1].getAttribute("aria-pressed")==="true","select file");const original=rows();const originalInput=input();originalInput.focus();choose("ja");await wait(()=>title()==="ファイル管理"&&count()==="2 件","Japanese toolbar");
    if(input()!==originalInput||originalInput.value!=="REPORT"||document.activeElement!==originalInput||rows()[0]!==original[0]||rows()[1]!==original[1]||rows()[1].getAttribute("aria-pressed")!=="true"||channel().value!=="room"||sort().value!=="size"||archive().getAttribute("aria-pressed")!=="true"||archive().textContent?.trim()!=="アーカイブ"||sort().selectedOptions[0].text!=="サイズ"||input().placeholder!=="Name, channel or author…")throw new Error("Locale changed file selection, ordering or filters");
    dlg().querySelector<HTMLButtonElement>("#file-download")!.click();if(saves.length!==1||saves[0]!==base)throw new Error("Download object changed");
    choose("ru");await wait(()=>title()==="Менеджер файлов"&&count()==="Файлов: 2","legacy Russian");setQuery("no match");await wait(()=>count()==="Файлов: 0"&&rows().length===0,"empty result");if(!dlg().querySelector<HTMLButtonElement>("#file-download")!.disabled)throw new Error("Empty result enabled download");
    dlg().querySelector<HTMLButtonElement>('button[aria-label="Закрыть менеджер файлов"]')!.click();await wait(()=>!dlg().open&&document.activeElement===trigger,"closed and focus restored");if(jumps.length!==0)throw new Error("Unexpected jump");
    return ["files-toolbar-localized-controls-and-count","files-toolbar-stable-filter-sort-selection-and-download"];
  }finally{root.unmount();host.remove();}
}
