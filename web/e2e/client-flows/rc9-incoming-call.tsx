import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { ADMIN_SESSION, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { floatingPlacementKey } from "../../src/lib/call-island-placement";
import type { IncomingCallState } from "../../src/hooks/useCallManager";

export async function runRC9IncomingCallFlow(): Promise<string[]> {
  const host = document.createElement("section"), style = document.createElement("style");
  host.style.cssText = "position:fixed;inset:0;overflow:hidden";
  const root = createRoot(host);
  const key = "hc_template_ui_prefs_v2", saved = localStorage.getItem(key);
  const placementKey=floatingPlacementKey(ADMIN_SESSION.userId,"island"), savedPlacement=localStorage.getItem(placementKey);
  localStorage.removeItem(placementKey);
  const incomingKey=floatingPlacementKey(ADMIN_SESSION.userId,"incoming"),savedIncoming=localStorage.getItem(incomingKey);
  localStorage.removeItem(incomingKey);
  const attrs = ["data-layout","data-compact","data-smooth-scroll","data-scroll-level","data-season"];
  const values = attrs.map(a => document.documentElement.getAttribute(a));
  const offer: IncomingCallState = { callId:"rc9-incoming",fromUserId:"u-bob",fromDeviceId:"dev-bob",
    sdp:"",sdpType:"offer",video:false,mediaE2EE:true,mediaE2EEVersion:4,replacesActiveCall:false };
  const props = makeWorkspaceProps({activeChannelId:"general"});
  type Mode = "audio" | "video" | "replacement" | "voice" | "none";
  let changeMode: (mode: Mode)=>void = ()=>{};
  const actions:string[]=[];
  function Fixture() {
    const [mode,setMode]=useState<Mode>("audio");
    changeMode=setMode;
    const active=mode==="replacement"||mode==="voice";
    const call=mode==="none"?null:{...offer,video:mode==="video",requiresE2EEEnable:mode==="video",
      replacesActiveCall:mode==="replacement"||mode==="voice"};
    return <CoreMessageProvider value={createCoreMessageLookup("en",{})}>
      <TemplateWorkspace {...props} callStatus={active?"connected":"ringing"}
        callConnectedAt={active?Date.now()-60000:null} callTopology={mode==="voice"?"sfu":"p2p-mesh"}
        activeVoiceChannelId={mode==="voice"?"voice-1":null} peerUserId={active?"u-bob":null}
        incomingCall={call} onAcceptIncomingP2P={(video,auto)=>actions.push(`accept:${video}:${auto}`)}
        onRejectIncomingP2P={()=>actions.push("decline")} onHangupCall={()=>actions.push("hangup")}/>
    </CoreMessageProvider>;
  }
  const q=<T extends HTMLElement=HTMLElement>(s:string)=>document.querySelector<T>(s)!;
  const overlay=()=>q('[data-testid="incoming-call-island"]');
  const wait=async(test:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}
    const panel=overlay(), protection=q("#call-incoming-protection");
    throw new Error("RC9 incoming call: "+label+"; "+JSON.stringify({
      viewport:[innerWidth,innerHeight], expanded:panel?.dataset.expanded,
      panel:panel?.getBoundingClientRect().toJSON(),
      protection:protection?.getBoundingClientRect().toJSON(),
      protectionVisibility:protection?getComputedStyle(protection).visibility:null,
      panelStyle:panel?.style.cssText,
    }));
  };
  const visible=(el:HTMLElement)=>!!el&&el.offsetWidth>1&&el.offsetHeight>1&&getComputedStyle(el).visibility!=="hidden";
  const withinViewport=()=>{const r=overlay().getBoundingClientRect();return r.left>=7&&r.top>=7&&r.right<=innerWidth-7&&r.bottom<=innerHeight-7};
  const action=(selector:string)=>overlay().querySelector<HTMLButtonElement>(selector)!;
  const notOverlap=()=>{const r=overlay().getBoundingClientRect(),a=q("#call-hidden-bar")?.getBoundingClientRect();return !a||r.right<=a.left||r.left>=a.right||r.bottom<=a.top||r.top>=a.bottom;};
  try {
    localStorage.setItem(key,JSON.stringify({layout:"focus"}));
    const css=await fetch("/signed-widget-test-theme.css");if(!css.ok)throw Error("Missing actual stylesheet");
    style.textContent=await css.text();document.head.appendChild(style);document.body.appendChild(host);
    root.render(<Fixture/>);
    await wait(()=>overlay()?.dataset.expanded==="false"&&withinViewport(),"compact audio offer");
    const r=overlay().getBoundingClientRect();
    const desktop=matchMedia("(min-width:761px) and (pointer:fine)").matches;
    if(r.width<243||r.width>285||r.height<(desktop?45:51)||r.height>(desktop?47:53)||getComputedStyle(overlay()).borderRadius!=="999px")throw Error("Incoming island geometry "+JSON.stringify(r));
    const header=Math.max(...Array.from(document.querySelectorAll(".stage .top .peer,.stage .top .tools,.stage .top .open-nav"),n=>n.getBoundingClientRect().bottom));
    if(r.top<header+4)throw Error("Incoming notification covers channel header");
    if(overlay().querySelectorAll("button").length!==2||!overlay().textContent?.includes("Боб"))throw Error("Audio offer lost caller or added video");
    const checkHitTargets = () => {
      for (const button of overlay().querySelectorAll<HTMLButtonElement>("button")) {
        const b=button.getBoundingClientRect();
        const hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2);
        if (!hit || !button.contains(hit) || !button.getAttribute("aria-label")) throw Error("Incoming action is occluded or inaccessible: "+button.getAttribute("aria-label"));
      }
    };
    for(const button of overlay().querySelectorAll<HTMLButtonElement>("button")){
      const b=button.getBoundingClientRect();
      if(Math.abs(b.width-(desktop?36:44))>1||Math.abs(b.height-(desktop?36:44))>1)throw Error("Wrong incoming action geometry");
    }
    checkHitTargets();
    const mover=q("#call-incoming-move");
    mover.focus();
    mover.dispatchEvent(new KeyboardEvent("keydown",{key:"Shift",bubbles:true}));
    mover.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",shiftKey:true,bubbles:true,cancelable:true}));
    await wait(()=>overlay().getBoundingClientRect().top>r.top+30 &&
      JSON.parse(localStorage.getItem(incomingKey)??"null")?.edgeY==="bottom","incoming keyboard placement");
    if(document.activeElement!==mover||actions.length||localStorage.getItem(placementKey)!==null)throw Error("Incoming positioning changed call or active placement");
    mover.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true,cancelable:true}));
    await wait(()=>Math.abs(overlay().getBoundingClientRect().top-r.top)<2&&localStorage.getItem(incomingKey)===null,"incoming home resets");
    checkHitTargets();
    action(".call-incoming-accept").click();action(".call-incoming-reject").click();
    if(actions.join(",")!=="accept:false:false,decline")throw Error("Ordinary audio callbacks changed");
    actions.length=0;
    changeMode("video");
    await wait(()=>overlay()?.dataset.expanded==="true"&&visible(q("#call-incoming-protection"))&&withinViewport(),"E2EE/video consent visible");
    if(!q("#call-incoming-protection").textContent?.includes("encryption will be enabled automatically"))throw Error("E2EE prompt absent");
    if(overlay().querySelectorAll("button").length!==3)throw Error("Video choice lost");
    checkHitTargets();
    action('button[aria-label="Accept (enable E2EE)"]').click();
    action('button[aria-label="With video (E2EE)"]').click();
    if(actions.join(",")!=="accept:false:true,accept:true:true")throw Error("Video/E2EE consent callbacks changed");
    actions.length=0;
    changeMode("replacement");
    await wait(()=>!!q("#call-hidden-bar")&&overlay()?.dataset.expanded==="true"&&notOverlap()&&withinViewport(),"second call keeps active controls");
    if(!q("#call-incoming-protection").textContent?.includes("Accepting will end the current call"))throw Error("Replacement warning missing");
    // Move the existing active island to the opposite edge. The notification
    // should choose a non-overlapping edge without closing or changing the call.
    const handle=q("#call-hidden-bar-jump");
    const beforeIsland=q("#call-hidden-bar").getBoundingClientRect();
    const beforeIncoming=overlay().getBoundingClientRect();
    handle.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",shiftKey:true,bubbles:true,cancelable:true}));
    await wait(()=>q("#call-hidden-bar").getBoundingClientRect().top>beforeIsland.top+30 &&
      overlay().getBoundingClientRect().top<beforeIncoming.top-30 && notOverlap(),"both islands move to non-overlapping edges");
    checkHitTargets();
    action(".call-incoming-reject").click();
    if(actions.join(",")!=="decline"||!q("#call-hidden-bar"))throw Error("Decline changed current call");
    actions.length=0;
    changeMode("voice");
    await wait(()=>q("#call-incoming-protection")?.textContent?.includes("Declining will keep you in the room")===true&&withinViewport(),"voice-room switch warning");
    action(".call-incoming-reject").click();
    if(actions.join(",")!=="decline")throw Error("Voice-room decline invoked unrelated action");
    changeMode("none");
    await wait(()=>!overlay(),"incoming notification removed");
    return ["rc9-incoming-compact-geometry-and-actions","rc9-incoming-explicit-video-and-encryption-consent","rc9-incoming-active-call-coexistence-and-decline","rc9-incoming-independent-keyboard-placement"];
  } finally {
    root.unmount();host.remove();style.remove();
    if(saved===null)localStorage.removeItem(key);else localStorage.setItem(key,saved);
    if(savedPlacement===null)localStorage.removeItem(placementKey);else localStorage.setItem(placementKey,savedPlacement);
    if(savedIncoming===null)localStorage.removeItem(incomingKey);else localStorage.setItem(incomingKey,savedIncoming);
    attrs.forEach((a,i)=>values[i]===null?document.documentElement.removeAttribute(a):document.documentElement.setAttribute(a,values[i]!));
  }
}


// Fresh page, real workspace and trusted pointer interaction. Callback
// counters are fixture-only; accepting does not establish a second session.
export async function mountRC9IncomingDragFixture(accountId=ADMIN_SESSION.userId) {
  const host=document.createElement("section"),style=document.createElement("style");
  host.id="rc9-incoming-drag-fixture";
  host.style.cssText="position:fixed;inset:0;overflow:hidden";
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();document.head.appendChild(style);document.body.appendChild(host);
  localStorage.setItem("hc_template_ui_prefs_v2",JSON.stringify({layout:"focus"}));
  const root=createRoot(host);
  const props=makeWorkspaceProps({session:{...ADMIN_SESSION,userId:accountId},activeChannelId:"general"});
  function Fixture(){
    const [active,setActive]=useState(false),[offer,setOffer]=useState(1);
    const call:IncomingCallState|null=offer===0?null:{callId:"incoming-"+offer,fromUserId:"u-bob",fromDeviceId:"dev-bob",
      sdp:"",sdpType:"offer",video:false,mediaE2EE:true,mediaE2EEVersion:4,replacesActiveCall:active};
    return <><button id="incoming-test-active" style={{position:"fixed",left:0,top:0,zIndex:100}} onClick={()=>setActive(v=>!v)}>Active</button>
      <button id="incoming-test-replace" style={{position:"fixed",left:0,top:40,zIndex:100}} onClick={()=>setOffer(v=>v+1)}>New offer</button>
      <CoreMessageProvider value={createCoreMessageLookup("en",{})}>
      <TemplateWorkspace {...props} callStatus={active?"connected":"ringing"}
        callConnectedAt={active?Date.now()-60000:null} callTopology="p2p-mesh" peerUserId={active?"u-bob":null}
        incomingCall={call} onAcceptIncomingP2P={()=>{host.dataset.accepted="true";setOffer(0);}}
        onRejectIncomingP2P={()=>{host.dataset.declined="true";setOffer(0);}}
        onHangupCall={()=>{host.dataset.hangup="true";setActive(false);}}/>
      </CoreMessageProvider></>;
  }
  root.render(<Fixture/>);
}
