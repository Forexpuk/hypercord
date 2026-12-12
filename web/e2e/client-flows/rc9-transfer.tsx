import React,{useState} from "react";
import {createRoot} from "react-dom/client";
import {TemplateWorkspace} from "../../src/components/template/TemplateWorkspace";
import {BASE_MEMBERS,makeWorkspaceProps} from "../../src/components/template/__tests__/workspace-fixture";
import {CoreMessageProvider} from "../../src/lib/localization/core-message-context";
import {createCoreMessageLookup,LEGACY_RUSSIAN} from "../../src/lib/localization/core-messages";
import type {P2PTransferState} from "../../src/hooks/useP2PFileTransfer";

export async function mountRC9Transfer(locale="en"){
  const host=document.createElement("section"),style=document.createElement("style");
  host.style.cssText="position:fixed;inset:0;overflow:hidden";
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();document.head.appendChild(style);document.body.appendChild(host);
  const old=localStorage.getItem("hc_template_ui_prefs_v2");
  localStorage.setItem("hc_template_ui_prefs_v2",JSON.stringify({layout:"team"}));
  const root=createRoot(host);
  const received={id:"received",name:"received.txt",size:5,url:URL.createObjectURL(new Blob(["hello"]))};
  const participants=BASE_MEMBERS.map((m,i)=>({user_id:m.user_id,device_id:"transfer-"+i,muted:false,deafened:false,speaking:false,cam_on:false,screen_on:false,joined_at:i}));
  participants.push({...participants[1],device_id:"transfer-secondary"});
  const sent:Array<{user:string;device:string;name:string;size:number;body:string}>=[],actions:string[]=[];
  const sending:P2PTransferState={id:"send",name:"outgoing.txt",pct:25,bytes:1024,total:4096};
  const receiving:P2PTransferState={id:"receive",name:"incoming.txt",pct:75,bytes:3072,total:4096};
  let update:(mode:string)=>void=()=>{},drop:()=>void=()=>{},choose:(value:string)=>void=()=>{};
  const props=makeWorkspaceProps({activeChannelId:"voice-1",activeVoiceChannelId:"voice-1",callStatus:"connected",callTopology:"sfu",callConnectedAt:Date.now()-60000,iceState:"connected",peerUserId:"u-bob",voiceRooms:{"voice-1":participants},
    onSendGroupP2PFile:async(user,device,file)=>{sent.push({user,device,name:file.name,size:file.size,body:await file.text()});},
    onSendP2PFile:()=>actions.push("unexpected-direct"),
    onP2PDecision:accept=>actions.push("decision:"+accept),onCancelP2P:()=>actions.push("cancel")});
  function Fixture(){
    const [mode,setMode]=useState("idle"),[people,setPeople]=useState(participants),[language,setLanguage]=useState(locale),[files,setFiles]=useState([received]);
    update=setMode;drop=()=>setPeople([participants[0]]);choose=setLanguage;
    return <CoreMessageProvider value={createCoreMessageLookup(language,{ru:LEGACY_RUSSIAN})}>
      <TemplateWorkspace {...props} voiceRooms={{"voice-1":people}} p2pPendingOffer={mode==="offer"?{id:"offer",name:"offer.txt",size:1024}:null}
        p2pSendProgress={mode==="send"?sending:null} p2pRecvProgress={mode==="receive"?receiving:null}
        p2pReceivedFiles={mode==="received"?files:[]} onRemoveP2PFile={id=>{actions.push("remove:"+id);setFiles(old=>old.filter(f=>f.id!==id));}}
        p2pStatus={mode==="status"?"Transfer complete":null}/>
    </CoreMessageProvider>;
  }
  root.render(<Fixture/>);
  return {sent,actions,update:(mode:string)=>update(mode),drop:()=>drop(),choose:(value:string)=>choose(value),received,
    dispose:()=>{root.unmount();host.remove();style.remove();URL.revokeObjectURL(received.url);if(old===null)localStorage.removeItem("hc_template_ui_prefs_v2");else localStorage.setItem("hc_template_ui_prefs_v2",old);}};
}
