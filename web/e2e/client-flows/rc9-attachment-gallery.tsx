import React,{useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import {TemplateFilesDialog} from "../../src/components/template/TemplateFilesDialog";
import {TemplateSvgDefs} from "../../src/components/template/TemplateIcons";
import {useResizableLayout} from "../../src/hooks/useResizableLayout";
import type {ChatMessage,Member} from "../../src/lib/chat-types";
import {CoreMessageProvider} from "../../src/lib/localization/core-message-context";
import {createCoreMessageLookup,LEGACY_RUSSIAN} from "../../src/lib/localization/core-messages";

export async function mountRC9AttachmentGallery(auto=false,locale="en",selectedMessageId?:string) {
  const host=document.createElement("section"),style=document.createElement("style");
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();
  host.style.cssText="position:fixed;inset:0;background:#1b1b1b";
  document.head.appendChild(style);document.body.appendChild(host);
  const root=createRoot(host);
  const canvas=document.createElement("canvas");canvas.width=640;canvas.height=360;
  const ctx=canvas.getContext("2d")!;ctx.fillStyle="#28384d";ctx.fillRect(0,0,640,360);
  ctx.fillStyle="#aac2d8";ctx.fillRect(60,60,520,240);
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error("PNG fixture unavailable")),"image/png"));
  const bytes=new Uint8Array(await blob.arrayBuffer());
  const base:ChatMessage={seq:1,message_id:"base",channel_id:"room",sender_user_id:"fixture",sender_device_id:"fixture",key_epoch:1,text:"",created_at:1700000000,file_blob_id:"base",file_name:"base.png",file_size:1024};
  const imageMessages=Array.from({length:36},(_,i):ChatMessage=>({...base,
    seq:100-i,message_id:"image-"+i,file_blob_id:"image-"+i,file_name:"Image "+String(i).padStart(2,"0")+".png",
    created_at:1700000000-i,file_size:i===1?2*1024*1024+1:i===2?undefined:1024}));
  const docMessage={...base,message_id:"document",file_blob_id:"document",file_name:"Notes.txt",created_at:1700001000};
  const archive={...base,message_id:"archive",file_blob_id:"archive",file_name:"Archive.zip",created_at:1700000900};
  const original=[docMessage,archive,...imageMessages];
  const channels=[{channel_id:"room",name:"общий",kind:"text" as const}];
  const requests:{id:string;max?:number;signal?:AbortSignal;settled:boolean;resolve:(value:Uint8Array|null)=>void}[]=[];
  const selectedRequests:string[]=[];
  const actions:string[]=[];
  const selectedFetch=async(m:ChatMessage)=>{selectedRequests.push(m.message_id);return m.message_id==="document"?new TextEncoder().encode("Document fixture"):bytes;};
  let active=0,peak=0;
  const fetchThumbnail=(m:ChatMessage,max?:number,_progress?:boolean,signal?:AbortSignal)=>{
    active++;peak=Math.max(active,peak);
    return new Promise<Uint8Array|null>(resolve=>{
      const r={id:m.message_id,max,signal,settled:false,resolve:(value:Uint8Array|null)=>{if(r.settled)return;r.settled=true;active--;resolve(value);}};
      requests.push(r);
      if(auto)r.resolve(bytes);
    });
  };
  let close:()=>void=()=>{}, markDeleted:(ids:string[])=>void=()=>{}, updateMembers:()=>void=()=>{},
    switchScope:()=>void=()=>{}, expire:(id:string)=>void=()=>{};
  function Fixture(){
    const ref=useRef<HTMLDivElement>(null);
    const [open,setOpen]=useState(false),[deleted,setDeleted]=useState(new Set(["image-3"]));
    const [members,setMembers]=useState<Member[]>([]);
    const [scope,setScope]=useState("fixture-a");
    const [messages,setMessages]=useState(original);
    useResizableLayout(ref,"rc9-gallery-visual");
    close=()=>setOpen(false);markDeleted=ids=>setDeleted(new Set(ids));
    updateMembers=()=>setMembers([...members]);
    switchScope=()=>{setScope("fixture-b");setMessages([docMessage,archive]);};
    expire=id=>setMessages(old=>old.map(m=>m.message_id===id?{...m,expires_at:Math.ceil(Date.now()/1000)+2}:m));
    return <CoreMessageProvider value={createCoreMessageLookup(locale,{ru:LEGACY_RUSSIAN})}>
      <TemplateSvgDefs/><div ref={ref} style={{padding:16}}><button id="gallery-trigger" onClick={()=>setOpen(true)}>Files</button></div>
      <TemplateFilesDialog open={open} onClose={()=>setOpen(false)} messages={messages} channels={channels}
        members={members} activeChannelId="room" deletedBlobIds={deleted} authorityScope={scope}
        initialSelectedMessageId={selectedMessageId}
        onFetchDecryptedFile={selectedFetch} onFetchThumbnail={fetchThumbnail}
        onSaveFileAs={m=>{actions.push("download:"+m.message_id);}} onJumpToMessage={m=>actions.push("jump:"+m.message_id)}
        onUploadFile={async()=>{}}/>
    </CoreMessageProvider>;
  }
  root.render(<Fixture/>);
  return {
    requests:()=>requests.map(r=>({id:r.id,max:r.max,aborted:r.signal?.aborted??null,settled:r.settled})),
    peak:()=>peak,active:()=>active,selectedRequests,actions,
    resolve:(index:number,invalid=false)=>requests[index].resolve(invalid?new Uint8Array(2*1024*1024+1):bytes),
    resolveAll:()=>requests.forEach(r=>r.resolve(bytes)),
    close:()=>close(),markDeleted:(ids:string[])=>markDeleted(ids),refreshMembers:()=>updateMembers(),
    switchScope:()=>switchScope(),expire:(id:string)=>expire(id),
    dispose:()=>{root.unmount();host.remove();style.remove();},
  };
}
