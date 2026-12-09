import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspaceReplyMediaLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const url=URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3" fill="blue"/></svg>'],{type:"image/svg+xml"}));
  const original:ChatMessage={seq:1,message_id:"reply-original",channel_id:"dm-bob",sender_user_id:"unknown-fixture",sender_device_id:"dev-3",key_epoch:1,text:"Original {name} 日本語",created_at:1700000000};
  const image:ChatMessage={...original,seq:2,message_id:"reply-image",sender_user_id:"u-bob",file_blob_id:"fixture-blob",file_name:"Фото {name} 日本語.png",file_size:1024,reply_to:original.message_id,text:"Caption {name} 日本語"};
  const repeated:ChatMessage={...image,seq:3,message_id:"image-no-caption",reply_to:undefined,text:`Файл: ${image.file_name}`};
  const messages=[original,image,repeated];const props=makeWorkspaceProps({messages,inlineImageUrls:{"fixture-blob":url}});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.message.replyLine":"{preview} — {name}","workspace.message.replyFallback":"返信","workspace.message.openImage":"{name} を開く"}};
  let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace reply/media fixture: "+label);};
  const row=(id:string)=>host.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;const reply=()=>row(image.message_id).querySelector<HTMLElement>(".reply-line")!;const button=()=>row(image.message_id).querySelector<HTMLButtonElement>(".media-open")!;const thumb=()=>button().querySelector<HTMLImageElement>("img")!;const viewer=()=>host.querySelector<HTMLDialogElement>("#media-viewer")!;
  try {root.render(<Fixture/>);await wait(()=>!!row(image.message_id)&&thumb().naturalWidth===2,"image decoded");
    if(reply().textContent?.trim()!=="Reply: Original {name} 日本語"||button().getAttribute("aria-label")!==`Open image: ${image.file_name}`)throw new Error("English reply/media presentation missing");
    const nodes=messages.map(m=>row(m.message_id));const r=reply(), b=button(), img=thumb();b.focus();choose("ja");await wait(()=>reply().textContent?.trim()==="Original {name} 日本語 — 返信"&&b.getAttribute("aria-label")===`${image.file_name} を開く`,"Japanese reply and image");
    if(messages.some((m,i)=>row(m.message_id)!==nodes[i])||reply()!==r||button()!==b||thumb()!==img||document.activeElement!==b||img.src!==url||img.alt!==image.file_name||img.draggable||img.naturalHeight!==3||!row(image.message_id).textContent?.includes(image.text)||row(repeated.message_id).textContent?.includes(repeated.text))throw new Error("Locale changed message/image identity, caption or focus");
    r.click();await wait(()=>row(original.message_id).classList.contains("match"),"jump to exact replied message");b.focus();b.click();await wait(()=>viewer().open&&viewer().querySelector<HTMLImageElement>("#media-full")?.naturalWidth===2,"open real media");const link=viewer().querySelector<HTMLAnchorElement>("a[download]")!;
    if(link.href!==url||link.download!==image.file_name)throw new Error("Viewer payload changed");choose("ru");await wait(()=>viewer().querySelector("h3")?.textContent==="Просмотр вложения"&&b.getAttribute("aria-label")===`Открыть изображение: ${image.file_name}`,"Russian labels");if(link!==viewer().querySelector("a[download]")||link.download!==image.file_name||reply().textContent?.trim()!=="Ответ: Original {name} 日本語")throw new Error("Locale changed download name or legacy reply");
    viewer().querySelector<HTMLButtonElement>('button[aria-label="Закрыть окно"]')!.click();await wait(()=>!viewer().open&&document.activeElement===b,"close restores focus");
    return ["workspace-reply-media-localized-labels-and-literal-caption","workspace-reply-media-exact-jump-and-download-identity"];
  }finally{root.unmount();host.remove();URL.revokeObjectURL(url);}
}
