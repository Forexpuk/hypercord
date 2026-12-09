import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspaceReceiptLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const base:ChatMessage={seq:1,message_id:"read-fixture",channel_id:"dm-bob",sender_user_id:"u-admin",sender_device_id:"dev-1",key_epoch:1,text:"Literal {name} 日本語",created_at:1700000000,delivery_status:"sent",edited_at:1700000001,pinned:true};
  const sent:ChatMessage={...base,seq:2,message_id:"sent-fixture",created_at:base.created_at+600,edited_at:undefined,pinned:false};
  const pending:ChatMessage={...sent,seq:0,message_id:"pending-fixture",created_at:sent.created_at+600,delivery_status:"sending"};
  const continuation:ChatMessage={...pending,message_id:"continuation-fixture",created_at:pending.created_at+1};
  const failed:ChatMessage={...pending,message_id:"failed-fixture",created_at:pending.created_at+600,delivery_status:"failed"};
  const messages=[base,sent,pending,continuation,failed];const retry:string[]=[];const removed:string[]=[];
  const props=makeWorkspaceProps({messages,readUpToByPeer:{"u-bob":1},onRetryMessage:id=>retry.push(id),onDeleteFailedMessage:id=>removed.push(id)});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.receipt.failed":"未配信","workspace.receipt.sending":"送信中…","workspace.message.retry":"再試行","workspace.message.edited":"(編集済み)"}};
  let choose:(locale:string)=>void=()=>{};let updateRead:(value:number)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");const [read,setRead]=useState(1);choose=setLocale;updateRead=setRead;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props} readUpToByPeer={{"u-bob":read}}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace receipt fixture: "+label);};
  const row=(id:string)=>host.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;const receipt=(m:ChatMessage)=>row(m.message_id).querySelector<HTMLElement>(".receipt")!;
  const check=(m:ChatMessage,label:string,glyph:string,read?:string)=>{const el=receipt(m);if(!el||el.getAttribute("aria-label")!==label||el.textContent?.trim()!==glyph||(read!==undefined&&(el.getAttribute("data-read")!==read||el.title!==label)))throw new Error(`Receipt mismatch: ${m.message_id}`);};
  const action=(name:string)=>Array.from(row(failed.message_id).querySelectorAll<HTMLButtonElement>("button")).find(b=>b.textContent?.trim()===name)!;
  try {root.render(<Fixture/>);await wait(()=>!!row(failed.message_id),"mounted");
    if(receipt(base).title!=="Read"||!row(base.message_id).textContent?.includes("(edited)")||!row(base.message_id).querySelector('[title="Pinned"]'))throw new Error("English message receipt missing");
    check(base,"Read","✓✓","true");check(sent,"Sent","✓","false");check(pending,"Sending…","…","false");check(continuation,"Sending…","…");check(failed,"Not delivered","!","false");
    const nodes=messages.map(m=>row(m.message_id));const badges=messages.map(receipt);const retryButton=action("Retry");retryButton.focus();choose("ja");await wait(()=>action("再試行")===retryButton&&receipt(failed).title==="未配信","Japanese status");
    check(base,"Read","✓✓","true");check(pending,"送信中…","…","false");check(continuation,"送信中…","…");check(failed,"未配信","!","false");
    if(messages.some((m,i)=>row(m.message_id)!==nodes[i]||receipt(m)!==badges[i])||document.activeElement!==retryButton||!row(base.message_id).textContent?.includes("(編集済み)")||!row(base.message_id).textContent?.includes(base.text)||!action("Delete"))throw new Error("Locale changed message, receipt, focus or fallback");
    retryButton.click();action("Delete").click();if(JSON.stringify(retry)!==JSON.stringify([failed.message_id])||JSON.stringify(removed)!==JSON.stringify([failed.message_id]))throw new Error("Failed message action target changed");
    updateRead(2);await wait(()=>receipt(sent).getAttribute("data-read")==="true","read state update");check(sent,"Read","✓✓","true");choose("ru");await wait(()=>receipt(failed).title==="Не доставлено","Russian compatibility");check(failed,"Не доставлено","!","false");check(pending,"Отправка…","…","false");check(continuation,"Отправка…","…");if(!row(base.message_id).textContent?.includes("(ред.)")||!action("Повторить")||!action("Удалить"))throw new Error("Legacy labels changed");
    return ["workspace-receipt-localized-accessible-status-and-identity","workspace-receipt-exact-retry-delete-and-read-state"];
  }finally{root.unmount();host.remove();}
}
