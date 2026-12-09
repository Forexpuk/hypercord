import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateFilesDialog } from "../../src/components/template/TemplateFilesDialog";
import type { ChatMessage } from "../../src/lib/chat-types";
import type { Channel } from "../../src/lib/app-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runFilesPreviewLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const channels:Channel[]=[{channel_id:"dm",name:"dm",kind:"dm"}];
  const base:ChatMessage={seq:1,message_id:"a",channel_id:"dm",sender_user_id:"unknown",sender_device_id:"fixture",key_epoch:1,text:"",created_at:1700000000,file_blob_id:"blob-a",file_name:"Report {name} 日本語.txt",file_size:1024};
  const second:ChatMessage={...base,seq:2,message_id:"b",file_blob_id:"blob-b",file_name:"Archive.zip",created_at:1699999999};
  const messages=[base,second];const members: []=[];
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"dialogs.files.preview.loading":"プレビューを読み込み中…","dialogs.files.preview.decryptError":"復号できません","dialogs.files.channel.dm":"{name} · DM","dialogs.files.channel.private":"個人チャット"}};
  const requests:Array<{msg:ChatMessage;resolve:(v:Uint8Array|null)=>void;reject:(v:unknown)=>void}>=[];
  const fetchPreview=(msg:ChatMessage)=>new Promise<Uint8Array|null>((resolve,reject)=>requests.push({msg,resolve,reject}));
  let choose:(locale:string)=>void=()=>{};let markDeleted:(ids:Set<string>)=>void=()=>{};const jumps:ChatMessage[]=[];
  function Fixture(){const [locale,setLocale]=useState("en");const [open,setOpen]=useState(false);const [deleted,setDeleted]=useState(new Set<string>());choose=setLocale;markDeleted=setDeleted;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><button data-testid="preview-trigger" onClick={()=>setOpen(true)}>Open fixture</button><TemplateFilesDialog open={open} onClose={()=>setOpen(false)} messages={messages} channels={channels} members={members} activeChannelId="dm" deletedBlobIds={deleted} onFetchDecryptedFile={fetchPreview} onSaveFileAs={()=>{}} onJumpToMessage={msg=>jumps.push(msg)} onUploadFile={async()=>{}}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Files preview fixture: "+label);};
  const dlg=()=>host.querySelector<HTMLDialogElement>("#files-dialog")!;const detail=()=>dlg().querySelector("#file-detail")!;const rows=()=>Array.from(dlg().querySelectorAll<HTMLButtonElement>('[data-testid="files-list-item"]'));const query=()=>dlg().querySelector<HTMLInputElement>("#file-search")!;const option=()=>dlg().querySelector<HTMLOptionElement>('#file-channel-filter option[value="dm"]')!;
  const setQuery=(value:string)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(query(),value);query().dispatchEvent(new Event("input",{bubbles:true}));};
  try{root.render(<Fixture/>);await wait(()=>!!host.querySelector('[data-testid="preview-trigger"]'),"mounted");const trigger=host.querySelector<HTMLButtonElement>('[data-testid="preview-trigger"]')!;trigger.focus();trigger.click();await wait(()=>dlg().open&&requests.length===1,"preview request");
    if(option().text!=="DM · Direct chat"||!detail().textContent?.includes("Decrypting E2EE preview…")||!rows()[0].textContent?.includes("Member"))throw new Error("English file preview missing");
    setQuery("ЛС");await wait(()=>rows().length===2,"legacy DM matching");const original=rows();const originalInput=query();originalInput.focus();choose("ja");await wait(()=>option().text==="個人チャット · DM"&&!!detail().textContent?.includes("プレビューを読み込み中…"),"Japanese pending preview");
    if(requests.length!==1||requests[0].msg!==base||query()!==originalInput||query().value!=="ЛС"||document.activeElement!==originalInput||rows()[0]!==original[0]||rows()[1]!==original[1])throw new Error("Locale changed preview request, search or identity");
    requests[0].resolve(null);await wait(()=>!!detail().textContent?.includes("復号できません"),"localized missing preview");choose("en");await wait(()=>!!detail().textContent?.includes("Could not decrypt file for preview."),"live English error");
    rows()[1].click();await wait(()=>!!detail().textContent?.includes("Preview unavailable for this file type"),"binary preview");rows()[0].click();await wait(()=>requests.length===2,"retry selection");requests[1].reject(new Error("External {name} 日本語"));await wait(()=>!!detail().textContent?.includes("External {name} 日本語"),"external error");choose("ja");await wait(()=>option().text==="個人チャット · DM","switch again");if(!detail().textContent?.includes("External {name} 日本語")||Number(requests.length)!==2)throw new Error("External error changed or refetched");
    rows()[1].click();await wait(()=>rows()[1].getAttribute("aria-pressed")==="true","binary selection");rows()[0].click();await wait(()=>requests.length===3,"third preview");requests[2].resolve(new TextEncoder().encode("Literal {count} 日本語"));await wait(()=>detail().querySelector("pre")?.textContent==="Literal {count} 日本語","text preview");choose("en");await wait(()=>option().text==="DM · Direct chat","English return");if(detail().querySelector("pre")?.textContent!=="Literal {count} 日本語"||Number(requests.length)!==3)throw new Error("Locale changed text preview");
    markDeleted(new Set(["blob-a"]));await wait(()=>!!detail().textContent?.includes("File deleted from the server and unavailable for download.")&&dlg().querySelector<HTMLButtonElement>("#file-download")!.disabled,"deleted state");choose("ru");await wait(()=>option().text==="ЛС · Личный чат"&&!!detail().textContent?.includes("Файл удалён с сервера"),"Russian compatibility");
    const jump=Array.from(detail().querySelectorAll<HTMLButtonElement>("button")).find(b=>b.textContent?.trim()==="К сообщению")!;jump.click();await wait(()=>!dlg().open&&jumps.length===1,"jump closes");if(jumps[0]!==base)throw new Error("Jump object changed");
    return ["files-preview-locale-stable-legacy-dm-search-and-fetch","files-preview-live-errors-and-literal-content","files-preview-deleted-state-and-exact-jump"];
  }finally{root.unmount();host.remove();}
}
