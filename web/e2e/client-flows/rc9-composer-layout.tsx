import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { LAYOUT_SIZES_STORAGE_KEY } from "../../src/hooks/useResizableLayout";
import type { ChatMessage } from "../../src/lib/chat-types";

export async function runRC9ComposerLayoutFlow(forceFallback = false, noDynamicViewport = false, constrainedCall = false): Promise<string[]> {
  const host=document.createElement("section"), style=document.createElement("style");
  host.style.cssText="position:fixed;inset:0;overflow:hidden";
  const root=createRoot(host);
  const keys=["hc_template_ui_prefs_v2",LAYOUT_SIZES_STORAGE_KEY];
  const saved=keys.map(k=>localStorage.getItem(k));
  const attrs=["data-layout","data-compact","data-smooth-scroll","data-scroll-level","data-season"];
  const values=attrs.map(a=>document.documentElement.getAttribute(a));
  const supports=CSS.supports;
  const own:ChatMessage={seq:1,message_id:"composer-geometry",channel_id:"dm-bob",sender_user_id:"u-admin",
    sender_device_id:"dev-1",key_epoch:1,text:Array.from({length:6},(_,i)=>"Edited line "+i).join("\n"),created_at:1700000000};
  const props=makeWorkspaceProps({messages:[own]});
  let editResets=0;
  let select:(id:string)=>void=()=>{},edit:(msg:ChatMessage|null)=>void=()=>{},call:(v:boolean)=>void=()=>{};
  function Fixture(){
    const [active,setActive]=useState("dm-bob"),[editing,setEditing]=useState<ChatMessage|null>(null),[connected,setConnected]=useState(false);
    select=setActive;edit=setEditing;call=setConnected;
    const updateEdit=React.useCallback((next:ChatMessage|null)=>{if(next===null)editResets++;setEditing(next);},[]);
    return <CoreMessageProvider value={createCoreMessageLookup("en",{})}>
      <TemplateWorkspace {...props} activeChannelId={active} onSelectChannel={setActive} editingMsg={editing} setEditingMsg={updateEdit}
        callStatus={connected?"connected":"idle"} callTopology="p2p-mesh" peerUserId="u-bob" callConnectedAt={connected?Date.now()-60000:null}/>
    </CoreMessageProvider>;
  }
  const q=<T extends HTMLElement=HTMLElement>(s:string)=>host.querySelector<T>(s)!;
  const draft=()=>q<HTMLTextAreaElement>("#draft");
  const height=()=>draft().getBoundingClientRect().height;
  const wait=async(test:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}
    throw Error("RC9 composer: "+label+"; height="+(draft()?.getBoundingClientRect().height??0)+", field-sizing="+(draft()?getComputedStyle(draft()).getPropertyValue("field-sizing"):"")+", draft="+JSON.stringify(draft()?.value)+", scrollHeight="+draft()?.scrollHeight+", inlineHeight="+draft()?.style.height+", editing="+q("#ctx-reply-banner")?.textContent);
  };
  const change=(value:string)=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(draft(),value);
    draft().dispatchEvent(new Event("input",{bubbles:true}));
  };
  const checkGeometry=()=>{
    const r=q("#composer").getBoundingClientRect(),d=draft().getBoundingClientRect();
    const send=q('#composer button[type=submit]').getBoundingClientRect();
    if(d.left<r.left-1||d.right>r.right+1||send.left<r.left-1||send.right>r.right+1||r.bottom>innerHeight+1)throw Error("Composer content overflow");
    if(innerWidth<=460&&draft().value&&d.bottom>send.top+1)throw Error("Mobile draft does not occupy its own row");
  };
  try{
    localStorage.setItem(keys[0],JSON.stringify({layout:"team"}));
    localStorage.setItem(keys[1],JSON.stringify({draft:300,nav:260,...(constrainedCall?{call:600}:{})}));
    const css=await fetch("/signed-widget-test-theme.css");if(!css.ok)throw Error("Missing actual stylesheet");
    style.textContent=await css.text();
    if(noDynamicViewport) {
      // Model an engine rejecting the modern feature query. The original
      // fallback declaration must survive the rejected conditional block.
      style.textContent=style.textContent.replace("@supports (height: 1dvh)","@supports (height: 1unsupported-unit)");
    }
    if(forceFallback){
      CSS.supports=((...args: [string,string?])=>args[0]==="field-sizing"?false:args[1]===undefined?supports(args[0]):supports(args[0],args[1])) as typeof CSS.supports;
      style.textContent+="\n#draft{field-sizing:fixed!important}";
    }
    document.head.appendChild(style);document.body.appendChild(host);root.render(<Fixture/>);
    await wait(()=>!!draft()&&Math.abs(height()-36)<2,"empty draft baseline");
    if(q(".grip-draft")||getComputedStyle(draft()).resize!=="none")throw Error("Manual composer resize remains available");
    if(q(".shell").hasAttribute("data-sized-draft")||q(".shell").style.getPropertyValue("--size-draft"))throw Error("Legacy draft size still applied");
    const multiline="First line\nSecond line\nThird line";
    change(multiline);await wait(()=>draft().value===multiline&&height()>70,"multiline automatic growth");
    checkGeometry();
    const before=height();
    let resets=editResets;
    select("general");await wait(()=>draft().value===""&&height()<38&&editResets>resets,"empty channel shrinks");
    resets=editResets;
    select("dm-bob");await wait(()=>draft().value===multiline&&Math.abs(height()-before)<2&&editResets>resets,"restored draft grows without input");
    edit(own);await wait(()=>draft().value===own.text&&height()>before,"programmatic edit grows");
    q<HTMLButtonElement>("#ctx-reply-banner button").click();
    await wait(()=>draft().value===multiline&&Math.abs(height()-before)<2,"cancel restores original draft height");
    change(Array.from({length:40},(_,i)=>"Line "+i).join("\n"));
    await wait(()=>Math.abs(height()-Math.max(36,Math.min(innerHeight*.26,noDynamicViewport?140:168)))<2 && draft().scrollHeight>draft().clientHeight,"bounded long text");
    checkGeometry();
    const standaloneHeight=height();
    call(true);await wait(()=>q(".shell")?.dataset.callInline==="true","inline call");
    const budget=()=>Math.max(36,Math.min(noDynamicViewport?140:168,innerHeight*.26,innerHeight-q("#call-inline").offsetHeight-154));
    // Wait for the actual expanded call row, not the initial transition
    // frame where the header alone may be 54px tall.
    await wait(()=>{
      const inline=q("#call-inline").offsetHeight;
      return inline>200 && Math.abs(parseFloat(q(".shell").style.getPropertyValue("--call-row-effective"))-inline)<1 &&
        (!constrainedCall || budget()<standaloneHeight-10) &&
        Math.abs(height()-budget())<2 && draft().scrollHeight>draft().clientHeight;
    },"committed call-specific budget");
    if(constrainedCall && height()>=standaloneHeight-10)throw Error("Inline call did not shrink populated draft");
    checkGeometry();
    change("");await wait(()=>height()<38&&draft().value==="","clear shrinks");
    return ["rc9-composer-auto-size-and-legacy-size-retirement","rc9-composer-programmatic-draft-restore","rc9-composer-viewport-and-inline-call-budget"];
  }finally{
    root.unmount();host.remove();style.remove();CSS.supports=supports;
    keys.forEach((k,i)=>saved[i]===null?localStorage.removeItem(k):localStorage.setItem(k,saved[i]!));
    attrs.forEach((a,i)=>values[i]===null?document.documentElement.removeAttribute(a):document.documentElement.setAttribute(a,values[i]!));
  }
}
