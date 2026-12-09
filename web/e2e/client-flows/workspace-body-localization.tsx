import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { BASE_MEMBERS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspaceBodyLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const base:ChatMessage={seq:1,message_id:"call-known",channel_id:"dm-bob",sender_user_id:"u-bob",sender_device_id:"dev-2",key_epoch:1,text:"📞CALL:::u-bob:::04:12",created_at:1700000000};
  const unknown:ChatMessage={...base,seq:2,message_id:"call-unknown",text:"📞CALL:::12345678-1234-1234-1234-123456789abc:::00:42"};
  const todo:ChatMessage={...base,seq:3,message_id:"todo-fixture",text:"📋TODO:::Tasks {count} 日本語:::First|||Second {name}",todo_checks:[{item_idx:0,done:true}]};
  const poll:ChatMessage={...base,seq:4,message_id:"poll-fixture",text:"",poll:{question:"Question {count} 日本語",options:["A {name}","B"],multi:false},poll_votes:[{option_idx:0,user_id:"u-admin"},{option_idx:1,user_id:"u-bob"}]};
  const system:ChatMessage={...base,seq:5,message_id:"literal-system",is_system:true,text:"Literal system {duration} 日本語"};
  const messages=[base,unknown,todo,poll,system];const toggles:Array<[string,number,boolean]>=[];const votes:Array<[string,number]>=[];
  const members=BASE_MEMBERS.map(m=>m.user_id==="u-bob"?{...m,display_name:"Боб {duration} 日本語"}:m);
  const props=makeWorkspaceProps({messages,members,onToggleTodoItem:(id,index,done)=>toggles.push([id,index,done]),onVotePoll:(id,index)=>votes.push([id,index])});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.body.call":"{duration} · {peer} と通話","workspace.body.poll":"E2EE 投票 • {count}","preview.peer.member":"参加者"}};
  let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace body fixture: "+label);};
  const row=(id:string)=>host.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;const call=(id:string)=>row(id).querySelector<HTMLElement>('[data-testid="call-history-card"]')!;const pollCard=()=>row(poll.message_id).querySelector<HTMLElement>('[data-testid="poll-card"]')!;const todoItem=()=>row(todo.message_id).querySelector<HTMLInputElement>('[data-testid="todo-item-1"]')!;const vote=()=>pollCard().querySelector<HTMLButtonElement>('[data-testid="poll-option-1"]')!;
  try {root.render(<Fixture/>);await wait(()=>!!row(system.message_id),"mounted");
    if(call(base.message_id).textContent!=="Call with Боб {duration} 日本語 • duration 04:12"||call(unknown.message_id).textContent!=="Call with a member • duration 00:42"||!pollCard().textContent?.includes("E2EE poll • 2"))throw new Error("English message body missing");
    const nodes=messages.map(m=>row(m.message_id));const known=call(base.message_id), unknownCard=call(unknown.message_id), p=pollCard(), checkbox=todoItem(), button=vote();button.focus();choose("ja");await wait(()=>known.textContent==="04:12 · Боб {duration} 日本語 と通話"&&p.textContent?.includes("E2EE 投票 • 2")===true,"Japanese body");
    if(messages.some((m,i)=>row(m.message_id)!==nodes[i])||call(base.message_id)!==known||call(unknown.message_id)!==unknownCard||pollCard()!==p||todoItem()!==checkbox||vote()!==button||document.activeElement!==button||unknownCard.textContent!=="00:42 · 参加者 と通話"||Array.from(known.querySelectorAll("strong")).map(x=>x.textContent).join("|")!=="04:12|Боб {duration} 日本語"||!row(todo.message_id).textContent?.includes("Tasks {count} 日本語")||!p.textContent?.includes("Question {count} 日本語")||!p.textContent?.includes("A {name}")||!button.textContent?.includes("1 (50%)")||!row(system.message_id).textContent?.includes(system.text))throw new Error("Locale changed body identity, literal content or state");
    checkbox.click();button.click();if(JSON.stringify(toggles)!==JSON.stringify([[todo.message_id,1,true]])||JSON.stringify(votes)!==JSON.stringify([[poll.message_id,1]]))throw new Error("Message body callback changed");
    choose("ru");await wait(()=>known.textContent==="Звонок с Боб {duration} 日本語 • длительность 04:12"&&p.textContent?.includes("E2EE опрос • 2")===true,"Russian compatibility");if(call(unknown.message_id).textContent!=="Звонок с участником • длительность 00:42")throw new Error("Legacy peer fallback changed");
    return ["workspace-body-localized-call-and-poll-with-literal-content","workspace-body-stable-todo-poll-callbacks-and-identity"];
  }finally{root.unmount();host.remove();}
}
