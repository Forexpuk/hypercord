import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import type { FileTransferProgress } from "../../src/lib/file-transfer-v3";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspaceAttachmentLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section"); document.body.appendChild(host); const root = createRoot(host);
  const msg: ChatMessage = {seq:1,message_id:"attachment-fixture",channel_id:"dm-bob",sender_user_id:"u-bob",sender_device_id:"dev-2",key_epoch:1,text:"",created_at:1700000000,file_blob_id:"fixture-blob",file_name:"Report {name} 日本語.zip",file_size:2048};
  const upload: FileTransferProgress = {id:"upload-fixture",direction:"upload",fileName:"Upload {name} 日本語.txt",phase:"encrypting",loadedBytes:1024,totalBytes:4096,percent:25};
  const download: FileTransferProgress = {...upload,id:msg.message_id,direction:"download",fileName:msg.file_name!,phase:"decrypting"};
  const saved: ChatMessage[] = []; const sent: Array<[File,string|undefined]> = []; let dismissed = 0;
  const props = makeWorkspaceProps({messages:[msg],onDownloadFile:async m=>{saved.push(m);},onUploadFile:async (file,caption)=>{sent.push([file,caption]);},onDismissUploadProgress:()=>{dismissed++;}});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.attachments.remove":"削除: {name}","workspace.download.decrypting":"復号中…","units.bytes.kib":"{value} キビバイト","transfer.label":"{name} · {phase}"}};
  let choose:(locale:string)=>void=()=>{}; let setUpload:(value:FileTransferProgress)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");const [active,setActive]=useState(upload);choose=setLocale;setUpload=setActive;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props} activeUploadProgress={active} fileTransfers={{[msg.message_id]:download}}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace attachment fixture: "+label);};
  const line=()=>host.querySelector<HTMLButtonElement>(".file-line")!;const input=()=>host.querySelector<HTMLInputElement>('#composer input[type=file]')!;const draft=()=>host.querySelector<HTMLTextAreaElement>("#draft")!;
  const up=()=>host.querySelector<HTMLElement>('[data-testid="chat-upload-progress"]')!;const down=()=>host.querySelector<HTMLElement>('[data-testid="chat-download-progress"]')!;const chip=()=>host.querySelector<HTMLElement>(".composer-attachment-chip");const remove=()=>chip()?.querySelector<HTMLButtonElement>(".composer-attachment-remove");
  const label=(el:HTMLElement)=>el.querySelector(".chat-transfer-progress-name")?.textContent?.trim();
  const stage=(file:File)=>{const transfer=new DataTransfer();transfer.items.add(file);input().files=transfer.files;input().dispatchEvent(new Event("change",{bubbles:true}));};
  try {root.render(<Fixture/>);await wait(()=>!!line()&&!!up()&&!!down(),"mounted");
    if(!line().textContent?.includes("2.0 KiB")||label(up())!=="Encrypting: Upload {name} 日本語.txt"||label(down())!=="Decrypting E2EE…")throw new Error("English workspace attachments missing");
    const file=new File([new Uint8Array(1024)],"Draft {name} 日本語.txt",{type:"text/plain"});stage(file);await wait(()=>!!chip()&&document.activeElement===draft(),"file staged and focused");
    if(!chip()?.textContent?.includes("1.0 KiB")||remove()?.getAttribute("aria-label")!=="Remove file Draft {name} 日本語.txt")throw new Error("English staged file missing");
    const originalChip=chip(), originalLine=line(), originalUp=up(),originalDown=down(),originalDraft=draft();choose("ja");await wait(()=>remove()?.getAttribute("aria-label")==="削除: Draft {name} 日本語.txt"&&label(down())==="復号中…","Japanese labels");
    if(chip()!==originalChip||line()!==originalLine||up()!==originalUp||down()!==originalDown||draft()!==originalDraft||document.activeElement!==originalDraft||!chip()?.textContent?.includes("1.0 キビバイト")||!line().textContent?.includes("2.0 キビバイト")||label(up())!=="Upload {name} 日本語.txt · Encrypting"||up().getAttribute("aria-valuenow")!=="25"||down().getAttribute("aria-valuenow")!=="25")throw new Error("Locale changed staged file, focus or progress");
    line().click();if(saved.length!==1||saved[0]!==msg)throw new Error("Download object changed");
    setUpload({...upload,phase:"error",error:"External {name} 日本語"});await wait(()=>label(up())==="External {name} 日本語","literal error");
    choose("ru");await wait(()=>remove()?.getAttribute("aria-label")==="Убрать файл Draft {name} 日本語.txt"&&line().textContent?.includes("2.0 КБ")===true,"Russian compatibility");if(label(up())!=="External {name} 日本語")throw new Error("External error changed");
    up().querySelector<HTMLButtonElement>('button[aria-label="Скрыть статус загрузки"]')!.click();if(dismissed!==1)throw new Error("Dismiss callback changed");
    remove()!.click();await wait(()=>!chip(),"remove staged file");stage(file);await wait(()=>!!chip(),"restage");choose("en");await wait(()=>remove()?.getAttribute("aria-label")==="Remove file Draft {name} 日本語.txt","English restored");
    host.querySelector<HTMLButtonElement>('#composer button[type=submit]')!.click();await wait(()=>sent.length===1&&!chip(),"send file");if(sent[0][0]!==file||sent[0][1]!=="")throw new Error("Upload callback changed");
    return ["workspace-attachments-live-locale-and-stable-progress","workspace-attachments-staged-file-and-exact-callbacks"];
  }finally{root.unmount();host.remove();}
}
