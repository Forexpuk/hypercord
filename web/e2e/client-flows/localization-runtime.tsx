import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { LocalizationCatalogClient } from "../../src/lib/localization/catalog-client";
import { LocalizationRuntimeProvider, useLocalizationRuntime } from "../../src/lib/localization/LocalizationRuntimeProvider";
import { useCoreMessages } from "../../src/lib/localization/core-message-context";

export async function runLocalizationRuntimeFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const target = document.documentElement;
  const previous = { lang: target.lang, dir: target.dir };
  const origin = "https://localization-runtime.invalid";
  const raw = JSON.stringify({messages:{"call.title.voiceChannel":"قناة صوتية"}});
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw))), b=>b.toString(16).padStart(2,"0")).join("");
  const pack = {locale:"ar",package_id:"example.ar",version:"1.0.0",display_name:"العربية",direction:"rtl",core_schema_version:1,local_origin:true,content_digest:digest,translated_keys:1,reference_keys:1191};
  let enabled = false;
  let failDownload = false;
  let failInventory = true;
  let activeRaw = raw;
  let activePack = pack;
  let inventoryCalls = 0;
  let revision = 0;
  const client = new LocalizationCatalogClient({storage:null,fetchImpl:async url => {
    if (url.endsWith("/inventory")) { inventoryCalls++; if (failInventory) return new Response("unavailable",{status:503}); return new Response(JSON.stringify({revision,server_default:enabled?"ar":"en",packs:enabled?[activePack]:[],user_preference:""})); }
    return new Response(failDownload?"unavailable":activeRaw,{status:failDownload?503:200});
  }});
  let otherCalls=0;
  const other = new LocalizationCatalogClient({storage:null,fetchImpl:async()=>{otherCalls++;return new Response(JSON.stringify({revision:0,server_default:"en",packs:[],user_preference:""}));}});
  client.setSession(origin,"one","fixture-one");
  other.setSession(origin,"two","fixture-two");
  await client.sync(); await other.sync();
  function Probe() {
    const t=useCoreMessages(); const runtime=useLocalizationRuntime(); const [draft,setDraft]=useState("");
    return <div data-runtime-locale={t.locale} data-account={runtime?.state.accountId}>
      <span data-runtime-title>{t("call.title.voiceChannel")}</span><span data-runtime-fallback>{t("call.stage.connected")}</span>
      <input value={draft} onChange={event=>setDraft(event.target.value)} />
    </div>;
  }
  const render = (value:LocalizationCatalogClient)=>root.render(<LocalizationRuntimeProvider client={value}><Probe/></LocalizationRuntimeProvider>);
  const query = <T extends HTMLElement>(selector:string)=>host.querySelector<T>(selector);
  const wait = async (condition:()=>boolean,label:string)=>{
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}
    throw new Error("Runtime locale fixture: "+label);
  };
  const matches=(locale:string,dir:string,title:string,account:string)=>query("[data-runtime-locale]")?.dataset.runtimeLocale===locale&&query("[data-runtime-locale]")?.dataset.account===account&&target.lang===locale&&target.dir===dir&&query("[data-runtime-title]")?.textContent===title;
  try {
    render(client);
    await wait(()=>matches("en","ltr","Voice channel","one"),"English zero pack");
    if(client.getState().revision!==-1)throw new Error("Initial inventory failure not exercised");
    failInventory=false; window.dispatchEvent(new Event("online"));
    await wait(()=>client.getState().revision===0,"initial inventory recovery");
    const input=query<HTMLInputElement>("input")!;
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"draft preserved");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    await wait(()=>input.value==="draft preserved","draft input");
    enabled=true; revision=1; window.dispatchEvent(new Event("focus"));
    await wait(()=>matches("ar","rtl","قناة صوتية","one"),"verified RTL catalog");
    if(query("[data-runtime-fallback]")?.textContent!=="Connected"||query("input")!==input||document.activeElement!==input||input.value!=="draft preserved")throw new Error("Locale switch lost fallback, draft, DOM identity or focus");
    failDownload=true; await client.sync();
    await wait(()=>matches("en","ltr","Voice channel","one"),"failed catalog falls back");
    failDownload=false; window.dispatchEvent(new Event("online"));
    await wait(()=>matches("ar","rtl","قناة صوتية","one"),"catalog recovery");
    activeRaw=JSON.stringify({messages:{"call.title.voiceChannel":"قناة جديدة"}});
    const nextDigest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(activeRaw))),b=>b.toString(16).padStart(2,"0")).join("");
    activePack={...pack,version:"1.0.1",content_digest:nextDigest}; revision=2;
    window.dispatchEvent(new Event("focus"));
    await wait(()=>matches("ar","rtl","قناة جديدة","one"),"remote pack replacement");
    enabled=false; revision=3; window.dispatchEvent(new Event("focus"));
    await wait(()=>matches("en","ltr","Voice channel","one"),"remote pack removal");
    enabled=true; revision=4; window.dispatchEvent(new Event("online"));
    await wait(()=>matches("ar","rtl","قناة جديدة","one"),"remote pack reinstall");
    render(other);
    await wait(()=>matches("en","ltr","Voice channel","two"),"account switch");
    await client.sync();
    client.clearForLogout();
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    if(!matches("en","ltr","Voice channel","two"))throw new Error("Prior account changed current lookup");
    const oldCalls=inventoryCalls;
    const beforeFocus=otherCalls;
    window.dispatchEvent(new Event("focus"));
    await wait(()=>otherCalls>beforeFocus,"current client refreshed");
    if(inventoryCalls!==oldCalls)throw new Error("Prior client refreshed after provider replacement");
    other.clearForLogout();
    await wait(()=>matches("en","ltr","Voice channel",""),"logout resets locale");
    const afterLogout=otherCalls;
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    if(otherCalls!==afterLogout)throw new Error("Logged-out provider refreshed inventory");
    return ["localization-runtime-verified-rtl-and-english-fallback","localization-runtime-switch-preserves-draft-focus-and-dom","localization-runtime-replacement-fences-old-client","localization-runtime-remote-refresh-and-logout"];
  } finally {root.unmount();host.remove();if(target.lang!==previous.lang||target.dir!==previous.dir)throw new Error("Runtime provider did not restore root locale attributes");}
}
