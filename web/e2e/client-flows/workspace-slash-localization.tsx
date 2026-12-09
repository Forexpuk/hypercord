import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import { filterSlashCommands } from "../../src/lib/app-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runWorkspaceSlashLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const sent:string[]=[];const props=makeWorkspaceProps({soundpadEnabled:false,onSendMessage:async text=>{sent.push(text);}});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"workspace.slash.poll":"暗号化された投票を作成","workspace.slash.todo":"タスクリストを作成"}};
  let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Workspace slash fixture: "+label);};
  const draft=()=>host.querySelector<HTMLTextAreaElement>("#draft")!;
  const menu=()=>host.querySelector<HTMLElement>('[data-testid="slash-command-menu"]');
  const rows=()=>Array.from(menu()?.querySelectorAll<HTMLButtonElement>('[role="option"]')||[]);
  const token=(row:HTMLElement)=>row.querySelector(".slash-cmd-name")?.textContent;
  const row=(cmd:string)=>rows().find(el=>token(el)===cmd);
  const desc=(cmd:string)=>row(cmd)?.querySelector(".slash-cmd-desc")?.textContent;
  const selected=()=>rows().find(el=>el.getAttribute("aria-selected")==="true");
  const change=(value:string)=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(draft(),value);draft().dispatchEvent(new Event("input",{bubbles:true}));};
  const key=(value:string)=>draft().dispatchEvent(new KeyboardEvent("keydown",{key:value,bubbles:true,cancelable:true}));
  try {root.render(<Fixture/>);await wait(()=>!!draft(),"mounted");draft().focus();change("/");await wait(()=>rows().length>0,"suggestions");
    const expected=filterSlashCommands("/",{soundpadEnabled:false}).map(item=>item.cmd);
    if(desc("/poll")!=="Create an E2EE poll (/poll Question | Option 1 | Option 2)"||desc("/clear")!=="Clear the input field")throw new Error("English slash descriptions missing");
    if(JSON.stringify(rows().map(token))!==JSON.stringify(expected)||row("/soundpad"))throw new Error("Slash command order or availability changed");
    const original=rows();const originalDraft=draft();const poll=row("/poll")!;const index=original.indexOf(poll);
    for(let i=0;i<index;i++)key("ArrowDown");await wait(()=>selected()===poll,"keyboard selection");choose("ja");await wait(()=>desc("/poll")==="暗号化された投票を作成","Japanese description");
    if(draft()!==originalDraft||draft().value!=="/"||document.activeElement!==originalDraft||selected()!==poll||rows().some((el,i)=>el!==original[i])||desc("/clear")!=="Clear the input field")throw new Error("Locale changed slash query, selection or order");
    key("Tab");await wait(()=>draft().value==="/poll "&&!menu(),"exact command completion");change("/poll Question {name} | A | B");host.querySelector<HTMLButtonElement>('#composer button[type=submit]')!.click();await wait(()=>sent.length===1&&draft().value==="","send exact command");if(sent[0]!=="/poll Question {name} | A | B")throw new Error("Command payload changed");
    change("/to");await wait(()=>!!row("/todo")&&desc("/todo")==="タスクリストを作成","Japanese matching");choose("ru");await wait(()=>desc("/todo")==="Создать общий список задач (/todo Заголовок | Задача 1 | Задача 2)","Russian compatibility");key("Escape");await wait(()=>!menu()&&draft().value==="/to","dismiss preserves draft");
    change("/TO");await wait(()=>!!row("/todo"),"case insensitive match");row("/todo")!.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,cancelable:true}));await wait(()=>draft().value==="/todo "&&!menu(),"mouse completion");if(sent.length!==1)throw new Error("Completion dispatched a command");
    return ["workspace-slash-localized-descriptions-and-stable-keyboard-selection","workspace-slash-exact-completion-and-command-payload"];
  }finally{root.unmount();host.remove();}
}
