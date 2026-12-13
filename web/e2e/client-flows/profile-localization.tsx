import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ProfileDialog } from "../../src/components/template/TemplateDialogs";
import type { SessionData } from "../../src/lib/app-types";
import type { Member } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";

export async function runProfileLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const session: SessionData = {
    token: "fixture", userId: "fixture", username: "fixture", role: "member", deviceId: "fixture",
    kekB64: "", bundleVersion: 1, bundleRevision: 1,
    bundleRevisionGeneration: "0123456789abcdef0123456789abcdef",
    bundle: { v: 1, auth_seed: "", identity_seed: "", room_keys: {} },
  };
  const member: Member = {user_id:"fixture",username:"fixture",display_name:"Исходное имя",bio:"Исходный текст",avatar_color:"#112233",avatar_url:"",role:"member",identity_pubkey:"",status_text:"Исходный статус",status_color:"#334455",online:true,online_device_ids:[]};
  const catalogs = {ja: {"dialogs.profile.title":"プロフィール", "dialogs.profile.close":"プロフィールを閉じる", "dialogs.profile.presence.dnd":"取り込み中", "dialogs.profile.name":"表示名", "dialogs.profile.bio.placeholder":"自己紹介", "dialogs.profile.saving":"保存中…"}};
  let choose:(locale:string)=>void=()=>{};
  let presence:(status:string)=>void=()=>{};
  let release:(()=>void)|undefined;
  const writes: unknown[]=[];
  let securityOpens=0;
  let logoutCalls=0;
  function Fixture(){
    const [locale,setLocale]=useState("en");
    const [status,setStatus]=useState("dnd");
    const [open,setOpen]=useState(false);
    choose=setLocale;presence=setStatus;
    return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><button type="button" data-testid="profile-trigger" onClick={()=>setOpen(true)}>Open fixture</button><ProfileDialog open={open} onClose={()=>setOpen(false)} session={session} selfMember={member} presenceStatus={status} onSaveProfile={patch=>{writes.push(patch);return new Promise<void>(resolve=>{release=resolve;});}} onLogout={()=>{logoutCalls++;}} onOpenSecurity={()=>{securityOpens++;}}/></CoreMessageProvider>;
  }
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Profile locale fixture: "+label);};
  const dialog=()=>host.querySelector<HTMLDialogElement>("#profile-dialog");
  const title=()=>dialog()?.querySelector("h3")?.textContent;
  const badge=()=>dialog()?.querySelector("#profile-badge")?.textContent?.trim();
  const input=()=>dialog()?.querySelector<HTMLInputElement>("#display-name");
  const bio=()=>dialog()?.querySelector<HTMLTextAreaElement>("#profile-bio");
  const status=()=>dialog()?.querySelector<HTMLInputElement>('input[maxlength="40"]');
  const submit=()=>dialog()?.querySelector<HTMLButtonElement>('button[type="submit"]');
  const setText=(el:HTMLInputElement|HTMLTextAreaElement,value:string)=>{
    const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,"value")!.set!.call(el,value);
    el.dispatchEvent(new Event("input",{bubbles:true}));
  };
  try {
    root.render(<Fixture/>);
    await wait(()=>Boolean(host.querySelector('[data-testid="profile-trigger"]')),"Fixture ready");
    const trigger=host.querySelector<HTMLButtonElement>('[data-testid="profile-trigger"]')!;
    trigger.focus();trigger.click();
    await wait(()=>dialog()?.open===true && title()==="My profile" && input()?.value===member.display_name,"English profile");
    const initial=dialog()!;const originalInput=input()!;const originalBio=bio()!;const originalStatus=status()!;
    for(const text of ["Avatar, name and information about you.","Member","Do not disturb","PROFILE","Display name","About me","Status","Security","Sign out","Cancel","Save"])if(!initial.textContent?.includes(text))throw new Error("Missing English profile label: "+text);
    if(initial.getAttribute("aria-labelledby")!=="profile-title" || originalBio.placeholder!=="A little about yourself" || originalStatus.placeholder!=="What are you working on?")throw new Error("Profile accessibility baseline");
    setText(originalInput," Новое имя ");setText(originalBio,"  Текст {name} 日本語  ");setText(originalStatus,"  Мой статус  ");
    await wait(()=>initial.querySelector("#profile-name")?.textContent===" Новое имя ","Draft input reflected");
    originalBio.focus();originalBio.setSelectionRange(2,7);
    choose("ja");
    await wait(()=>title()==="プロフィール" && badge()==="取り込み中" && bio()?.placeholder==="自己紹介","Japanese profile");
    if(dialog()!==initial || input()!==originalInput || bio()!==originalBio || status()!==originalStatus || originalInput.value!==" Новое имя " || originalBio.value!=="  Текст {name} 日本語  " || originalStatus.value!=="  Мой статус  " || document.activeElement!==originalBio || originalBio.selectionStart!==2 || originalBio.selectionEnd!==7 || !initial.textContent?.includes("Member") || !initial.textContent?.includes("表示名"))throw new Error("Locale switch changed draft, focus, selection or fallback");
    presence("idle");await wait(()=>badge()==="Away","Presence fallback");
    presence("unknown");await wait(()=>badge()==="Online","Existing unknown presence fallback");
    choose("en");await wait(()=>title()==="My profile","English restored");
    submit()!.click();await wait(()=>submit()?.disabled===true && submit()?.textContent?.trim()==="Saving…" && writes.length===1,"Save pending");
    choose("ja");await wait(()=>submit()?.textContent?.trim()==="保存中…","Pending status translated");
    if(!submit()?.disabled || dialog()!==initial || writes.length!==1 || originalBio.value!=="  Текст {name} 日本語  ")throw new Error("Locale switch changed pending save");
    const expected={display_name:"Новое имя",bio:"Текст {name} 日本語",avatar_color:"#112233",avatar_url:"",status_text:"Мой статус",status_color:"#334455"};
    if(JSON.stringify(writes[0])!==JSON.stringify(expected))throw new Error("Profile payload changed");
    release!();await wait(()=>dialog()?.open===false && document.activeElement===trigger,"Saved profile closes and restores focus");
    if(securityOpens!==0 || logoutCalls!==0 || writes.length!==1)throw new Error("Unexpected profile callbacks");
    return ["profile-catalog-draft-focus-and-presence","profile-live-saving-state-and-payload"];
  }finally{release?.();root.unmount();host.remove();}
}
