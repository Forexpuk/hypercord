import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import { QUICK_REACTIONS } from "../../src/lib/app-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runMessageMenuLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const own:ChatMessage={seq:1,message_id:"menu-own",channel_id:"dm-bob",sender_user_id:"u-admin",sender_device_id:"dev-1",key_epoch:1,text:"Literal {emoji} 日本語",created_at:1700000000};
  const peer:ChatMessage={...own,seq:2,message_id:"menu-peer",sender_user_id:"u-bob",pinned:true};
  const call:ChatMessage={...peer,seq:3,message_id:"menu-call",text:"📞CALL:::u-admin:::04:12"};
  const messages=[own,peer,call];const replies:Array<ChatMessage|null>=[],edits:Array<ChatMessage|null>=[],pins:Array<[string,boolean]>=[],reactions:Array<[string,string]>=[],copied:string[]=[];
  const props=makeWorkspaceProps({messages,setReplyingTo:m=>replies.push(m),setEditingMsg:m=>edits.push(m),onPinMessage:(id,pinned)=>pins.push([id,pinned]),onToggleReaction:(id,emoji)=>reactions.push([id,emoji]),onSendThreadReply:async()=>{}});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.context.actions":"操作","workspace.context.reaction":"{emoji} のリアクション","workspace.context.reply":"返信","workspace.context.pin":"固定する"}};
  const descriptor=Object.getOwnPropertyDescriptor(navigator,"clipboard");let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Message menu fixture: "+label);};
  const menu=()=>host.querySelector<HTMLElement>("#ctx-menu");const items=()=>Array.from(menu()?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')||[]);const item=(name:string)=>items().find(b=>b.textContent?.trim()===name);const control=(m:ChatMessage)=>host.querySelector<HTMLButtonElement>(`[data-message-id="${m.message_id}"] .ctx-row-control`)!;
  const open=async(m:ChatMessage)=>{const c=control(m);c.focus();c.click();await wait(()=>!!menu()&&c.getAttribute("aria-expanded")==="true"&&document.activeElement===items()[0],"open and focus");};
  const close=async()=>{menu()!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));await wait(()=>!menu(),"close");};
  try {Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(value:string)=>{copied.push(value);}}});root.render(<Fixture/>);await wait(()=>!!control(own),"mounted");await open(own);
    if(menu()?.getAttribute("aria-label")!=="Actions"||menu()?.querySelector('[role="group"]')?.getAttribute("aria-label")!=="Reactions"||!item("Reply")||!item("Reply in thread")||!item("Copy text")||!item("Pin")||!item("Edit")||!item("Delete"))throw new Error("English message menu missing");
    const original=menu(),nodes=items(),reply=item("Reply")!;reply.focus();choose("ja");await wait(()=>menu()?.getAttribute("aria-label")==="操作"&&item("返信")===reply,"Japanese menu");
    if(menu()!==original||items().some((b,i)=>b!==nodes[i])||document.activeElement!==reply||items()[0].getAttribute("aria-label")!==`${QUICK_REACTIONS[0]} のリアクション`||!item("固定する")||!item("Copy text")||!item("Edit"))throw new Error("Locale changed menu identity, focus or actions");
    menu()!.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true,cancelable:true}));if(document.activeElement!==items().at(-1))throw new Error("Keyboard navigation changed");await close();await wait(()=>document.activeElement===control(own),"restore focus");
    await open(own);item("返信")!.click();await wait(()=>!menu()&&replies.length===1,"reply");if(replies[0]!==own)throw new Error("Reply target changed");await open(own);items()[0].click();await wait(()=>!menu(),"reaction");if(JSON.stringify(reactions)!==JSON.stringify([[own.message_id,QUICK_REACTIONS[0]]]))throw new Error("Reaction target changed");
    await open(own);item("固定する")!.click();await wait(()=>!menu(),"pin");await open(peer);if(item("Edit")||!item("Unpin"))throw new Error("Peer action availability changed");item("Unpin")!.click();await wait(()=>!menu(),"unpin");if(JSON.stringify(pins)!==JSON.stringify([[own.message_id,true],[peer.message_id,false]]))throw new Error("Pin target changed");
    await open(own);item("Copy text")!.click();await wait(()=>copied.length===1&&!menu(),"copy");if(copied[0]!==own.text)throw new Error("Copy payload changed");await open(own);item("Edit")!.click();await wait(()=>edits.length===1&&!menu(),"edit");if(edits[0]!==own)throw new Error("Edit target changed");
    const callRow=host.querySelector<HTMLElement>(`[data-message-id="${call.message_id}"]`)!;if(control(call)||!callRow.classList.contains("system-entry"))throw new Error("System call gained a message menu control");callRow.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));if(menu())throw new Error("System call opened a message menu");choose("ru");await open(peer);if(!item("Открепить")||!item("Ответить")||!item("Копировать текст"))throw new Error("Legacy labels changed");await close();
    return ["message-menu-localized-labels-and-stable-focus","message-menu-exact-actions-and-eligibility"];
  }finally{root.unmount();host.remove();if(descriptor)Object.defineProperty(navigator,"clipboard",descriptor);else Reflect.deleteProperty(navigator,"clipboard");}
}
