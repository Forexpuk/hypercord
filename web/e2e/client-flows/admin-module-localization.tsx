import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateSettingsDialog } from "../../src/components/template/TemplateSettingsDialog";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";
import { DEFAULT_CLIENT_SETTINGS } from "../../src/lib/app-types";
import type { TemplateUIPrefs } from "../../src/components/template/TemplateDialogs";

export async function runAdminModuleLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const previousFetch = window.fetch;
  const requests = {keys:0,bots:0};
  let choose: (locale:string)=>void = ()=>{};
  const prefs: TemplateUIPrefs = {layout:"team",compact:false,seasonal:false,smoothScroll:true,enterToSend:true,quietByDefault:false,sounds:true};
  function Fixture() {
    const [locale,setLocale]=useState("en"); choose=setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale,{ru:LEGACY_RUSSIAN,ja:{"settings.admin.tab.bots":"ボット"}})}>
      <TemplateSettingsDialog open initialTab="mcp" onClose={()=>{}} uiPrefs={prefs} onSaveUiPrefs={()=>{}} clientSettings={DEFAULT_CLIENT_SETTINGS} onUpdateClientSettings={()=>{}} onResetLayoutSizes={()=>{}} layoutResetStatus="hint" token="synthetic-admin" userId="fixture" username="fixture" role="admin"/>
    </CoreMessageProvider>;
  }
  const wait=async(condition:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}
    throw new Error("Admin module locale fixture: "+label);
  };
  const panel=()=>host.querySelector<HTMLElement>("#settings-panel-mcp:not([hidden])");
  const contains=(s:string)=>Boolean(panel()?.textContent?.includes(s));
  const input=(selector:string)=>panel()?.querySelector<HTMLInputElement>(selector);
  const edit=(element:HTMLInputElement,value:string)=>{
    element.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(element,value);
    element.dispatchEvent(new Event("input",{bubbles:true}));
  };
  const settle=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  try {
    window.fetch=async (input,init)=>{
      const path=new URL(input instanceof Request?input.url:String(input),location.origin).pathname;
      if(init?.method && init.method!=="GET")throw new Error("Unexpected fixture mutation");
      if(path==="/api/admin/mcp-keys"){requests.keys++;return new Response(JSON.stringify({keys:[]}));}
      if(path==="/api/bots"){requests.bots++;return new Response(JSON.stringify({bots:[]}));}
      return new Response("{}",{status:404});
    };
    root.render(<Fixture/>);
    await wait(()=>contains("Create MCP key")&&contains("No active MCP keys.")&&requests.keys===1,"module follows English Core");
    const key=input('input[placeholder="Example: cursor-kanban"]')!;
    if(!key)throw new Error("Key name input missing");
    edit(key,"synthetic-draft"); await settle();
    choose("ru");
    await wait(()=>contains("Создать MCP-ключ"),"Russian compatibility"); await settle();
    if(requests.keys!==1||input('input[placeholder="Например: cursor-kanban"]')!==key||key.value!=="synthetic-draft"||document.activeElement!==key)throw new Error("MCP locale change reloaded data or lost draft/focus");
    choose("ja");
    await wait(()=>contains("Create MCP key"),"module fallback with Japanese Core"); await settle();
    if(requests.keys!==1||key.value!=="synthetic-draft")throw new Error("MCP fallback reloaded data or lost draft");
    Array.from(panel()!.querySelectorAll<HTMLButtonElement>("button")).find(b=>b.textContent?.trim()==="ボット")!.click();
    await wait(()=>contains("No chat bots have been created yet.")&&requests.bots===1&&Boolean(input('input[placeholder="kanban_assistant"]')),"bots follow English fallback");
    const username=input('input[placeholder="kanban_assistant"]')!;
    if(!username)throw new Error("Bot username input missing");
    edit(username,"synthetic_bot"); await settle();
    choose("ru");
    await wait(()=>contains("Чат-боты пока не созданы."),"bots Russian compatibility");await settle();
    if(requests.bots!==1||input('input[placeholder="kanban_assistant"]')!==username||username.value!=="synthetic_bot"||document.activeElement!==username)throw new Error("Bot locale change reloaded data or lost draft/focus");
    choose("en");await wait(()=>contains("No chat bots have been created yet."),"bots English restored");await settle();
    if(requests.bots!==1||username.value!=="synthetic_bot")throw new Error("Bot English switch changed data or draft");
    return ["admin-module-locale-follows-core-and-falls-back","admin-module-language-switch-preserves-drafts-focus-and-fetch-count"];
  } finally {root.unmount();host.remove();window.fetch=previousFetch;}
}
