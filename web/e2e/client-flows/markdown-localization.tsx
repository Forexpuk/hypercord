import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { MarkdownMessage } from "../../src/components/MarkdownMessage";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runMarkdownLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const gif=location.origin+"/missing-localization-fixture.gif";
  const code="const text = '{name} 日本語';";
  const text="**Literal {name} 日本語** #kanban:fixture-task\n```js\n"+code+"\n```\n"+gif;
  const copied:string[]=[];const tasks:string[]=[];
  const descriptor=Object.getOwnPropertyDescriptor(navigator,"clipboard");
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"markdown.copyCode":"コードをコピー","markdown.gif.open":"GIF を開く"}};
  let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><MarkdownMessage text={text} token="" onOpenKanbanTask={id=>tasks.push(id)}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Markdown locale fixture: "+label);};
  const copy=()=>host.querySelector<HTMLButtonElement>("button[title]")!;const link=()=>host.querySelector<HTMLAnchorElement>("a[href]")!;const pre=()=>host.querySelector("pre")!;
  try {Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(value:string)=>{copied.push(value);}}});root.render(<Fixture/>);await wait(()=>!!copy()&&!!link(),"GIF error fallback");
    if(copy().title!=="Copy code"||link().textContent?.trim()!=="GIF (open)")throw new Error("English Markdown presentation missing");
    const button=copy(),anchor=link(),block=pre();button.focus();choose("ja");await wait(()=>button.title==="コードをコピー"&&anchor.textContent?.trim()==="GIF を開く","Japanese labels");
    if(copy()!==button||link()!==anchor||pre()!==block||document.activeElement!==button||anchor.href!==gif||anchor.target!=="_blank"||anchor.rel!=="noreferrer"||block.textContent!==code||host.querySelector("strong")?.textContent!=="Literal {name} 日本語")throw new Error("Locale changed Markdown identity or literal content");
    button.click();await wait(()=>copied.length===1,"copy callback");if(copied[0]!==code)throw new Error("Copied code changed");host.querySelector<HTMLButtonElement>('[data-testid="kanban-deeplink-fixture-task"]')!.click();if(tasks.length!==1||tasks[0]!=="fixture-task")throw new Error("Task callback changed");
    choose("ru");await wait(()=>button.title==="Копировать код"&&anchor.textContent?.trim()==="GIF (открыть)","Russian compatibility");
    return ["markdown-localized-gif-fallback-and-stable-content","markdown-exact-copy-and-task-callback"];
  }finally{root.unmount();host.remove();if(descriptor)Object.defineProperty(navigator,"clipboard",descriptor);else Reflect.deleteProperty(navigator,"clipboard");}
}
