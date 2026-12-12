import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {TemplateWorkspace} from "../../src/components/template/TemplateWorkspace";
import {ADMIN_SESSION,makeWorkspaceProps} from "../../src/components/template/__tests__/workspace-fixture";
import {CoreMessageProvider} from "../../src/lib/localization/core-message-context";
import {createCoreMessageLookup,LEGACY_RUSSIAN} from "../../src/lib/localization/core-messages";
import type {ChatMessage} from "../../src/lib/chat-types";

export async function mountRC9VisualPickers(locale="en"){
  const host=document.createElement("section"),style=document.createElement("style");
  host.id="rc9-visual-pickers";
  host.style.cssText="position:fixed;inset:0;overflow:hidden";
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();
  document.head.appendChild(style);document.body.appendChild(host);
  const old=localStorage.getItem("hc_template_ui_prefs_v2");
  localStorage.setItem("hc_template_ui_prefs_v2",JSON.stringify({layout:"team"}));
  const root=createRoot(host);
  const messages:ChatMessage[]=[{
    seq:1,message_id:"picker-target",channel_id:"general",sender_user_id:"u-bob",sender_device_id:"fixture",key_epoch:1,
    text:"Message for reactions",created_at:1700000000,reactions:[{user_id:ADMIN_SESSION.userId,emoji:"🐱"}],
  },{
    seq:2,message_id:"picker-other",channel_id:"general",sender_user_id:"u-bob",sender_device_id:"fixture",key_epoch:1,
    text:"Other message",created_at:1700000001,
  }];
  const reactions:Array<[string,string]>=[],sent:string[]=[],uploads:string[]=[];
  const requests:Array<{path:string;signal?:AbortSignal}>=[];
  const canvas=document.createElement("canvas");canvas.width=160;canvas.height=100;
  const ctx=canvas.getContext("2d")!;
  const gifs=Array.from({length:16},(_,i)=>{
    ctx.fillStyle=i%2?"#293f58":"#72556d";ctx.fillRect(0,0,160,100);
    ctx.fillStyle="#d8dce2";ctx.fillRect(18+i*2,20,90,60);
    return {id:"fixture-"+i,title:"Fixture "+i,url:"https://example.invalid/gif-"+i+".gif",preview:canvas.toDataURL()};
  });
  const apiFetch=async(path:string,opts?:RequestInit)=>{
    if(path.startsWith("/api/giphy")){
      requests.push({path,signal:opts?.signal??undefined});
      return {items:gifs.filter(g=>g.title.toLowerCase().includes(new URL(path,location.href).searchParams.get("q")?.toLowerCase()??""))};
    }
    return {};
  };
  const props=makeWorkspaceProps({apiFetch,session:ADMIN_SESSION,
    onToggleReaction:(id,emoji)=>reactions.push([id,emoji]),onSendMessage:async text=>{sent.push(text);},
    onUploadFile:async file=>{uploads.push(file.name);}});
  let select:(id:string)=>void=()=>{},remove:(id:string)=>void=()=>{};
  function Fixture(){
    const [active,setActive]=useState("general");
    const [all,setAll]=useState(messages);
    select=setActive;remove=id=>setAll(old=>old.filter(m=>m.message_id!==id));
    return <CoreMessageProvider value={createCoreMessageLookup(locale,{ru:LEGACY_RUSSIAN})}>
      <TemplateWorkspace {...props} activeChannelId={active} onSelectChannel={setActive} messages={all.filter(m=>m.channel_id===active)}/>
    </CoreMessageProvider>;
  }
  root.render(<Fixture/>);
  return {reactions,sent,uploads,requests:()=>requests.map(r=>({path:r.path,aborted:r.signal?.aborted??null})),
    select:(id:string)=>select(id),remove:(id:string)=>remove(id),
    dispose:()=>{root.unmount();host.remove();style.remove();if(old===null)localStorage.removeItem("hc_template_ui_prefs_v2");else localStorage.setItem("hc_template_ui_prefs_v2",old);}};
}

export async function runRC9PickerFlow():Promise<string[]> {
  const fixture=await mountRC9VisualPickers();
  const q=<T extends HTMLElement=HTMLElement>(s:string)=>document.querySelector<T>("#rc9-visual-pickers "+s)!;
  const wait=async(test:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}
    throw Error("RC9 picker: "+label);
  };
  const fill=(el:HTMLInputElement|HTMLTextAreaElement,value:string)=>{
    const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,"value")!.set!.call(el,value);
    el.dispatchEvent(new Event("input",{bubbles:true}));
  };
  const key=(el:HTMLElement,name:string)=>el.dispatchEvent(new KeyboardEvent("keydown",{key:name,bubbles:true,cancelable:true}));
  const emoji=()=>q<HTMLDialogElement>("#emoji-dialog");
  const reaction=()=>q<HTMLDialogElement>("#reaction-emoji-dialog");
  const draft=()=>q<HTMLTextAreaElement>("#draft");
  const openReaction=async(id:string)=>{
    q<HTMLButtonElement>(`[data-message-id="${id}"] .ctx-row-control`).click();
    await wait(()=>!!q(".ctx-more-reactions"),"context open");
    q(".ctx-more-reactions").click();
    await wait(()=>reaction().open&&q("#reaction-grid")?.dataset.total==="3678","reaction catalog");
  };
  try{
    await wait(()=>!!draft(),"workspace");
    fill(draft(),"A🙂B");draft().focus();draft().setSelectionRange(1,3);
    q("#emoji-button").click();
    await wait(()=>emoji().open&&q("#emoji-grid")?.dataset.total==="3773","complete catalog");
    if(q("#emoji-grid").childElementCount>100)throw Error("Emoji DOM not virtualized");
    const search=q<HTMLInputElement>("#emoji-query");
    if(document.activeElement!==search)throw Error("Emoji search focus");
    key(search,"ArrowDown");
    await wait(()=>document.activeElement?.getAttribute("data-emoji-index")==="0","first emoji focused");
    key(document.activeElement as HTMLElement,"End");
    await wait(()=>document.activeElement?.getAttribute("data-emoji-index")==="3772","last virtual emoji focused");
    if(q("#emoji-grid").childElementCount>100)throw Error("Last emoji window not bounded");
    search.focus();fill(search,"flag wales");
    await wait(()=>q("#emoji-grid")?.dataset.total==="1","offscreen search");
    q<HTMLButtonElement>("#emoji-grid button").click();
    await wait(()=>!emoji().open&&document.activeElement===draft()&&draft().selectionStart===draft().value.length-1&&draft().selectionEnd===draft().selectionStart,"selection focus and caret");
    if(draft().value!=="A🏴\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}B"||draft().selectionStart!==draft().value.length-1||draft().selectionEnd!==draft().selectionStart)throw Error("Emoji insertion did not replace exact selection: "+JSON.stringify({codepoints:[...draft().value].map(c=>c.codePointAt(0)?.toString(16)),start:draft().selectionStart,end:draft().selectionEnd,length:draft().value.length}));
    q("#emoji-button").click();await wait(()=>emoji().open&&!!q("#emoji-grid"),"reopen");
    fill(q<HTMLInputElement>("#emoji-query"),"no such emoji fixture");
    await wait(()=>!!q("#emoji-dialog .picker-empty"),"empty state");
    key(q("#emoji-query"),"Escape");
    await wait(()=>!emoji().open&&document.activeElement===q("#emoji-button"),"Escape restores trigger");
    await openReaction("picker-target");
    fill(q<HTMLInputElement>("#reaction-emoji-query"),"cat face");
    await wait(()=>!!q('#reaction-grid button[aria-label="cat face"]'),"search reaction");
    const cat=q<HTMLButtonElement>('#reaction-grid button[aria-label="cat face"]');
    if(cat.getAttribute("aria-pressed")!=="true")throw Error("Existing reaction missing");
    cat.click();
    await wait(()=>!reaction().open&&document.activeElement===q('[data-message-id="picker-target"] .ctx-row-control'),"exact reaction and return");
    if(JSON.stringify(fixture.reactions)!==JSON.stringify([["picker-target","🐱"]]))throw Error("Wrong reaction dispatch");
    await openReaction("picker-other");fixture.remove("picker-other");
    await wait(()=>!reaction().open,"deleted target closes");
    await openReaction("picker-target");fixture.select("dm-bob");
    await wait(()=>!reaction().open,"channel change closes reaction");
    q("#emoji-button").click();await wait(()=>emoji().open,"DM emoji opens");
    fixture.select("general");await wait(()=>!emoji().open,"channel change closes composer picker");
    if(fixture.reactions.length!==1||fixture.sent.length!==0)throw Error("Retired picker dispatched");
    return ["rc9-full-emoji-virtual-navigation-and-selection","rc9-reaction-exact-target-pressed-state-and-scope"];
  }finally{fixture.dispose();}
}
