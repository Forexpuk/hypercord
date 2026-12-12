import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { BASE_MEMBERS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { LAYOUT_SIZES_STORAGE_KEY } from "../../src/hooks/useResizableLayout";

export async function runRC9PresentationFlow(pointerFixture = false, restoreSaved = false): Promise<string[]> {
  const host=document.createElement("section"),style=document.createElement("style");
  host.style.cssText="position:fixed;inset:0;overflow:hidden";
  const root=createRoot(host);
  const keys=["hc_template_ui_prefs_v2",LAYOUT_SIZES_STORAGE_KEY];
  const saved=keys.map(k=>localStorage.getItem(k));
  const attrs=["data-layout","data-compact","data-smooth-scroll","data-scroll-level","data-season"];
  const values=attrs.map(a=>document.documentElement.getAttribute(a));
  const video=(color:string)=>{
    const canvas=document.createElement("canvas");
    canvas.width=640;canvas.height=360;
    const context=canvas.getContext("2d")!;
    const paint=()=>{context.fillStyle=color;context.fillRect(0,0,640,360);context.fillStyle="#fff";context.fillRect(10,10,160,40);};
    paint();
    const stream=canvas.captureStream(12),timer=window.setInterval(paint,90);
    return {stream,stop:()=>{clearInterval(timer);stream.getTracks().forEach(t=>t.stop());}};
  };
  const screen=video("#164e63"),camera=video("#713f12"),peer=video("#374151");
  const remote=[{id:"peer-video",stream:peer.stream}];
  let changeGroup:(v:boolean)=>void=()=>{};
  const participants=BASE_MEMBERS.map((member,i)=>({user_id:member.user_id,device_id:"presentation-"+i,muted:false,deafened:false,speaking:i===1,cam_on:true,screen_on:false,joined_at:i}));
  let selected:MediaStream|null=null,changeScreen:(v:boolean)=>void=()=>{},changeCamera:(v:boolean)=>void=()=>{},changeChannel:(v:string)=>void=()=>{};
  const props=makeWorkspaceProps({activeChannelId:"dm-bob",callStatus:"connected",callTopology:"p2p-mesh",peerUserId:"u-bob",callConnectedAt:Date.now()-60000,localStream:camera.stream,remoteStreams:remote,remoteStreamMeta:{"peer-video":{userId:"u-bob",deviceId:"presentation-1",kind:"video"}},voiceRooms:{"voice-1":participants}});
  function Fixture(){
    const [sharing,setSharing]=useState(true),[cam,setCam]=useState(true),[channel,setChannel]=useState("dm-bob"),[group,setGroup]=useState(false);
    changeGroup=setGroup;
    changeScreen=setSharing;changeCamera=setCam;changeChannel=setChannel;
    return <CoreMessageProvider value={createCoreMessageLookup("en",{})}>
      <TemplateWorkspace {...props} activeChannelId={channel} onSelectChannel={setChannel}
        screenOn={sharing} screenStream={sharing?screen.stream:null} camOn={cam}
        activeVoiceChannelId={group?"voice-1":null} callTopology={group?"sfu":"p2p-mesh"}
        onToggleCam={()=>setCam(v=>!v)} onToggleScreen={()=>setSharing(v=>!v)} onFullscreenStream={stream=>{selected=stream;}}/>
    </CoreMessageProvider>;
  }
  const q=<T extends HTMLElement=HTMLElement>(s:string)=>document.querySelector<T>(s)!;
  const wait=async(test:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}
    throw Error("RC9 presentation: "+label);
  };
  const media=()=>q("#call-media"),rail=()=>q("#call-presentation-participants"),grip=()=>q(".grip-presentation");
  const assertLayout=()=>{
    const r=media().getBoundingClientRect(), main=q("#call-screen").getBoundingClientRect(),side=rail().getBoundingClientRect();
    if(getComputedStyle(media()).display!=="grid"||main.width<=0||main.height<=0||side.width<=0||main.right>side.left+1||
      side.right>r.right+1||Math.abs(side.top-main.top)>2||side.width>r.width*.45+2)throw Error("Presentation geometry "+JSON.stringify({media:r,main,side}));
    for (const selector of ["#call-screen video","#call-local video","#call-person-tile video"]) {
      const video=q<HTMLVideoElement>(selector), box=video.getBoundingClientRect();
      if(box.width<1||box.height<1||getComputedStyle(video).objectFit!=="contain")throw Error("Video is clipped to zero size or cropped: "+selector);
    }
    if(q<HTMLVideoElement>("#call-screen video").srcObject!==screen.stream ||
      q<HTMLVideoElement>("#call-local video").srcObject!==camera.stream ||
      q<HTMLVideoElement>("#call-person-tile video").srcObject!==peer.stream)throw Error("Wrong stream assignment");
  };
  try{
    localStorage.setItem(keys[0],JSON.stringify({layout:"team"}));
    if(!restoreSaved) localStorage.setItem(keys[1],JSON.stringify({call:390}));
    const css=await fetch("/signed-widget-test-theme.css");if(!css.ok)throw Error("Missing actual stylesheet");
    style.textContent=await css.text();document.head.appendChild(style);document.body.appendChild(host);
    root.render(<Fixture/>);
    await wait(()=>!!q("#call-inline:not([hidden]) #call-screen video")&&!!grip()&&q<HTMLVideoElement>("#call-screen video").srcObject===screen.stream&&q<HTMLVideoElement>("#call-local video")?.srcObject===camera.stream&&q<HTMLVideoElement>("#call-person-tile video")?.srcObject===peer.stream,"local screen with camera and remote video");
    assertLayout();
    if(pointerFixture)return [];
    await wait(()=>q<HTMLVideoElement>("#call-screen video").videoWidth===640,"actual captured video dimensions");
    q<HTMLVideoElement>("#call-screen video").click();
    if(selected!==screen.stream)throw Error("Local screen fullscreen target");
    q<HTMLVideoElement>("#call-person-tile video").click();
    if(selected!==peer.stream)throw Error("Remote fullscreen target");
    const width=rail().getBoundingClientRect().width;
    grip().focus();
    grip().dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",shiftKey:true,bubbles:true,cancelable:true}));
    await wait(()=>rail().getBoundingClientRect().width>width+5,"presentation width keyboard resize");
    const savedWidth=JSON.parse(localStorage.getItem(LAYOUT_SIZES_STORAGE_KEY)??"{}").presentation;
    if(typeof savedWidth!=="number" || Math.abs(savedWidth-rail().getBoundingClientRect().width)>2)throw Error("Committed presentation width not persisted");
    grip().dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true,cancelable:true}));
    await wait(()=>Math.abs(rail().getBoundingClientRect().width-width)<2,"presentation reset");
    const share=q<HTMLButtonElement>("#call-share");
    if(share.getAttribute("aria-pressed")!=="true")throw Error("Share control lost active state");
    share.click();
    await wait(()=>media().dataset.screen==="false"&&!!q("#call-person-tile video")&&!q("#call-screen"),"remote generic video is not classified as screen");
    changeCamera(false);
    await wait(()=>media().dataset.presentationSide==="false"&&getComputedStyle(grip()).display==="none","single remote stream uses full width");
    changeCamera(true);share.click();
    await wait(()=>media().dataset.screen==="true"&&q<HTMLVideoElement>("#call-screen video")?.srcObject===screen.stream&&q<HTMLVideoElement>("#call-local video")?.srcObject===camera.stream&&q<HTMLVideoElement>("#call-person-tile video")?.srcObject===peer.stream,"presentation restored");
    assertLayout();
    changeChannel("general");
    await wait(()=>!!q("#call-hidden-bar"),"background call");
    q<HTMLButtonElement>("#call-hidden-bar-expand").click();
    await wait(()=>q<HTMLDialogElement>("#demo-call-dialog")?.open&&q<HTMLVideoElement>("#call-screen video")?.srcObject===screen.stream&&q<HTMLVideoElement>("#call-local video")?.srcObject===camera.stream&&q<HTMLVideoElement>("#call-person-tile video")?.srcObject===peer.stream&&!!grip(),"PiP presentation");
    assertLayout();
    changeGroup(true);changeChannel("voice-1");
    await wait(()=>!!q("#call-inline:not([hidden]) #call-screen video")&&media().dataset.group==="true"&&!!q("#call-group-tiles .call-group-member video"),"group presentation");
    await wait(()=>q<HTMLVideoElement>("#call-screen video").srcObject===screen.stream&&q<HTMLVideoElement>("#call-group-tiles video").srcObject===peer.stream,"group stream assignment");
    const primary=q("#call-screen").getBoundingClientRect(),group=rail().getBoundingClientRect();
    if(primary.right>group.left+1||group.width<=0||q("#call-group-tiles").children.length!==participants.length)throw Error("Group presentation lost participants");
    changeScreen(false);
    await wait(()=>media().dataset.presentation==="false"&&!!q("#call-group-tiles .call-group-member video"),"group camera-only layout");
    return ["rc9-presentation-live-video-layout-and-fullscreen-targets","rc9-presentation-resize-reset-and-generic-remote-video","rc9-presentation-pip-transition","rc9-presentation-group-participants"];
  }finally{
    if(!pointerFixture){
      root.unmount();host.remove();style.remove();screen.stop();camera.stop();peer.stop();
      keys.forEach((k,i)=>saved[i]===null?localStorage.removeItem(k):localStorage.setItem(k,saved[i]!));
      attrs.forEach((a,i)=>values[i]===null?document.documentElement.removeAttribute(a):document.documentElement.setAttribute(a,values[i]!));
    }
  }
}
