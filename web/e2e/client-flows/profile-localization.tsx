import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ProfileDialog } from "../../src/components/template/TemplateDialogs";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps, ADMIN_SESSION, MEMBER_SESSION, BASE_MEMBERS } from "../../src/components/template/__tests__/workspace-fixture";
import type { SessionData } from "../../src/lib/app-types";
import type { Member } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";

export async function runProfileLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const session: SessionData = {token:"fixture",userId:"fixture",username:"fixture",role:"member",deviceId:"fixture",kekB64:"",bundleVersion:1,bundle:{v:1,auth_seed:"",identity_seed:"",room_keys:{}}};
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

export async function runUnifiedProfileFlow(): Promise<string[]> {
  const host=document.createElement("section"), style=document.createElement("style");
  const root=createRoot(host);
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();
  document.head.appendChild(style);document.body.appendChild(host);
  const key="hc_template_ui_prefs_v2", previous=localStorage.getItem(key);
  const initialMembers=BASE_MEMBERS.map(m=>({...m,avatar_color:"#112233",avatar_url:"",bio:"Original bio",status_text:"Original status",status_color:"#334455"}));
  type Patch=Parameters<ReturnType<typeof makeWorkspaceProps>["onSaveProfile"]>[0];
  const writes: Patch[]=[];
  let settle: ((ok:boolean)=>void)|undefined;
  let changeMembers: (members:Member[])=>void=()=>{};
  let switchAccount: (session:SessionData)=>void=()=>{};
  let setLocale:(locale:string)=>void=()=>{};
  let logouts=0;
  const props=makeWorkspaceProps({
    onSaveProfile:patch=>{writes.push(patch);return new Promise<void>((resolve,reject)=>{settle=ok=>ok?resolve():reject(new Error("Fixture write rejected"));});},
    onLogout:()=>{logouts++;},
  });
  function Fixture(){
    const [session,setSession]=useState(ADMIN_SESSION);
    const [members,setMembers]=useState<Member[]>(initialMembers);
    const [locale,setLanguage]=useState("en");
    changeMembers=setMembers;switchAccount=setSession;setLocale=setLanguage;
    return <CoreMessageProvider value={createCoreMessageLookup(locale,{ja:{"dialogs.profile.title":"プロフィール","dialogs.profile.saveError":"保存できませんでした。"}})}>
      <TemplateWorkspace {...props} session={session} members={members}/>
    </CoreMessageProvider>;
  }
  const q=<T extends HTMLElement=HTMLElement>(s:string)=>host.querySelector<T>(s)!;
  const wait=async(test:()=>boolean,label:string)=>{const end=performance.now()+5000;while(performance.now()<end){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}throw Error("Unified profile: "+label);};
  const dlg=()=>q<HTMLDialogElement>("#settings-dialog");
  const name=()=>q<HTMLInputElement>("#display-name");
  const bio=()=>q<HTMLTextAreaElement>("#profile-bio");
  const form=()=>q<HTMLFormElement>("#profile-form");
  const tab=(id:string)=>q<HTMLButtonElement>("#settings-tab-"+id);
  const selected=(id:string)=>tab(id)?.getAttribute("aria-selected")==="true";
  const submit=()=>form().querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const setText=(el:HTMLInputElement|HTMLTextAreaElement,value:string)=>{
    const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,"value")!.set!.call(el,value);
    el.dispatchEvent(new Event("input",{bubbles:true}));
  };
  const open=async()=>{
    const avatar=q<HTMLButtonElement>(".rail-footer .account-avatar");
    avatar.focus();avatar.click();
    await wait(()=>dlg().open&&selected("profile")&&!!name(),"avatar opens profile");
    if(host.querySelector("#profile-dialog")||host.querySelectorAll(".rail-footer [data-open-settings]").length!==1)throw Error("Duplicate account UI");
    return avatar;
  };
  try{
    root.render(<Fixture/>);
    await wait(()=>!!q(".rail-footer .account-avatar"),"mounted");
    const avatar=await open();
    const modal=dlg(), originalName=name(), originalBio=bio();
    if(q(".settings-nav [role=tab]")!==tab("profile")||modal.querySelectorAll("[role=tab]").length!==8)throw Error("Profile is not first admin tab");
    setText(name()," New display ");setText(bio()," New bio ");
    setText(form().querySelector<HTMLInputElement>('input[maxlength="40"]')!," New status ");
    await wait(()=>q("#profile-name").textContent===" New display ","draft");
    // Navigation and incidental member/presence refresh must not discard edits.
    tab("appearance").click();await wait(()=>selected("appearance"),"appearance");
    changeMembers(initialMembers.map(m=>m.user_id===ADMIN_SESSION.userId?{...m,online:false,avatar_color:"#445566"}:m));
    tab("profile").click();await wait(()=>selected("profile"),"profile again");
    if(name()!==originalName||bio()!==originalBio||name().value!==" New display "||bio().value!==" New bio ")throw Error("Tab/member refresh lost draft");
    setLocale("ja");await wait(()=>tab("profile").textContent==="プロフィール","profile translation");
    if(name()!==originalName||name().value!==" New display ")throw Error("Translation lost draft");
    submit().click();
    await wait(()=>writes.length===1&&submit().disabled&&name().readOnly,"pending write");
    form().dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));
    if(writes.length!==1)throw Error("Duplicate profile write admitted");
    settle!(false);
    await wait(()=>q("#profile-form [role=alert]")?.textContent==="保存できませんでした。"&&!submit().disabled,"failed save");
    if(!modal.open||name().value!==" New display ")throw Error("Failure closed modal or lost draft");
    submit().click();await wait(()=>writes.length===2&&submit().disabled,"retry");
    const expected={display_name:"New display",bio:"New bio",avatar_color:"#445566",avatar_url:"",status_text:"New status",status_color:"#334455"};
    if(JSON.stringify(writes[1])!==JSON.stringify(expected))throw Error("Profile payload changed or lost current avatar");
    settle!(true);
    await wait(()=>q("#profile-form .profile-save-result")?.textContent==="Profile saved."&&!submit().disabled,"confirmed save");
    if(dlg()!==modal||!modal.open||name().value!=="New display")throw Error("Successful save closed unified settings");
    q<HTMLButtonElement>('[data-testid="profile-open-security-btn"]').click();
    await wait(()=>selected("security")&&document.activeElement===tab("security"),"same-dialog security navigation");
    if(dlg()!==modal||!modal.open||host.querySelector("#profile-dialog"))throw Error("Security opened another dialog");
    tab("profile").click();
    await wait(()=>selected("profile"),"return profile");
    // A pending old-account result must not change the new account's form.
    setText(name(),"Old account pending");
    await wait(()=>name().value==="Old account pending","old draft");
    submit().click();await wait(()=>writes.length===3&&submit().disabled,"old pending");
    switchAccount({...MEMBER_SESSION,token:"fixture-bob"});
    await wait(()=>name()?.value==="Боб"&&!tab("monitor")&&!tab("mcp"),"member account isolated");
    if(modal.querySelectorAll("[role=tab]").length!==6)throw Error("Member role gates lost");
    settle!(true);await new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r())));
    if(!modal.open||name().value!=="Боб"||q("#profile-form .profile-save-result"))throw Error("Old save leaked into new account");
    setText(name(),"Unsaved member");
    q<HTMLButtonElement>("#profile-cancel").click();
    await wait(()=>!dlg().open,"cancel closes");
    await open();
    if(name().value!=="Боб")throw Error("Cancelled draft persisted");
    setLocale("en");
    await wait(()=>tab("profile").textContent==="My profile","English restored");
    const logout=[...form().querySelectorAll<HTMLButtonElement>("button")].find(el=>el.textContent==="Sign out");
    if(!logout)throw Error("Missing account logout");
    logout.click();if(logouts!==1)throw Error("Logout callback changed");
    q<HTMLButtonElement>("#settings-dialog .modal-head .x").click();
    await wait(()=>!dlg().open&&document.activeElement===avatar,"close restores avatar focus");
    return ["rc9-unified-profile-navigation-save-and-retry","rc9-unified-profile-account-and-draft-isolation"];
  }finally{settle?.(false);root.unmount();host.remove();style.remove();if(previous===null)localStorage.removeItem(key);else localStorage.setItem(key,previous);}
}
