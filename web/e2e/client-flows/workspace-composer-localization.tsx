import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspaceComposerLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section"); document.body.appendChild(host); const root = createRoot(host);
  const msg: ChatMessage = {seq:1,message_id:"reply-fixture",channel_id:"dm-bob",sender_user_id:"u-bob",sender_device_id:"dev-2",key_epoch:1,text:"Original {preview} 日本語",created_at:1700000000};
  const own: ChatMessage = {...msg,seq:2,message_id:"edit-fixture",sender_user_id:"u-admin",text:"Editable {preview} 日本語"};
  const saved:Array<[ChatMessage,string]>=[];const sent:string[]=[];
  const props=makeWorkspaceProps({messages:[msg,own],onSendMessage:async text=>{sent.push(text);},onSaveEditMessage:async (m,text)=>{saved.push([m,text]);}});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.composer.reply":"{preview} — {name} に返信","workspace.composer.edit":"編集: {preview}","workspace.composer.placeholder":"メッセージを入力…","workspace.composer.sendQuiet":"通知せず送信"}};
  let choose:(locale:string)=>void=()=>{};let reply:(m:ChatMessage|null)=>void=()=>{};let edit:(m:ChatMessage|null)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");const [replyingTo,setReplyingTo]=useState<ChatMessage|null>(null);const [editingMsg,setEditingMsg]=useState<ChatMessage|null>(null);const [silentSend,setSilentSend]=useState(false);choose=setLocale;reply=setReplyingTo;edit=setEditingMsg;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props} replyingTo={replyingTo} setReplyingTo={setReplyingTo} editingMsg={editingMsg} setEditingMsg={setEditingMsg} silentSend={silentSend} setSilentSend={setSilentSend}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace composer fixture: "+label);};
  const draft=()=>host.querySelector<HTMLTextAreaElement>("#draft")!;const banner=()=>host.querySelector<HTMLElement>("#ctx-reply-banner");const label=()=>banner()?.querySelector(".ctx-reply-text")?.textContent?.trim();const submit=()=>host.querySelector<HTMLButtonElement>('#composer button[type=submit]')!;const quiet=()=>host.querySelector<HTMLButtonElement>("#silent-send")!;
  const change=(value:string)=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(draft(),value);draft().dispatchEvent(new Event("input",{bubbles:true}));};
  try {root.render(<Fixture/>);await wait(()=>!!draft(),"mounted");
    if(draft().placeholder!=="Write a message…"||draft().getAttribute("aria-label")!=="Message"||submit().getAttribute("aria-label")!=="Send"||!submit().disabled)throw new Error("English composer missing");
    change("  Draft {name} 日本語  ");reply(msg);await wait(()=>label()==="Reply to Боб: Original {preview} 日本語","reply banner");const original=draft();original.focus();original.setSelectionRange(3,8);const originalBanner=banner();choose("ja");await wait(()=>label()==="Original {preview} 日本語 — Боб に返信","Japanese reply");
    if(draft()!==original||banner()!==originalBanner||original.value!=="  Draft {name} 日本語  "||document.activeElement!==original||original.selectionStart!==3||original.selectionEnd!==8||original.placeholder!=="メッセージを入力…")throw new Error("Locale changed reply draft or selection");
    banner()!.querySelector<HTMLButtonElement>('button[aria-label="Cancel"]')!.click();await wait(()=>!banner(),"cancel reply");if(original.value!=="  Draft {name} 日本語  ")throw new Error("Cancel reply changed draft");
    edit(own);await wait(()=>label()==="編集: Editable {preview} 日本語"&&original.value===own.text,"edit opened");change("  Edited {name} 日本語  ");choose("en");await wait(()=>label()==="Editing: Editable {preview} 日本語","English edit");if(draft()!==original||draft().value!=="  Edited {name} 日本語  ")throw new Error("Locale changed edit draft");
    submit().click();await wait(()=>saved.length===1&&!banner()&&original.value==="  Draft {name} 日本語  ","edit saved and draft restored");if(saved[0][0]!==own||saved[0][1]!=="Edited {name} 日本語")throw new Error("Edit payload changed");
    edit(own);await wait(()=>!!banner()&&original.value===own.text,"edit reopened");change("discard me");choose("ru");await wait(()=>label()==="Редактирование: Editable {preview} 日本語","Russian edit");banner()!.querySelector<HTMLButtonElement>('button[aria-label="Отменить"]')!.click();await wait(()=>!banner()&&original.value==="  Draft {name} 日本語  ","cancel edit restores draft");
    quiet().click();await wait(()=>quiet().getAttribute("aria-pressed")==="true","quiet enabled");choose("ja");await wait(()=>submit().getAttribute("aria-label")==="通知せず送信","quiet label");if(quiet().getAttribute("aria-pressed")!=="true"||original.value!=="  Draft {name} 日本語  ")throw new Error("Locale changed quiet mode or draft");
    submit().click();await wait(()=>sent.length===1&&original.value==="","message sent");if(sent[0]!=="Draft {name} 日本語")throw new Error("Send payload changed");
    return ["workspace-composer-live-reply-and-edit-draft","workspace-composer-exact-edit-send-and-quiet-state"];
  }finally{root.unmount();host.remove();}
}
