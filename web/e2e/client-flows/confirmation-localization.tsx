import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateWorkspace } from "../../src/components/template/TemplateWorkspace";
import { makeWorkspaceProps } from "../../src/components/template/__tests__/workspace-fixture";
import type { ChatMessage } from "../../src/lib/chat-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runConfirmationLocalizationFlow(): Promise<string[]> {
  const host=document.createElement("section");document.body.appendChild(host);const root=createRoot(host);
  const message:ChatMessage={seq:1,message_id:"confirm-fixture",channel_id:"dm-bob",sender_user_id:"u-admin",sender_device_id:"dev-1",key_epoch:1,text:"Literal {name} 日本語",created_at:1700000000};
  const deleted:string[]=[],copied:string[]=[];let failCopy=true;
  const props=makeWorkspaceProps({messages:[message],onDeleteMessage:id=>deleted.push(id)});
  const catalogs={ru:LEGACY_RUSSIAN,ja:{"dialogs.deleteMessage.title":"メッセージを削除しますか？","dialogs.deleteMessage.cancel":"キャンセル","dialogs.copyFallback.title":"テキストを手動でコピー","dialogs.copyFallback.label":"コピーするテキスト","workspace.notice.copied":"コピーしました"}};
  const clipboardDescriptor=Object.getOwnPropertyDescriptor(navigator,"clipboard"),execDescriptor=Object.getOwnPropertyDescriptor(document,"execCommand");let choose:(locale:string)=>void=()=>{};
  function Fixture(){const [locale,setLocale]=useState("en");choose=setLocale;return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}><TemplateWorkspace {...props}/></CoreMessageProvider>;}
  const wait=async(condition:()=>boolean,label:string)=>{const deadline=performance.now()+5000;while(performance.now()<deadline){if(condition())return;await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}throw new Error("Confirmation fixture: "+label);};
  const menu=()=>host.querySelector<HTMLElement>("#ctx-menu");const control=()=>host.querySelector<HTMLButtonElement>('[data-message-id="confirm-fixture"] .ctx-row-control')!;
  const openAction=async(name:string)=>{control().focus();control().click();await wait(()=>!!menu(),"menu open");const button=Array.from(menu()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(b=>b.textContent?.trim()===name);if(!button)throw new Error("Missing action: "+name);button.click();await wait(()=>!menu(),"menu close");};
  const deletion=()=>host.querySelector<HTMLDialogElement>("#delete-confirm-dialog")!;const copy=()=>host.querySelector<HTMLDialogElement>("#copy-fallback-dialog")!;const title=(dlg:HTMLDialogElement)=>dlg.querySelector("h3")?.textContent;const confirm=()=>deletion().querySelector<HTMLButtonElement>("#delete-confirm-submit")!;const cancel=()=>deletion().querySelector<HTMLButtonElement>("button.secondary:not(.ctx-danger)")!;const field=()=>copy().querySelector<HTMLTextAreaElement>("textarea")!;
  const dismiss=async(dlg:HTMLDialogElement,button:HTMLButtonElement)=>{const closed=new Promise<void>(resolve=>dlg.addEventListener("close",()=>resolve(),{once:true}));button.click();await closed;await wait(()=>!dlg.open,"dialog closed");};
  try {Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:async(value:string)=>{if(failCopy)throw new Error("fixture clipboard unavailable");copied.push(value);}}});Object.defineProperty(document,"execCommand",{configurable:true,value:()=>false});root.render(<Fixture/>);await wait(()=>!!control(),"mounted");
    await openAction("Delete");await wait(()=>deletion().open,"delete dialog open");if(title(deletion())!=="Delete message?"||cancel().textContent?.trim()!=="Cancel"||confirm().textContent?.trim()!=="Delete"||!deletion().textContent?.includes(message.text))throw new Error("English confirmation missing");
    const dialog=deletion(),submit=confirm(),cancelButton=cancel();cancelButton.focus();choose("ja");await wait(()=>title(dialog)==="メッセージを削除しますか？"&&cancelButton.textContent?.trim()==="キャンセル","Japanese confirmation");if(deletion()!==dialog||confirm()!==submit||cancel()!==cancelButton||document.activeElement!==cancelButton||!dialog.textContent?.includes(message.text)||deleted.length)throw new Error("Locale changed confirmation state");
    await dismiss(dialog,cancelButton);if(deleted.length)throw new Error("Cancel deleted a message");await openAction("Delete");await wait(()=>dialog.open,"reopen");choose("ru");await wait(()=>title(dialog)==="Удалить сообщение?","Russian confirmation");await dismiss(dialog,confirm());if(JSON.stringify(deleted)!==JSON.stringify([message.message_id]))throw new Error("Confirm target changed");
    choose("en");await wait(()=>control().getAttribute("aria-label")==="Message actions","English restored");await openAction("Copy text");await wait(()=>copy().open&&!!field()&&field().selectionEnd===message.text.length&&document.activeElement===field(),"fallback selection");if(title(copy())!=="Copy text manually"||field().getAttribute("aria-label")!=="Text to copy"||field().value!==message.text||!field().readOnly||copied.length)throw new Error("English copy fallback missing");
    const copyDialog=copy(),textarea=field();textarea.setSelectionRange(2,7);choose("ja");await wait(()=>title(copyDialog)==="テキストを手動でコピー"&&textarea.getAttribute("aria-label")==="コピーするテキスト","Japanese clipboard fallback");if(copy()!==copyDialog||field()!==textarea||document.activeElement!==textarea||textarea.value!==message.text||textarea.selectionStart!==2||textarea.selectionEnd!==7||copied.length)throw new Error("Locale changed clipboard text or selection");
    await dismiss(copyDialog,copyDialog.querySelector<HTMLButtonElement>("button.primary")!);failCopy=false;await openAction("Copy text");await wait(()=>copied.length===1&&host.querySelector("#notice")?.textContent?.trim()==="コピーしました","copy success");choose("ru");await wait(()=>host.querySelector("#notice")?.textContent?.trim()==="Скопировано","live copied notice");if(copied[0]!==message.text||copyDialog.open)throw new Error("Copy success payload changed");
    return ["confirmation-localized-cancel-and-exact-delete-target","clipboard-fallback-localized-selection-and-success-notice"];
  }finally{root.unmount();host.remove();if(clipboardDescriptor)Object.defineProperty(navigator,"clipboard",clipboardDescriptor);else Reflect.deleteProperty(navigator,"clipboard");if(execDescriptor)Object.defineProperty(document,"execCommand",execDescriptor);else Reflect.deleteProperty(document,"execCommand");}
}

// A real workspace deletion confirmation using a controlled callback.
export async function mountRC9VisualConfirmation() {
  const host=document.createElement("section"),style=document.createElement("style");
  host.style.cssText="position:fixed;inset:0;overflow:hidden";
  const css=await fetch("/signed-widget-test-theme.css");
  if(!css.ok)throw Error("Missing actual stylesheet");
  style.textContent=await css.text();
  document.head.appendChild(style);document.body.appendChild(host);
  const root=createRoot(host),deleted:string[]=[];
  const message:ChatMessage={seq:1,message_id:"visual-confirm",channel_id:"dm-bob",sender_user_id:"u-admin",
    sender_device_id:"dev-1",key_epoch:1,text:"Проверка точного сообщения.",created_at:1700000000};
  const props=makeWorkspaceProps({messages:[message],activeChannelId:"dm-bob",onDeleteMessage:id=>deleted.push(id)});
  localStorage.setItem("hc_template_ui_prefs_v2",JSON.stringify({layout:"team"}));
  root.render(<CoreMessageProvider value={createCoreMessageLookup("ru",{ru:LEGACY_RUSSIAN})}><TemplateWorkspace {...props}/></CoreMessageProvider>);
  return {deleted};
}
