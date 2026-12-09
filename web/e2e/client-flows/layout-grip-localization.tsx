import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { useResizableLayout, LAYOUT_SIZES_STORAGE_KEY } from "../../src/hooks/useResizableLayout";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";

export async function runLayoutGripLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const previous = localStorage.getItem(LAYOUT_SIZES_STORAGE_KEY);
  localStorage.setItem(LAYOUT_SIZES_STORAGE_KEY, JSON.stringify({nav:300,"nav-mobile":300}));
  let choose: (locale: string)=>void = ()=>{};
  let showDialog: (show: boolean)=>void = ()=>{};
  const catalogs = {ja: {"layout.grip.nav":"チャット幅", "layout.grip.pixels":"{value} ピクセル", "layout.grip.window.west":"左端の幅", "layout.grip.percent":"{value} パーセント"}};
  function Shell({show}: {show: boolean}) {
    const ref=useRef<HTMLDivElement>(null);
    useResizableLayout(ref,"grip-fixture");
    return <><div ref={ref} data-testid="grip-shell" style={{width:700}}>
      <div id="sidebar" style={{width:"var(--size-nav, 238px)",height:60}}/>
    </div>{show && <><dialog open id="demo-call-dialog" className="studio-window" style={{width:350,height:240}}/>
      <dialog open id="files-dialog" className="studio-window"><div className="files-split" style={{width:400}}><div id="file-list" style={{width:184,height:60}}/></div></dialog></>}</>;
  }
  function Fixture(){const [locale,setLocale]=useState("en");const [show,setShow]=useState(false);choose=setLocale;showDialog=setShow;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><Shell show={show}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Grip locale fixture: "+label);};
  const grip=()=>host.querySelector<HTMLDivElement>(".grip-nav");
  const shell=()=>host.querySelector<HTMLDivElement>('[data-testid="grip-shell"]')!;
  const label=()=>grip()?.getAttribute("aria-label");
  const value=()=>grip()?.getAttribute("aria-valuenow");
  const numeric=()=>["aria-valuemin","aria-valuemax","aria-valuenow"].map(key=>grip()?.getAttribute(key)).join("/");
  const pointer=(type:string,x:number)=>new PointerEvent(type,{bubbles:true,cancelable:true,isPrimary:true,pointerId:999,pointerType:"mouse",button:0,clientX:x});
  try{
    root.render(<Fixture/>);
    await wait(()=>label()==="Chat list width" && value()==="300","English grip baseline");
    const initial=grip()!;
    if(initial.getAttribute("role")!=="separator" || initial.getAttribute("aria-controls")!=="sidebar" || initial.getAttribute("aria-orientation")!=="vertical" || initial.title!=="Chat list width · Double-click to reset" || initial.getAttribute("aria-valuetext")!=="300 px")throw new Error("Grip accessibility baseline");
    initial.focus();
    const initialNumeric=numeric();
    choose("ja");
    await wait(()=>label()==="チャット幅" && grip()?.getAttribute("aria-valuetext")==="300 ピクセル","Live localized grip");
    if(grip()!==initial || document.activeElement!==initial || numeric()!==initialNumeric || grip()?.getAttribute("title")!=="チャット幅 · Double-click to reset")throw new Error("Grip identity, focus, numeric attributes or fallback changed");
    initial.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true,cancelable:true}));
    await wait(()=>value()==="308" && grip()?.getAttribute("aria-valuetext")==="308 ピクセル","Keyboard resize after language switch");
    initial.dispatchEvent(pointer("pointerdown",100));
    initial.dispatchEvent(pointer("pointermove",110));
    await wait(()=>value()==="318" && initial.dataset.grabbing==="true","Active pointer resize");
    choose("en");
    await wait(()=>label()==="Chat list width" && grip()?.getAttribute("aria-valuetext")==="318 px","Locale switch during drag");
    if(grip()!==initial || initial.dataset.grabbing!=="true" || document.activeElement!==initial)throw new Error("Language switch interrupted active drag");
    initial.dispatchEvent(pointer("pointerup",120));
    await wait(()=>value()==="328" && initial.dataset.grabbing===undefined,"Drag completes after locale change");
    if(shell().style.getPropertyValue("--size-nav")!=="328px" || JSON.parse(localStorage.getItem(LAYOUT_SIZES_STORAGE_KEY)??"{}").nav!==328)throw new Error("Resize persistence changed");
    choose("ja");
    await wait(()=>label()==="チャット幅","Japanese locale restored");
    showDialog(true);
    await wait(()=>host.querySelector(".grip-window-west")?.getAttribute("aria-label")==="左端の幅" && host.querySelector(".grip-files")?.getAttribute("aria-valuetext")==="46 パーセント","Dynamic window and percent grip use active locale");
    const west=host.querySelector(".grip-window-west");
    const files=host.querySelector(".grip-files");
    choose("en");
    await wait(()=>west?.getAttribute("aria-label")==="Window width (left edge)" && files?.getAttribute("aria-valuetext")==="46%","Existing dynamic grips translated");
    if(west!==host.querySelector(".grip-window-west") || files!==host.querySelector(".grip-files") || files?.getAttribute("aria-valuenow")!=="46")throw new Error("Dynamic grip identity or percent changed");
    initial.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true,cancelable:true}));
    await wait(()=>value()==="238" && shell().style.getPropertyValue("--size-nav")==="","Keyboard reset");
    return ["layout-grip-live-labels-and-focus","layout-grip-locale-during-drag-and-keyboard-resize","layout-grip-dynamic-dialog-and-percent"];
  }finally{root.unmount();host.remove();if(previous===null)localStorage.removeItem(LAYOUT_SIZES_STORAGE_KEY);else localStorage.setItem(LAYOUT_SIZES_STORAGE_KEY,previous);}
}
