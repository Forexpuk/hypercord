import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { GifDialog } from "../../src/components/template/TemplateDialogs";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runGifLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");document.body.appendChild(host);
  const root = createRoot(host);
  const url = URL.createObjectURL(new Blob([new Uint8Array([71,73,70,56,57,97])], {type:"image/gif"}));
  const catalogs = {ru: LEGACY_RUSSIAN, ja: {"dialogs.gif.search": "GIF検索", "dialogs.gif.send": "送信: {title}", "dialogs.gif.error": "GIFを読み込めません"}};
  const requests: Array<{path: string; signal?: AbortSignal; resolve: (value: Record<string,unknown>)=>void; reject: (error: unknown)=>void}> = [];
  const apiFetch = (path: string, opts?: RequestInit) => new Promise<Record<string,unknown>>((resolve,reject)=>requests.push({path,signal:opts?.signal??undefined,resolve,reject}));
  let choose:(locale:string)=>void=()=>{}; const selected:string[]=[];const uploads:File[]=[];
  function Fixture(){
    const [locale,setLocale]=useState("en");const [open,setOpen]=useState(false);choose=setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><button data-testid="gif-trigger" onClick={()=>setOpen(true)}>Open fixture</button><GifDialog open={open} onClose={()=>setOpen(false)} apiFetch={apiFetch} onSelectGifUrl={value=>selected.push(value)} onUploadLocalGif={file=>uploads.push(file)}/></CoreMessageProvider>;
  }
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("GIF locale fixture: "+label);};
  const dlg=()=>host.querySelector<HTMLDialogElement>("#gif-dialog")!;
  const query=()=>dlg().querySelector<HTMLInputElement>('input[type=search]')!;
  const rows=()=>Array.from(dlg().querySelectorAll<HTMLButtonElement>(".gif-choice"));
  const error=()=>dlg().querySelector("#gif-error")?.textContent;
  const setQuery=(value:string)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(query(),value);query().dispatchEvent(new Event("input",{bubbles:true}));};
  try{
    root.render(<Fixture/>);await wait(()=>!!host.querySelector('[data-testid="gif-trigger"]'),"fixture ready");const trigger=host.querySelector<HTMLButtonElement>('[data-testid="gif-trigger"]')!;
    trigger.focus();trigger.click();await wait(()=>dlg().open&&requests.length===1,"initial request");
    if(query().placeholder!=="Find GIF…"||query().getAttribute("aria-label")!=="Search GIFs")throw new Error("English GIF dialog missing");
    // API invocation precedes the React commit of the loading state.
    await wait(()=>!!dlg().textContent?.includes("Loading…"),"initial loading presentation");
    const original=query();setQuery("  猫 & dog  ");await wait(()=>requests.length===2,"search request");
    if(requests[0].signal?.aborted!==true || requests[1].signal?.aborted!==false)throw new Error("Superseded GIF request not cancelled");
    if(requests[1].path!=="/api/giphy?q="+encodeURIComponent("猫 & dog"))throw new Error("Query encoding changed");
    original.focus();choose("ja");await wait(()=>query().getAttribute("aria-label")==="GIF検索","Japanese search");
    if(query()!==original||original.value!=="  猫 & dog  "||document.activeElement!==original)throw new Error("Locale changed query or focus");
    requests[0].resolve({items:[{id:"old",title:"Stale",url}]});requests[1].resolve({items:[{id:"a",title:"猫 {title}",url},{id:"b",title:"",url:url+"#other"}]});
    await wait(()=>rows().length===2,"current results");const first=rows()[0];
    if(first.getAttribute("aria-label")!=="送信: 猫 {title}"||rows()[1].textContent!=="GIF 2"||dlg().textContent?.includes("Stale")||requests.length!==2)throw new Error("Result identity or locale changed API behavior");
    choose("en");await wait(()=>first.getAttribute("aria-label")==="Send GIF: 猫 {title}","English result");
    if(rows()[0]!==first||requests.length!==2)throw new Error("Locale recreated results or refetched");
    setQuery("error");await wait(()=>rows().length===0,"old results retired before new response");await wait(()=>requests.length===3,"error request");requests[2].reject("fixture fallback");await wait(()=>error()==="Could not load the GIF catalog","English fallback error");
    choose("ja");await wait(()=>error()==="GIFを読み込めません","live localized fallback error");
    setQuery("server");await wait(()=>requests.length===4,"server error request");requests[3].reject(new Error("External {title} 日本語"));await wait(()=>error()==="External {title} 日本語","raw external error");
    choose("ru");await wait(()=>query().placeholder==="Найти GIF…","Russian labels");if(error()!=="External {title} 日本語")throw new Error("External error changed");
    setQuery("empty");await wait(()=>requests.length===5,"empty request");requests[4].resolve({items:[]});await wait(()=>!!dlg().textContent?.includes("GIF не найдены."),"empty state");
    setQuery("select");await wait(()=>requests.length===6,"selection request");requests[5].resolve({items:[{id:"a",title:"猫",url}]});await wait(()=>rows().length===1,"selection ready");rows()[0].click();await wait(()=>!dlg().open&&selected.length===1,"selection closes");if(selected[0]!==url)throw new Error("Selection payload changed");
    trigger.focus();trigger.click();await wait(()=>dlg().open,"reopen");const file=new File([new Uint8Array([71,73,70,56,57,97])],"猫 {name}.gif",{type:"image/gif"});const files=new DataTransfer();files.items.add(file);const local=dlg().querySelector<HTMLInputElement>("#gif-local")!;local.files=files.files;local.dispatchEvent(new Event("change",{bubbles:true}));await wait(()=>!dlg().open&&uploads.length===1,"local upload closes");if(uploads[0]!==file||selected.length!==1)throw new Error("Local file payload changed");
    return ["gif-localized-query-and-stable-request", "gif-localized-fallback-and-external-errors", "gif-unchanged-selection-and-local-file-payload"];
  }finally{root.unmount();host.remove();URL.revokeObjectURL(url);}
}
