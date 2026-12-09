import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { BASE_CHANNELS, BASE_MEMBERS, makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import { loadChannelNotifyModes } from "../../src/lib/channel-notifications";

export async function runChannelMenuLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const storageKeys=["hc_muted_channels","hc_channel_notify_v1"];const prior=storageKeys.map(key=>localStorage.getItem(key));storageKeys.forEach(key=>localStorage.removeItem(key));
  const channels=BASE_CHANNELS.map(c=>c.channel_id==="general"?{...c,name:"Channel {name} 日本語"}:c.channel_id==="voice-1"?{...c,name:"Room {name} 日本語"}:c);
  const members=BASE_MEMBERS.map(m=>m.user_id==="u-bob"?{...m,display_name:"Bob {name} 日本語"}:m);
  const selected:string[]=[],dm:string[]=[],joined:string[]=[],copied:string[]=[];let left=0;
  const props=makeWorkspaceProps({channels,members,onSelectChannel:id=>selected.push(id),onOpenOrCreateDM:async id=>{dm.push(id);},onJoinVoiceChannel:id=>joined.push(id),onLeaveVoiceChannel:()=>{left++;}});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.context.open":"開く","workspace.context.copyName":"名前をコピー","workspace.context.channelNoticeDisabled":"通知オフ","workspace.context.joinVoice":"参加する"}};
  const descriptor=Object.getOwnPropertyDescriptor(navigator,"clipboard");let choose:(locale:string)=>void=()=>{};let setJoined:(id:string|null)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");const [active,setActive]=useState<string|null>(null);choose=setLocale;setJoined=setActive;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props} activeVoiceChannelId={active}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Channel menu fixture: "+label);};
  const menu=()=>host.querySelector<HTMLElement>("#ctx-menu");const items=()=>Array.from(menu()?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')||[]);const item=(name:string)=>items().find(b=>b.textContent?.trim()===name);const control=(selector:string)=>host.querySelector<HTMLButtonElement>(selector)!;const notice=()=>host.querySelector("#notice")?.textContent?.trim();
  const open=async(selector:string)=>{const c=control(selector);c.focus();c.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:25,clientY:25}));await wait(()=>!!menu()&&document.activeElement===items()[0],"open and focus");};
  const close=async()=>{menu()!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));await wait(()=>!menu(),"close");};
  const channel='[data-view="general"]',peer='[data-view="dm:u-bob"]',voice='[data-voice-join="voice-1"]';
  try {Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(value:string)=>{copied.push(value);}}});root.render(<Fixture/>);await wait(()=>!!control(channel)&&!!control(peer)&&!!control(voice),"mounted");await open(channel);
    if(!item("Open")||!item("Search chat")||!item("Pinned messages")||!item("Disable notifications")||!item("Copy name"))throw new Error("English channel menu missing");
    const original=menu(),nodes=items(),copy=item("Copy name")!;copy.focus();choose("ja");await wait(()=>item("名前をコピー")===copy&&!!item("開く"),"Japanese menu");if(menu()!==original||items().some((b,i)=>b!==nodes[i])||document.activeElement!==copy||menu()?.querySelector(".ctx-menu-heading")?.textContent!=="# Channel {name} 日本語")throw new Error("Locale changed channel identity or focus");
    copy.click();await wait(()=>!menu()&&copied.length===1,"copy channel");await open(channel);item("Disable notifications")!.click();await wait(()=>!menu()&&loadChannelNotifyModes().general==="muted"&&notice()==="通知オフ","mute channel");choose("ru");await wait(()=>notice()==="Уведомления канала отключены","live Russian notice");await open(channel);item("Включить уведомления")!.click();await wait(()=>loadChannelNotifyModes().general==="all"&&!menu(),"unmute channel");await open(channel);item("Открыть")!.click();await wait(()=>!menu()&&selected.length===1,"open channel");
    choose("en");await open(peer);await wait(()=>!!item("Open"),"English DM");item("Copy display name")!.click();await wait(()=>!menu()&&copied.length===2,"copy peer");await open(peer);item("Disable notifications")!.click();await wait(()=>!menu()&&loadChannelNotifyModes()["dm-bob"]==="muted"&&notice()==="Chat notifications disabled","mute peer");await open(peer);item("Enable notifications")!.click();await wait(()=>!menu()&&loadChannelNotifyModes()["dm-bob"]==="all","unmute peer");await open(peer);item("Open")!.click();await wait(()=>!menu()&&dm.length===1,"open peer");
    await open(voice);choose("ja");await wait(()=>!!item("参加する"),"Japanese voice");item("名前をコピー")!.click();await wait(()=>!menu()&&copied.length===3,"copy room");await open(voice);item("参加する")!.click();await wait(()=>!menu()&&joined.length===1,"join room");setJoined("voice-1");await wait(()=>control(voice).dataset.joined==="true","joined presentation");await open(voice);if(!item("Leave voice channel")||item("参加する"))throw new Error("Joined state changed");item("Leave voice channel")!.click();await wait(()=>!menu()&&left===1,"leave room");
    if(JSON.stringify(selected)!==JSON.stringify(["general","voice-1"])||dm[0]!=="u-bob"||joined[0]!=="voice-1"||JSON.stringify(copied)!==JSON.stringify(["# Channel {name} 日本語","Bob {name} 日本語","Room {name} 日本語"]))throw new Error("Channel menu action target changed");
    return ["channel-menu-localized-labels-and-stable-focus","channel-menu-exact-actions-and-persisted-notifications"];
  }finally{root.unmount();host.remove();storageKeys.forEach((key,i)=>prior[i]===null?localStorage.removeItem(key):localStorage.setItem(key,prior[i]!));if(descriptor)Object.defineProperty(navigator,"clipboard",descriptor);else Reflect.deleteProperty(navigator,"clipboard");}
}
