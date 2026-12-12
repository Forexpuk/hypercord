import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspaceHistoryLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const first:ChatMessage={seq:1,message_id:"history-first",channel_id:"dm-bob",sender_user_id:"u-bob",sender_device_id:"dev-2",key_epoch:1,text:"Literal {names} 日本語",created_at:1700000000};
  const second:ChatMessage={...first,seq:2,message_id:"history-second",created_at:first.created_at+60};
  const third:ChatMessage={...first,seq:3,message_id:"history-third",created_at:first.created_at+86400};
  const messages=[first,second,third];let loads=0;
  const props=makeWorkspaceProps({messages,hasMore:true,typingUserIds:["u-bob","unknown-fixture"],onLoadOlder:()=>{loads++;}});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.history.load":"以前のメッセージ","workspace.history.typing":"入力中: {names}"}};
  let choose:(locale:string)=>void=()=>{};let setPending:(value:boolean)=>void=()=>{};let setMessages:(value:ChatMessage[])=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");const [pending,updatePending]=useState(false);const [current,updateMessages]=useState(messages);choose=setLocale;setPending=updatePending;setMessages=updateMessages;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props} messages={current} loadingOlder={pending}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace history fixture: "+label);};
  const feed=()=>host.querySelector<HTMLElement>('#messages')!;const scroll=()=>feed().parentElement!;const load=()=>feed().querySelector<HTMLButtonElement>('button.date')!;const rows=()=>Array.from(feed().querySelectorAll<HTMLElement>('[data-message-id]'));const dates=()=>Array.from(feed().querySelectorAll<HTMLElement>('div.date')).slice(0,2);const day=(locale:string,unix:number)=>new Date(unix*1000).toLocaleDateString(locale,{day:"numeric",month:"long",year:"numeric"});const time=(locale:string,unix:number)=>new Date(unix*1000).toLocaleTimeString(locale,{hour:"2-digit",minute:"2-digit"});
  try {root.render(<Fixture/>);await wait(()=>!!feed()&&rows().length===3,"mounted");
    if(load().textContent?.trim()!=="Load previous messages"||scroll().getAttribute("aria-label")!=="Scroll message history"||feed().getAttribute("aria-label")!=="Messages"||dates()[0].textContent!==day("en",first.created_at)||rows()[0].querySelector("time")?.textContent!==time("en",first.created_at))throw new Error("English history presentation missing");
    const original=rows();const originalDates=dates();const originalLoad=load();const originalScroll=scroll();const originalClasses=original.map(x=>x.className);originalLoad.focus();choose("ja");await wait(()=>load().textContent?.trim()==="以前のメッセージ"&&dates()[0].textContent===day("ja",first.created_at),"Japanese history");
    if(load()!==originalLoad||scroll()!==originalScroll||document.activeElement!==originalLoad||rows().some((x,i)=>x!==original[i]||x.className!==originalClasses[i])||dates().some((x,i)=>x!==originalDates[i])||rows()[0].querySelector("time")?.textContent!==time("ja",first.created_at)||host.querySelector("#hc-typing-live")?.textContent!=="入力中: Боб, Member"||!rows()[0].textContent?.includes(first.text))throw new Error("Locale changed history grouping, content or focus");
    originalLoad.click();if(loads!==1)throw new Error("Load callback changed");setPending(true);await wait(()=>load().disabled&&load().textContent?.trim()==="Loading history…","pending load fallback");choose("ru");await wait(()=>load().textContent?.trim()==="Загрузка истории…"&&dates()[0].textContent===day("ru-RU",first.created_at),"Russian compatibility");if(!load().disabled||rows().some((x,i)=>x!==original[i])||loads!==1)throw new Error("Locale reset load state");
    setPending(false);setMessages([]);await wait(()=>rows().length===0&&feed().textContent?.includes("Напишите первое сообщение")===true,"empty history");choose("en");await wait(()=>feed().textContent?.includes("End-to-end encryption is active · Write the first message")===true,"English empty history");
    return ["workspace-history-localized-dates-and-stable-grouping","workspace-history-load-and-empty-state"];
  }finally{root.unmount();host.remove();}
}
