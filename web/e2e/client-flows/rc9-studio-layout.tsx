import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ProfileDialog, MessageSearchDialog, PluginsDialog } from "../../src/components/template/TemplateDialogs";
import { TemplateSvgDefs } from "../../src/components/template/TemplateIcons";
import { TemplateFilesDialog } from "../../src/components/template/TemplateFilesDialog";
import { ADMIN_SESSION } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import { LAYOUT_SIZES_STORAGE_KEY, useResizableLayout } from "../../src/hooks/useResizableLayout";
import type { ModuleState } from "../../src/modules/contracts";
import type { ChatMessage } from "../../src/lib/chat-types";

export async function runRC9StudioLayoutFlow(savedHeight = false): Promise<string[]> {
  const host=document.createElement("section"),style=document.createElement("style");
  const root=createRoot(host), saved=localStorage.getItem(LAYOUT_SIZES_STORAGE_KEY);
  const messages:ChatMessage[]=Array.from({length:40},(_,i)=>({seq:i+1,message_id:"studio-file-"+i,
    channel_id:"room",sender_user_id:"u-bob",sender_device_id:"fixture",key_epoch:1,text:"",
    created_at:1700000000+i,file_blob_id:"studio-blob-"+i,file_name:"Document "+i+".zip",file_size:100+i}));
  const channels=[{channel_id:"room",name:"Room",kind:"text" as const}];
  let savedName="", downloaded:ChatMessage|undefined;
  function Fixture(){
    const ref=useRef<HTMLDivElement>(null);
    const [mode,setMode]=useState<"profile"|"files"|null>(null);
    useResizableLayout(ref,"rc9-studio-layout");
    return <><div ref={ref}><button id="studio-profile-trigger" onClick={()=>setMode("profile")}>Profile</button>
      <button id="studio-files-trigger" onClick={()=>setMode("files")}>Files</button></div>
      <ProfileDialog open={mode==="profile"} onClose={()=>setMode(null)} session={ADMIN_SESSION}
        presenceStatus="online" onSaveProfile={async patch=>{savedName=patch.display_name;}}
        onLogout={()=>{throw Error("Unexpected logout");}} onOpenSecurity={()=>{}}/>
      <TemplateFilesDialog open={mode==="files"} onClose={()=>setMode(null)} messages={messages} channels={channels}
        members={[]} activeChannelId="room" onSaveFileAs={msg=>{downloaded=msg;}}
        onJumpToMessage={()=>{}} onUploadFile={async()=>{}}/></>;
  }
  const q=<T extends HTMLElement=HTMLElement>(s:string)=>host.querySelector<T>(s)!;
  const wait=async(test:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}
    throw Error("RC9 Studio: "+label);
  };
  const rect=(el:HTMLElement)=>el.getBoundingClientRect();
  const open=async(id:string)=>{
    const trigger=q<HTMLButtonElement>("#studio-"+id+"-trigger");
    trigger.focus();trigger.click();
    const dlg=q<HTMLDialogElement>("#"+id+"-dialog");
    await wait(()=>dlg.open&&dlg.hasAttribute("data-layout-window")&&!!dlg.querySelector(".modal-body"),id+" open");
    return {dlg,trigger};
  };
  const assertChrome=async(dlg:HTMLDialogElement)=>{
    const body=dlg.querySelector<HTMLElement>(".modal-body")!,head=dlg.querySelector<HTMLElement>(".modal-head")!,
      foot=dlg.querySelector<HTMLElement>(".modal-foot")!,modal=dlg.querySelector<HTMLElement>(".modal")!;
    await wait(()=>body.scrollHeight>body.clientHeight+5,"body scrolls "+dlg.id);
    const d=rect(dlg), h=rect(head), f=rect(foot);
    if(h.top<d.top-1||f.bottom>d.bottom+1||f.top<h.bottom||body.clientHeight<1)throw Error("Header/footer clipped: "+dlg.id);
    body.scrollTo({top:body.scrollHeight,behavior:"instant"});
    await wait(()=>body.scrollTop>0,"scroll body");
    if(Math.abs(rect(head).top-h.top)>1||Math.abs(rect(foot).top-f.top)>1||modal.scrollTop!==0||dlg.scrollTop!==0)throw Error("Chrome moved during body scroll: "+dlg.id);
    for(const button of [head.querySelector<HTMLButtonElement>("button.x")!,...foot.querySelectorAll<HTMLButtonElement>("button:not([disabled])")]){
      if(!button||!button.getClientRects().length)continue;
      const r=rect(button), hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
      if(!hit||!button.contains(hit))throw Error("Chrome control inaccessible: "+button.textContent);
    }
    return body;
  };
  try{
    if(savedHeight)localStorage.setItem(LAYOUT_SIZES_STORAGE_KEY,JSON.stringify({"profile-dialog.height":240,"files-dialog.height":240}));
    else localStorage.removeItem(LAYOUT_SIZES_STORAGE_KEY);
    const css=await fetch("/signed-widget-test-theme.css");if(!css.ok)throw Error("Missing actual stylesheet");
    // A constrained dialog without a persisted height reproduces the
    // short-window case independently of the desktop runner resolution.
    style.textContent=await css.text()+"\n#profile-dialog,#files-dialog{max-height:min(260px,calc(100dvh - 26px))!important;transition:none!important}";
    document.head.appendChild(style);document.body.appendChild(host);
    root.render(<CoreMessageProvider value={createCoreMessageLookup("en",{})}><Fixture/></CoreMessageProvider>);
    await wait(()=>!!q("#studio-profile-trigger"),"mounted");
    const profile=await open("profile");
    if(profile.dlg.hasAttribute("data-layout-height")!==savedHeight)throw Error("Incorrect saved-height state");
    await assertChrome(profile.dlg);
    const corner=profile.dlg.querySelector<HTMLElement>(".grip-window-corner")!;
    if(!corner || corner.getAttribute("role")!=="button" || corner.getAttribute("aria-controls")!=="profile-dialog" ||
      corner.getAttribute("aria-label")!=="Resize window (width and height)" ||
      corner.getAttribute("aria-valuenow")!==null) throw Error("Diagonal grip accessibility contract");
    const dimensions=()=>JSON.parse(localStorage.getItem(LAYOUT_SIZES_STORAGE_KEY)??"{}");
    const oldSizes=dimensions();
    corner.focus();
    corner.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true,cancelable:true}));
    corner.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowUp",bubbles:true,cancelable:true}));
    await wait(()=>typeof dimensions()["profile-dialog.width"]==="number"&&typeof dimensions()["profile-dialog.height"]==="number","corner keyboard updates both dimensions");
    if(document.activeElement!==corner)throw Error("Diagonal keyboard resize lost focus");
    corner.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true,cancelable:true}));
    await wait(()=>!profile.dlg.hasAttribute("data-layout-width")&&!profile.dlg.hasAttribute("data-layout-height"),"corner resets both dimensions");
    for(const [key,value] of Object.entries(oldSizes)) {
      if(!key.startsWith("profile-dialog.") && dimensions()[key]!==value)throw Error("Corner reset removed unrelated layout size");
    }
    await assertChrome(profile.dlg);
    const name=q<HTMLInputElement>("#display-name");name.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(name,"Studio fixture");
    name.dispatchEvent(new Event("input",{bubbles:true}));
    await wait(()=>name.value==="Studio fixture","edit name");
    q<HTMLButtonElement>("#profile-form button[type=submit]").click();
    await wait(()=>!profile.dlg.open&&savedName==="Studio fixture"&&document.activeElement===profile.trigger,"save and return focus");
    const files=await open("files");
    if(files.dlg.hasAttribute("data-layout-height")!==savedHeight)throw Error("Incorrect files saved-height state");
    await assertChrome(files.dlg);
    const first=files.dlg.querySelector<HTMLButtonElement>('[data-testid="files-list-item"]')!;
    first.click();
    await wait(() => first.getAttribute("aria-pressed") === "true" &&
      !q<HTMLButtonElement>("#file-download").disabled, "select file before download");
    q<HTMLButtonElement>("#file-download").click();
    if(!downloaded||downloaded!==messages.find(m=>m.message_id===downloaded?.message_id))throw Error("File selection/download changed");
    files.dlg.querySelector<HTMLButtonElement>(".modal-head button.x")!.click();
    await wait(()=>!files.dlg.open&&document.activeElement===files.trigger,"files close focus");
    return ["rc9-studio-fixed-form-chrome-and-save","rc9-studio-fixed-file-chrome-and-actions","rc9-studio-corner-keyboard-and-reset"];
  }finally{
    root.unmount();host.remove();style.remove();
    if(saved===null)localStorage.removeItem(LAYOUT_SIZES_STORAGE_KEY);else localStorage.setItem(LAYOUT_SIZES_STORAGE_KEY,saved);
  }
}

// Dedicated real-pointer fixture: same product dialog and sizing controller,
// without the artificially constrained height used by the chrome regression.
export async function mountRC9StudioResizeFixture() {
  const host=document.createElement("section"),style=document.createElement("style");
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();
  document.head.appendChild(style);document.body.appendChild(host);
  const root=createRoot(host);
  function Fixture(){
    const ref=useRef<HTMLDivElement>(null);
    const [open,setOpen]=useState(false);
    useResizableLayout(ref,"rc9-studio-pointer");
    return <><div ref={ref}><button id="studio-resize-trigger" onClick={()=>setOpen(true)}>Open profile</button></div>
      <ProfileDialog open={open} onClose={()=>setOpen(false)} session={ADMIN_SESSION}
        presenceStatus="online" onSaveProfile={async()=>{}} onLogout={()=>{}} onOpenSecurity={()=>{}}/></>;
  }
  root.render(<CoreMessageProvider value={createCoreMessageLookup("en",{})}><Fixture/></CoreMessageProvider>);
}

// Render the production dialogs with deterministic data and real browser
// controls. No file traffic or account secrets are involved.
export async function mountRC9VisualDialogs() {
  const host=document.createElement("section"),style=document.createElement("style");
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();
  document.head.appendChild(style);document.body.appendChild(host);
  host.style.cssText="position:fixed;inset:0;background:#1b1b1b";
  const root=createRoot(host);
  const messages:ChatMessage[]=Array.from({length:42},(_,i)=>({
    seq:i+1,message_id:"visual-search-"+i,channel_id:"room",sender_user_id:"u-bob",
    sender_device_id:"fixture",key_epoch:1,created_at:1700000000+i*60,
    text:"Проверка интерфейса и файлов — "+i,
    ...(i%3===0?{file_blob_id:"visual-file-"+i,file_name:"Проверка "+String(i).padStart(2,"0")+(i%2===0?".txt":".zip"),file_size:100+i}:{}),
  }));
  const channels=[{channel_id:"room",name:"общий",kind:"text" as const},{channel_id:"other",name:"Other",kind:"text" as const}];
  const actions:string[]=[];
  function Fixture(){
    const ref=useRef<HTMLDivElement>(null);
    const [mode,setMode]=useState<"search"|"files"|null>(null);
    useResizableLayout(ref,"rc9-visual-dialogs");
    return <CoreMessageProvider value={createCoreMessageLookup("ru",{ru:LEGACY_RUSSIAN})}>
      <TemplateSvgDefs/>
      <div ref={ref} style={{padding:16}}>
        <button id="visual-search-trigger" onClick={()=>setMode("search")}>Search</button>
        <button id="visual-files-trigger" onClick={()=>setMode("files")}>Files</button>
      </div>
      <MessageSearchDialog open={mode==="search"} onClose={()=>setMode(null)} scopeLabel="Текущий канал: #общий" messages={messages} members={[]}
        onJumpToMessage={m=>actions.push("jump:"+m.message_id)}/>
      <TemplateFilesDialog open={mode==="files"} onClose={()=>setMode(null)} messages={messages} channels={channels} members={[]} activeChannelId="room"
        onFetchDecryptedFile={async m=>new TextEncoder().encode("Preview for "+m.file_name)}
        onSaveFileAs={m=>{actions.push("download:"+m.message_id);}}
        onJumpToMessage={m=>actions.push("jump:"+m.message_id)} onUploadFile={async()=>{}}/>
    </CoreMessageProvider>;
  }
  root.render(<Fixture/>);
  return {actions};
}

// Real plugin manager; registry writes are controlled callbacks, not a
// demonstration installer or a live module deployment.
export async function mountRC9VisualPlugins(isAdmin = true, canInstallClientPlugins = true) {
  const host=document.createElement("section"),style=document.createElement("style");
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();
  host.style.cssText="position:fixed;inset:0;background:#1b1b1b";
  document.head.appendChild(style);document.body.appendChild(host);
  const root=createRoot(host);
  const initial:ModuleState[]=Array.from({length:18},(_,i)=>{
    const id="fixture.plugin-"+i;
    return {module_id:id,kind:"client",version:"1.0.0",builtin:i<4,
      enabled:true,status:"active",settings:{},install_scope:i%2?"local":"server",
      manifest:{id,name:"Инструмент "+String(i).padStart(2,"0"),description:"Описание установленного инструмента",
        version:"1.0.0",kind:"client",api_version:"2.0",permissions:["ui:rail"],
        entrypoints:{client:{slot:"modal",view_type:"declarative"}}}};
  });
  const actions:string[]=[];
  function Fixture(){
    const ref=useRef<HTMLDivElement>(null);
    const [open,setOpen]=useState(false);
    const [modules,setModules]=useState(initial);
    const [pinned,setPinned]=useState([initial[0].module_id]);
    const [disabled,setDisabled]=useState<string[]>([]);
    useResizableLayout(ref,"rc9-plugin-visual");
    return <><TemplateSvgDefs/><div ref={ref} style={{padding:16}}>
      <button id="visual-plugins-trigger" onClick={()=>setOpen(true)}>Plugins</button>
    </div>
    <PluginsDialog open={open} onClose={()=>setOpen(false)} isAdmin={isAdmin}
      canInstallClientPlugins={canInstallClientPlugins} modules={modules} pinnedIds={pinned}
      localDisabledIds={disabled} onTogglePin={id=>{actions.push("pin:"+id);setPinned(old=>old.includes(id)?old.filter(x=>x!==id):[...old,id]);}}
      onSetModuleLocallyDisabled={(id,off)=>{actions.push("local:"+id+":"+off);setDisabled(old=>off?[...old,id]:old.filter(x=>x!==id));}}
      onOpenModule={mod=>actions.push("open:"+mod.module_id)}
      onSetModuleEnabled={async(id,enabled)=>{actions.push("server:"+id+":"+enabled);setModules(old=>old.map(m=>m.module_id===id?{...m,enabled}:m));}}
      onInstallModule={async manifest=>{actions.push("install-server:"+manifest.id);}}
      onInstallLocalModule={async manifest=>{actions.push("install-local:"+manifest.id);}}
      onUninstallModule={async id=>{actions.push("uninstall:"+id);setModules(old=>old.filter(m=>m.module_id!==id));}}
      onUpdateModule={async id=>{actions.push("update:"+id);}}
      onUpdateModuleSettings={async()=>{}}/>
    </>;
  }
  root.render(<Fixture/>);
  return {actions};
}
