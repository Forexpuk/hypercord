import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { ADMIN_SESSION, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { floatingPlacementKey } from "../../src/lib/call-island-placement";
import { LAYOUT_SIZES_STORAGE_KEY } from "../../src/hooks/useResizableLayout";

export async function runRC9CallIslandFlow(): Promise<string[]> {
  const host = document.createElement("section"), style = document.createElement("style");
  host.style.cssText="position:fixed;inset:0;z-index:1000;overflow:hidden";
  const root = createRoot(host);
  const key = "hc_template_ui_prefs_v2", saved = localStorage.getItem(key);
  const placementKeys = [floatingPlacementKey(ADMIN_SESSION.userId,"island"), floatingPlacementKey(ADMIN_SESSION.userId,"pip"), LAYOUT_SIZES_STORAGE_KEY];
  const placementValues = placementKeys.map(k=>localStorage.getItem(k));
  placementKeys.forEach(k=>localStorage.removeItem(k));
  const attributes = ["data-layout","data-compact","data-smooth-scroll","data-scroll-level","data-season"];
  const attrs = attributes.map(name => document.documentElement.getAttribute(name));
  const ac = new AudioContext();
  const source = (hz: number) => {
    const oscillator = ac.createOscillator(), gain = ac.createGain(), destination = ac.createMediaStreamDestination();
    oscillator.frequency.value = hz; gain.gain.value = 0;
    oscillator.connect(gain); gain.connect(destination); oscillator.start();
    return {gain, stream: destination.stream};
  };
  const local = source(440), remote = source(880);
  void ac.resume().catch(() => {});
  const streams = [{id:"island-peer",stream:remote.stream}];
  const owners = new Map([["island-peer","u-bob"]]);
  let select: (id:string)=>void = ()=>{}, setMuted: (value:boolean)=>void = ()=>{}, setDeafened:(value:boolean)=>void = ()=>{};
  let hangups = 0;
  const props = makeWorkspaceProps({callStatus:"connected",callTopology:"p2p-mesh",peerUserId:"u-bob",callConnectedAt:Date.now()-60000,mediaE2eeActive:true,iceState:"connected",localStream:local.stream,remoteStreams:streams,audioStreamOwners:owners});
  function Fixture(){
    const [active,changeActive]=useState("dm-bob"), [mic,changeMic]=useState(true), [deafened,changeDeafen]=useState(false), [muted,changeMuted]=useState(false), [ended,changeEnded]=useState(false);
    select=changeActive;setMuted=changeMuted;setDeafened=changeDeafen;
    const prefs=React.useMemo(()=>({"island-peer":{volume:1,muted}}),[muted]);
    return <CoreMessageProvider value={createCoreMessageLookup("en",{})}>
      <TemplateWorkspace {...props} callStatus={ended?"idle":"connected"} activeChannelId={active} micOn={mic} deafened={deafened}
        streamAudioPrefs={prefs} onSelectChannel={changeActive} onOpenOrCreateDM={async()=>{changeActive("dm-bob");}}
        onToggleMic={()=>changeMic(v=>!v)} onHangupCall={()=>{hangups++;changeEnded(true);}}/>
    </CoreMessageProvider>;
  }
  const query = <T extends HTMLElement>(sel:string)=>document.querySelector<T>(sel)!;
  const island=()=>query("#call-hidden-bar"), pip=()=>query<HTMLDialogElement>("#demo-call-dialog");
  const signal=(sel:string)=>query(sel)?.dataset.signal==="true";
  const wait=async(test:()=>boolean,label:string)=>{
    const deadline=performance.now()+8000;
    while(performance.now()<deadline){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}
    throw new Error("RC9 call island: "+label+"; generated audio context="+ac.state+", currentTime="+ac.currentTime+", userActivation="+navigator.userActivation?.hasBeenActive+", visibility="+document.visibilityState);
  };
  const jump=()=>query<HTMLButtonElement>("#call-hidden-bar-jump");
  const arrow=(name:string,shiftKey=false)=>jump().dispatchEvent(new KeyboardEvent("keydown",{key:name,shiftKey,bubbles:true,cancelable:true}));
  const inside=()=>{
    const r=island().getBoundingClientRect(), feed=query(".stage .scroll").getBoundingClientRect(), foot=query(".stage .foot").getBoundingClientRect();
    const header=Math.max(...Array.from(document.querySelectorAll(".stage .top .peer,.stage .top .tools"),n=>n.getBoundingClientRect().bottom));
    return r.left>=feed.left+7 && r.right<=feed.right-7 && r.top>=header+4 && r.bottom<=foot.top-7;
  };
  try{
    localStorage.setItem(key,JSON.stringify({layout:"focus"}));
    const css=await fetch("/signed-widget-test-theme.css");if(!css.ok)throw Error("Missing actual stylesheet");
    style.textContent=await css.text();document.head.appendChild(style);document.body.appendChild(host);
    root.render(<Fixture/>);
    await wait(()=>!!query("#call-inline:not([hidden]) #call-mute"),"inline call");
    // Run the generator resume in an actual trusted browser gesture, after
    // both the source and product analysis graph have been mounted.
    const activate=document.createElement("button");
    activate.id="rc9-activate-audio";activate.textContent="Start audio measurement";
    activate.style.cssText="position:fixed;top:8px;left:8px;z-index:2147483647";
    host.appendChild(activate);
    activate.addEventListener("click",event=>{
      if(!event.isTrusted)return;
      void ac.resume().catch(()=>{});
      activate.remove();
    });
    await wait(()=>!activate.isConnected && ac.state==="running","trusted audio activation");
    local.gain.gain.value=.18;
    await wait(()=>signal("#call-mute .call-level"),"actual microphone waveform");
    query<HTMLButtonElement>("#call-mute").click();
    await wait(()=>!signal("#call-mute .call-level") && query("#call-mute").getAttribute("aria-pressed")==="true","mute zeros own level");
    query<HTMLButtonElement>("#call-mute").click();
    await wait(()=>signal("#call-mute .call-level"),"unmute resumes own level");
    select("general");
    await wait(()=>!!island() && !pip()?.open && inside(),"background call opens compact island, not PiP");
    const r=island().getBoundingClientRect();
    if(r.width>309 || r.height<41 || r.height>47 || getComputedStyle(island()).borderRadius!=="999px")throw Error("RC9 compact geometry incorrect: "+JSON.stringify(r));
    if(island().querySelectorAll(".call-island-bars i").length!==20)throw Error("Missing spectrum bands");
    const name= island().querySelector<HTMLElement>(".call-hidden-title")!;
    if(name.scrollWidth>name.clientWidth+1)throw Error("Short participant name is clipped: "+name.clientWidth+"/"+name.scrollWidth);
    await wait(()=>signal(".call-island-mic .call-level") && !signal(".call-island-bars"),"own speech cannot drive remote spectrum");
    local.gain.gain.value=0;remote.gain.gain.value=.2;
    await wait(()=>!signal(".call-island-mic .call-level") && signal(".call-island-bars"),"remote signal independently measured");
    const bands=Array.from(island().querySelectorAll<HTMLElement>(".call-island-bars i"),b=>Number(b.style.getPropertyValue("--bin")));
    if(!bands.some(v=>v>.025) || new Set(bands.map(v=>v.toFixed(3))).size<2)throw Error("Spectrum is not measured");
    setMuted(true);await wait(()=>!signal(".call-island-bars"),"peer local mute zeros spectrum");
    setMuted(false);await wait(()=>signal(".call-island-bars"),"peer unmute restores spectrum");
    setDeafened(true);await wait(()=>!signal(".call-island-bars"),"deafen zeros spectrum");
    setDeafened(false);await wait(()=>signal(".call-island-bars"),"deafen release");
    jump().focus();arrow("ArrowRight",true);arrow("ArrowDown",true);
    await wait(()=>inside() && Math.abs(island().getBoundingClientRect().right-query(".stage .scroll").getBoundingClientRect().right+8)<2 &&
      Math.abs(island().getBoundingClientRect().bottom-query(".stage .foot").getBoundingClientRect().top+8)<2,"keyboard magnetic placement");
    if(document.activeElement!==jump())throw Error("Placement stole focus");
    arrow("Home");await wait(()=>inside() && Math.abs(island().getBoundingClientRect().left-r.left)<2,"home resets placement");
    query<HTMLButtonElement>("#call-hidden-bar-expand").click();
    await wait(()=>!!pip()?.open && !island(),"explicit PiP expansion");
    query<HTMLButtonElement>("#call-pip-hide").click();
    await wait(()=>!!island() && !pip()?.open,"explicit PiP hide");
    jump().click();await wait(()=>!!query("#call-inline:not([hidden]) #call-mute")&&!island(),"return to call chat");
    select("general");await wait(()=>!!island()&&!pip()?.open,"no spontaneous PiP on second navigation");
    query<HTMLButtonElement>(".call-island-end").click();
    await wait(()=>!island() && !pip()?.open && hangups===1,"hangup retains real callback and cleans island");
    return ["rc9-island-no-automatic-pip-and-controls","rc9-island-measured-independent-meters","rc9-island-geometry-and-keyboard-magnet"];
  }finally{
    root.unmount();host.remove();style.remove();local.stream.getTracks().forEach(t=>t.stop());remote.stream.getTracks().forEach(t=>t.stop());await ac.close();
    if(saved===null)localStorage.removeItem(key);else localStorage.setItem(key,saved);
    placementKeys.forEach((k,i)=>placementValues[i]===null?localStorage.removeItem(k):localStorage.setItem(k,placementValues[i]!));
    attributes.forEach((name,i)=>attrs[i]===null?document.documentElement.removeAttribute(name):document.documentElement.setAttribute(name,attrs[i]!));
  }
}


// Separate fixture for actual pointer movement and viewport resize. No live
// capture or network session is needed to exercise the production UI geometry.
export async function mountRC9IslandDragFixture(accountId = ADMIN_SESSION.userId, team = false) {
  const host = document.createElement("section"), style = document.createElement("style");
  host.style.cssText="position:fixed;inset:0;overflow:hidden";
  const css = await fetch("/signed-widget-test-theme.css");
  if (!css.ok) throw new Error("Missing actual stylesheet");
  style.textContent = await css.text();
  document.head.appendChild(style); document.body.appendChild(host);
  localStorage.setItem("hc_template_ui_prefs_v2", JSON.stringify({layout:team?"team":"focus"}));
  const root = createRoot(host);
  const props = makeWorkspaceProps({session:{...ADMIN_SESSION,userId:accountId},callStatus:"connected",callTopology:"p2p-mesh",peerUserId:"u-bob",
    callConnectedAt:Date.now()-60000,mediaE2eeActive:true,iceState:"connected",activeChannelId:team?"dm-other":"general",
    ...(team?{channels:[...makeWorkspaceProps().channels,{channel_id:"dm-other",name:"Other DM",kind:"dm" as const,allowed_users:[accountId,"u-other"]}],members:[...makeWorkspaceProps().members,{...makeWorkspaceProps().members[1],user_id:"u-other",username:"other",display_name:"Other participant"}]}:{}),
    onOpenOrCreateDM:async()=>{host.dataset.returnCount=String(Number(host.dataset.returnCount||0)+1);}});
  host.id="rc9-island-drag-fixture";
  root.render(<CoreMessageProvider value={createCoreMessageLookup("en",{})}><TemplateWorkspace {...props}/></CoreMessageProvider>);
}
