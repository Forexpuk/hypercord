import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { FileTransferBar } from "../../src/components/chat/MediaAttachments";
import type { FileTransferProgress } from "../../src/lib/file-transfer-v3";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runTransferLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const base:FileTransferProgress={id:"fixture",direction:"download",fileName:"Документ {phase} 日本語.zip",phase:"downloading",loadedBytes:1024,totalBytes:4096,percent:25};
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"transfer.phase.downloading":"ダウンロード中","transfer.label":"{name} · {phase}","units.bytes.kib":"{value} キビバイト"}};
  let choose:(locale:string)=>void=()=>{};let update:(value:FileTransferProgress|null)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");const [transfer,setTransfer]=useState<FileTransferProgress|null>(base);choose=setLocale;update=setTransfer;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><FileTransferBar transfer={transfer}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Transfer locale fixture: "+label);};
  const bar=()=>host.querySelector<HTMLElement>('[data-testid="file-download-progress"]');const label=()=>bar()?.querySelector("span")?.textContent?.trim();const progress=()=>bar()?.querySelectorAll("span")[1]?.textContent?.trim();const fill=()=>bar()?.querySelector<HTMLElement>('[style*="width"]');
  try {root.render(<Fixture/>);await wait(()=>!!bar(),"mounted");
    if(label()!=="Downloading: Документ {phase} 日本語.zip"||progress()!=="25% (1.0 KiB / 4.0 KiB)"||fill()?.style.width!=="25%")throw new Error("English transfer presentation missing");
    const original=bar();const originalFill=fill();choose("ja");await wait(()=>label()==="Документ {phase} 日本語.zip · ダウンロード中","Japanese transfer");
    if(bar()!==original||fill()!==originalFill||fill()?.style.width!=="25%"||progress()!=="25% (1.0 キビバイト / 4.0 キビバイト)")throw new Error("Locale changed progress or transfer identity");
    update({...base,phase:"error",error:"External {name} 日本語",percent:0,totalBytes:0});await wait(()=>label()==="Документ {phase} 日本語.zip · Error","partial fallback phase");
    if(progress()!=="0%"||fill()?.style.width!=="4%"||!bar()?.textContent?.includes("External {name} 日本語"))throw new Error("Error or zero-progress behavior changed");
    choose("ru");update({...base,phase:"done",loadedBytes:4096,percent:100});await wait(()=>label()==="Готово: Документ {phase} 日本語.zip","Russian legacy");
    if(progress()!=="100% (4.0 КБ / 4.0 КБ)"||fill()?.style.width!=="100%")throw new Error("Legacy progress changed");
    choose("en");
    for (const [phase, expected] of [["compressing", "Compressing photo"], ["encrypting", "Encrypting"], ["uploading", "Uploading"], ["decrypting", "Decrypting"], ["unexpected", "Error"]] as const) {
      update({...base,phase:phase as FileTransferProgress["phase"]});
      await wait(()=>label()===`${expected}: Документ {phase} 日本語.zip`, `phase ${phase}`);
    }
    update(null);await wait(()=>!bar(),"null transfer hidden");update({...base,direction:"upload",phase:"uploading"});await wait(()=>!!host.querySelector('[data-testid="file-upload-progress"]'),"upload identity");
    return ["transfer-localized-phases-units-and-literal-name", "transfer-live-locale-progress-and-error-identity"];
  }finally{root.unmount();host.remove();}
}
