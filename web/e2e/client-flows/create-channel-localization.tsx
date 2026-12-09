import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { CreateChannelDialog } from "../../src/components/template/TemplateDialogs";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runCreateChannelLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");document.body.appendChild(host);
  const root = createRoot(host);
  const catalogs = {ru: LEGACY_RUSSIAN, ja: {"dialogs.createChannel.title.voice": "新しい音声チャンネル", "dialogs.createChannel.saving": "作成中…", "dialogs.createChannel.capacity": "参加人数 ({min}–{max})"}};
  let choose: (locale: string) => void = () => {};
  let finish: () => void = () => {};
  const calls: Array<[string,string,number]> = [];let closes = 0;
  function Fixture() {
    const [locale,setLocale] = useState("en");const [open,setOpen] = useState(false);
    const [kind,setKind] = useState<"text"|"voice">("text");choose=setLocale;
    return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}>
      <button data-testid="create-text-trigger" onClick={() => {setKind("text");setOpen(true);}}>Text fixture</button>
      <button data-testid="create-voice-trigger" onClick={() => {setKind("voice");setOpen(true);}}>Voice fixture</button>
      <CreateChannelDialog open={open} defaultKind={kind} onClose={() => {closes++;setOpen(false);}} onCreate={(name,kind,max) => {calls.push([name,kind,max]);return new Promise<void>(resolve => {finish=resolve;});}}/>
    </CoreMessageProvider>;
  }
  const wait = async (condition: () => boolean,label: string) => {
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}
    throw new Error("Create channel locale fixture: "+label);
  };
  const dialog=()=>host.querySelector<HTMLDialogElement>("#create-channel-dialog")!;
  const title=()=>dialog().querySelector("h3")?.textContent?.trim();
  const name=()=>dialog().querySelector<HTMLInputElement>("input:not([type=number])")!;
  const capacity=()=>dialog().querySelector<HTMLInputElement>('input[type=number]');
  const select=()=>dialog().querySelector<HTMLSelectElement>("select")!;
  const submit=()=>dialog().querySelector<HTMLButtonElement>('button[type=submit]')!;
  const input=(el: HTMLInputElement,value: string)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(el,value);el.dispatchEvent(new Event("input",{bubbles:true}));};
  try{
    root.render(<Fixture/>);await wait(()=>!!host.querySelector('[data-testid="create-text-trigger"]'),"fixture ready");
    const trigger=host.querySelector<HTMLButtonElement>('[data-testid="create-text-trigger"]')!;
    trigger.focus();trigger.click();await wait(()=>dialog().open,"open text");
    if(title()!=="New text channel"||name().placeholder!=="discussion"||name().maxLength!==32||!name().required||!submit().disabled||capacity()||select().options[0].text!=="Text channel (#)")throw new Error("English create channel missing");
    input(name(),"   ");await wait(()=>submit().disabled,"blank name stays disabled");
    input(name(),"  Канал {name} 日本語  ");select().value="voice";select().dispatchEvent(new Event("change",{bubbles:true}));
    await wait(()=>title()==="New voice channel"&&!!capacity(),"switch kind");
    const originalName=name(), originalCapacity=capacity()!,originalSelect=select();
    if(originalCapacity.min!=="2"||originalCapacity.max!=="10"||originalCapacity.value!=="10")throw new Error("Capacity limits changed");
    input(originalCapacity,"20");await wait(()=>originalCapacity.value==="10","upper clamp");
    input(originalCapacity,"1");await wait(()=>originalCapacity.value==="2","lower clamp");
    input(originalCapacity,"6");await wait(()=>originalCapacity.value==="6","selected capacity");
    originalName.focus();choose("ja");await wait(()=>title()==="新しい音声チャンネル","Japanese title");
    if(name()!==originalName||select()!==originalSelect||capacity()!==originalCapacity||name().value!=="  Канал {name} 日本語  "||capacity()?.value!=="6"||select().value!=="voice"||document.activeElement!==originalName||!dialog().textContent?.includes("参加人数 (2–10)")||submit().textContent?.trim()!=="Create")throw new Error("Locale changed form state or fallback");
    submit().click();await wait(()=>calls.length===1&&submit().textContent?.trim()==="作成中…"&&submit().disabled,"pending create");
    choose("ru");await wait(()=>title()==="Новый голосовой канал"&&submit().textContent?.trim()==="Создание…","Russian pending");
    if(JSON.stringify(calls)!==JSON.stringify([["Канал {name} 日本語","voice",6]])||name()!==originalName||capacity()?.value!=="6"||!submit().disabled)throw new Error("Create callback or pending state changed");
    const closed=new Promise<void>(resolve=>dialog().addEventListener("close",()=>resolve(),{once:true}));finish();await closed;await wait(()=>!dialog().open&&document.activeElement===trigger,"success and focus");
    if(closes!==1)throw new Error("Create closed more than once");
    const voiceTrigger=host.querySelector<HTMLButtonElement>('[data-testid="create-voice-trigger"]')!;voiceTrigger.focus();voiceTrigger.click();await wait(()=>dialog().open&&name().value===""&&capacity()?.value==="10"&&select().value==="voice","voice reopen resets form");
    dialog().querySelector<HTMLButtonElement>('button[aria-label="Закрыть окно"]')!.click();await wait(()=>!dialog().open&&document.activeElement===voiceTrigger,"cancel focus");
    if(calls.length!==1)throw new Error("Cancel created a channel");
    return ["create-channel-localized-kind-and-bounds","create-channel-live-form-and-exact-payload","create-channel-reopen-and-cancel"];
  }finally{finish();root.unmount();host.remove();}
}
