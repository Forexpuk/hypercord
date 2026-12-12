import React, {useRef,useState} from "react";
import {createRoot} from "react-dom/client";
import {TemplateFilesDialog} from "../../src/components/template/TemplateFilesDialog";
import {MediaViewerDialog} from "../../src/components/template/TemplateDialogs";
import {TemplateSvgDefs} from "../../src/components/template/TemplateIcons";
import {ADMIN_SESSION} from "../../src/components/template/__tests__/workspace-fixture";
import {useChatMessages} from "../../src/hooks/useChatMessages";
import {useResizableLayout} from "../../src/hooks/useResizableLayout";
import type {ChatMessage} from "../../src/lib/chat-types";
import {CoreMessageProvider} from "../../src/lib/localization/core-message-context";
import {createCoreMessageLookup,LEGACY_RUSSIAN} from "../../src/lib/localization/core-messages";

export async function mountRC9AttachmentViewer(locale="en") {
  const host=document.createElement("section"),style=document.createElement("style");
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();
  host.style.cssText="position:fixed;inset:0;background:#1b1b1b";
  document.head.appendChild(style);document.body.appendChild(host);
  const root=createRoot(host);
  const messages:ChatMessage[]=["a","b","c"].map((id,i)=>({
    seq:3-i,message_id:id,channel_id:"room",sender_user_id:"fixture",sender_device_id:"fixture",
    key_epoch:1,text:"",created_at:1700000000-i,file_blob_id:"blob-"+id,
    file_name:id==="c"?"note.txt":id+".png",file_size:1024,
  }));
  const channels=[{channel_id:"room",name:"общий",kind:"text" as const}];
  const requests:{id:string;max?:number;signal?:AbortSignal;resolve:(bytes:Uint8Array|null)=>void}[]=[];
  const fetchPreview=(m:ChatMessage,max?:number,_progress?:boolean,signal?:AbortSignal)=>new Promise<Uint8Array|null>(resolve=>requests.push({id:m.message_id,max,signal,resolve}));
  let setDeleted:(ids:Set<string>)=>void=()=>{}, closeManager:()=>void=()=>{};
  function Fixture(){
    const ref=useRef<HTMLDivElement>(null);
    const [open,setOpen]=useState(false),[deleted,markDeleted]=useState(new Set<string>());
    const [media,setMedia]=useState<{url:string;name:string}|null>(null);
    useResizableLayout(ref,"rc9-attachment-viewer");
    setDeleted=markDeleted;closeManager=()=>setOpen(false);
    return <CoreMessageProvider value={createCoreMessageLookup(locale,{ru:LEGACY_RUSSIAN})}>
      <TemplateSvgDefs/><div ref={ref} style={{padding:16}}><button id="attachment-viewer-trigger" onClick={()=>setOpen(true)}>Files</button></div>
      <TemplateFilesDialog open={open} onClose={()=>setOpen(false)} messages={messages} channels={channels}
        members={[]} activeChannelId="room" deletedBlobIds={deleted} onFetchDecryptedFile={fetchPreview}
        onSaveFileAs={()=>{}} onJumpToMessage={()=>{}} onUploadFile={async()=>{}}
        onOpenMediaViewer={setMedia} onReleaseMediaViewer={url=>setMedia(current=>current?.url===url?null:current)}/>
      <MediaViewerDialog media={media} onClose={()=>setMedia(null)}/>
    </CoreMessageProvider>;
  }
  const canvas=document.createElement("canvas");canvas.width=640;canvas.height=360;
  const ctx=canvas.getContext("2d")!;ctx.fillStyle="#28384d";ctx.fillRect(0,0,640,360);
  ctx.fillStyle="#aac2d8";ctx.fillRect(60,60,520,240);
  const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error("PNG fixture unavailable")),"image/png"));
  const bytes=new Uint8Array(await blob.arrayBuffer());
  root.render(<Fixture/>);
  return {
    requests:()=>requests.map(r=>({id:r.id,max:r.max,aborted:r.signal?.aborted??null})),
    resolve:(index:number,oversized=false)=>requests[index].resolve(oversized?new Uint8Array(15*1024*1024+1):bytes),
    setDeleted:(ids:string[])=>setDeleted(new Set(ids)),closeManager:()=>closeManager(),
    dispose:()=>{root.unmount();host.remove();style.remove();},
  };
}

export async function runRC9AttachmentViewerFlow():Promise<string[]> {
  const fixture=await mountRC9AttachmentViewer();
  const q=<T extends HTMLElement=HTMLElement>(s:string)=>document.querySelector<T>(s)!;
  const wait=async(test:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}
    throw Error("RC9 attachment viewer: "+label);
  };
  const rows=()=>Array.from(document.querySelectorAll<HTMLButtonElement>('#files-dialog [data-testid="files-list-item"]'));
  const detail=()=>q("#file-detail");
  const image=()=>detail()?.querySelector<HTMLImageElement>(".file-preview-img");
  const viewer=()=>q<HTMLDialogElement>("#media-viewer");
  const manager=()=>q<HTMLDialogElement>("#files-dialog");
  const unavailable=async(url:string)=>{try {await fetch(url);return false;}catch{return true;}};
  try {
    await wait(()=>!!q("#attachment-viewer-trigger"),"mount");
    q("#attachment-viewer-trigger").focus();q("#attachment-viewer-trigger").click();
    await wait(()=>manager().open&&fixture.requests().length===1,"first request");
    if(fixture.requests()[0].max!==15*1024*1024)throw Error("Image limit changed");
    rows()[1].click();await wait(()=>fixture.requests().length===2,"second request");
    if(fixture.requests()[0].aborted!==true)throw Error("Retired request was not aborted");
    fixture.resolve(0);await new Promise<void>(r=>requestAnimationFrame(()=>r()));
    if(image())throw Error("Retired image published under another name");
    fixture.resolve(1);await wait(()=>image()?.naturalWidth===640,"actual PNG");
    const url=image()!.src,opener=q<HTMLButtonElement>(".file-preview-open");
    opener.focus();opener.click();
    await wait(()=>viewer().open&&q<HTMLImageElement>("#media-full")?.naturalWidth===640,"viewer opens same PNG");
    if(q<HTMLImageElement>("#media-full").src!==url||q<HTMLImageElement>("#media-full").alt!=="b.png")throw Error("Viewer identity changed");
    q<HTMLButtonElement>("#media-viewer .modal-head .x").click();
    await wait(()=>!viewer().open&&document.activeElement===opener,"return to preview focus");
    if(await unavailable(url))throw Error("Preview revoked while still selected");
    rows()[0].click();await wait(()=>fixture.requests().length===3,"new selection");
    if(!await unavailable(url))throw Error("Deselected object URL retained");
    fixture.resolve(2);await wait(()=>image()?.naturalWidth===640,"replacement image");
    const replacement=image()!.src;q(".file-preview-open").click();
    await wait(()=>viewer().open,"viewer reopen");
    fixture.setDeleted(["blob-a"]);
    await wait(()=>!viewer().open&&!image()&&detail().textContent!.includes("File deleted from the server"),"deleted preview and viewer retire");
    if(!await unavailable(replacement))throw Error("Deleted object URL retained");
    rows()[1].click();await wait(()=>fixture.requests().length===4,"other image request");
    fixture.closeManager();await wait(()=>!manager().open&&fixture.requests()[3].aborted===true,"close aborts request");
    fixture.resolve(3);await new Promise<void>(r=>requestAnimationFrame(()=>r()));
    if(image())throw Error("Late image after close");
    q("#attachment-viewer-trigger").click();
    await wait(()=>manager().open,"manager reopens");
    rows()[1].click();await wait(()=>fixture.requests().length===5,"reopened preview request");
    fixture.resolve(4,true);await wait(()=>detail()?.textContent?.includes("Could not decrypt file for preview.")===true,"oversized callback rejected "+JSON.stringify(fixture.requests()));
    if(image())throw Error("Oversized preview created");
    rows()[2].click();await wait(()=>fixture.requests().length===6,"text request");
    if(fixture.requests()[5].max!==64*1024)throw Error("Text limit changed");
    return ["rc9-attachment-preview-selection-abort-url-retirement","rc9-attachment-viewer-focus-deletion-and-byte-bounds"];
  }finally{fixture.dispose();}
}

// Exercise the real chat fetch/decryption path with a stalled HTTP body.
// The runner serves an isolated synthetic response, never a live account.
export async function runRC9AttachmentTransportAbortFlow() {
  const host=document.createElement("section");document.body.appendChild(host);
  const root=createRoot(host),originalFetch=window.fetch,controller=new AbortController();
  const noop=()=>{};
  let chat:ReturnType<typeof useChatMessages>|undefined;
  const session={...ADMIN_SESSION,token:"fixture-attachment-transport"};
  const msg:ChatMessage={
    seq:1,message_id:"transport",channel_id:"room",sender_user_id:"fixture",sender_device_id:"fixture",
    key_epoch:1,text:"",created_at:1700000000,file_blob_id:"10000000-0000-4000-8000-000000000001",
    file_name:"transport.png",file_size:1024,file_key:"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  };
  let headersSeen=false,signalMatches=false;
  function Fixture(){
    const sessionRef=useRef(session),wsRef=useRef<WebSocket|null>(null),reconnect=useRef<(()=>void)|null>(null);
    const channelRef=useRef("room"),keyRef=useRef(null);
    chat=useChatMessages({session,sessionRef,wsRef,forceReconnectRef:reconnect,wsConnected:false,
      activeChannelId:"room",setActiveChannelId:noop,activeChannelRef:channelRef,currentRoomKey:null,
      currentRoomKeyRef:keyRef,apiFetch:async()=>({}),setCallError:noop,silentSend:false,
      setShowMediaPlayer:noop,setShowSoundpad:noop,setShowBoard:noop,setShowKanban:noop,
      setShowFilesDrawer:noop,setCipherEmojis:noop,onClearComposer:noop});
    return null;
  }
  const wait=async(test:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}
    throw Error("Attachment transport: "+label);
  };
  try{
    window.fetch=(async(input,init)=>{
      const response=await originalFetch(input,init);
      if(String(input)==="/api/files/"+msg.file_blob_id){
        signalMatches=init?.signal===controller.signal;
        headersSeen=true;
      }
      return response;
    }) as typeof fetch;
    root.render(<Fixture/>);
    await wait(()=>!!chat,"chat hook ready");
    let completed=false,rejection="";
    const pending=chat!.fetchDecryptedFile(msg,15*1024*1024,false,controller.signal).then(
      ()=>{completed=true;},error=>{rejection=error instanceof DOMException?error.name:String(error);completed=true;});
    await wait(()=>headersSeen,"real response headers");
    if(completed||!signalMatches)throw Error("Attachment request did not retain the caller signal/body");
    controller.abort();
    await wait(()=>completed,"aborted HTTP body");
    await pending;
    if(rejection!=="AbortError")throw Error("Expected actual AbortError, got "+rejection);
    return {headersSeen,signalMatches,rejection};
  }finally{controller.abort();window.fetch=originalFetch;root.unmount();host.remove();}
}
