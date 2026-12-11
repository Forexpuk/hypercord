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
  const client = new LocalizationCatalogClient({storage:null,fetchImpl:async url => {
    if (url.endsWith("/inventory")) return new Response(JSON.stringify({revision:enabled?1:0,server_default:enabled?"ar":"en",packs:enabled?[pack]:[],user_preference:""}));
    return new Response(failDownload?"unavailable":raw,{status:failDownload?503:200});
  }});
  const other = new LocalizationCatalogClient({storage:null,fetchImpl:async()=>new Response(JSON.stringify({revision:0,server_default:"en",packs:[],user_preference:""}))});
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
    const input=query<HTMLInputElement>("input")!;
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"draft preserved");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    await wait(()=>input.value==="draft preserved","draft input");
    enabled=true; await client.sync();
    await wait(()=>matches("ar","rtl","قناة صوتية","one"),"verified RTL catalog");
    if(query("[data-runtime-fallback]")?.textContent!=="Connected"||query("input")!==input||document.activeElement!==input||input.value!=="draft preserved")throw new Error("Locale switch lost fallback, draft, DOM identity or focus");
    failDownload=true; await client.sync();
    await wait(()=>matches("en","ltr","Voice channel","one"),"failed catalog falls back");
    failDownload=false; await client.sync();
    await wait(()=>matches("ar","rtl","قناة صوتية","one"),"catalog recovery");
    render(other);
    await wait(()=>matches("en","ltr","Voice channel","two"),"account switch");
    await client.sync();
    client.clearForLogout();
    await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    if(!matches("en","ltr","Voice channel","two"))throw new Error("Prior account changed current lookup");
    return ["localization-runtime-verified-rtl-and-english-fallback","localization-runtime-switch-preserves-draft-focus-and-dom","localization-runtime-replacement-fences-old-client"];
  } finally {root.unmount();host.remove();if(target.lang!==previous.lang||target.dir!==previous.dir)throw new Error("Runtime provider did not restore root locale attributes");}
}
