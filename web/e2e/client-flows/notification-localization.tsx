import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateSettingsDialog } from "../../src/components/template/TemplateSettingsDialog";
import type { TemplateUIPrefs } from "../../src/components/template/TemplateDialogs";
import { DEFAULT_CLIENT_SETTINGS } from "../../src/lib/app-types";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";

export async function runNotificationLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  let choose: (locale: string) => void = () => {};
  const japanese = { ja: {
    "settings.notifications.title": "通知",
    "settings.messages.title": "メッセージ",
    "settings.notifications.messageSounds": "通知音",
  }};
  function Fixture() {
    const [locale, setLocale] = useState("en");
    choose = setLocale;
    const [prefs, setPrefs] = useState<TemplateUIPrefs>({layout:"team",compact:false,seasonal:false,smoothScroll:true,enterToSend:true,quietByDefault:false,sounds:true});
    const [client, setClient] = useState(DEFAULT_CLIENT_SETTINGS);
    return <CoreMessageProvider value={createCoreMessageLookup(locale, japanese)}>
      <TemplateSettingsDialog open initialTab="notifications" onClose={()=>{}}
        uiPrefs={prefs} onSaveUiPrefs={setPrefs}
        clientSettings={client} onUpdateClientSettings={setClient}
        onResetLayoutSizes={()=>{}} layoutResetStatus=""
        userId="fixture" username="fixture" role="member" />
    </CoreMessageProvider>;
  }
  const wait = async (condition:()=>boolean,label:string) => {
    const deadline=performance.now()+5000;
    while(performance.now()<deadline){
      if(condition())return;
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    }
    throw new Error("Notification locale fixture: "+label);
  };
  const panel=()=>host.querySelector<HTMLElement>("#settings-panel-notifications:not([hidden])");
  const sound=()=>host.querySelector<HTMLInputElement>("#settings-panel-notifications #profile-sounds");
  try {
    root.render(<Fixture/>);
    await wait(()=>Boolean(panel()?.textContent?.includes("Notification sounds")),"English panel");
    const initial=panel();
    if (!initial || !host.querySelector("#settings-tab-notifications")?.textContent?.includes("Notifications") ||
        !initial.textContent?.includes("Browser status:")) throw new Error("Incomplete English panel");
    if (/[А-Яа-яЁё]/u.test(initial.textContent)) throw new Error("Hardcoded Russian in English panel");
    sound()!.click();
    await wait(()=>sound()?.checked===false,"saved sound preference");
    choose("ja");
    await wait(()=>Boolean(panel()?.textContent?.includes("通知音")),"Japanese live label");
    if (panel()!==initial || sound()?.checked!==false ||
        !host.querySelector("#settings-tab-notifications")?.textContent?.includes("通知") ||
        !panel()?.textContent?.includes("Incoming call ringtone") ||
        !panel()?.textContent?.includes("Always")) throw new Error("Locale switch remounted panel, changed state or lost fallback");
    choose("en");
    await wait(()=>Boolean(panel()?.textContent?.includes("Notification sounds")),"English fallback restored");
    if(panel()!==initial||sound()?.checked!==false)throw new Error("Locale switch lost settings");
    const messagesTab = host.querySelector<HTMLButtonElement>("#settings-tab-messages");
    const messages = () => host.querySelector<HTMLElement>("#settings-panel-messages:not([hidden])");
    const quiet = () => host.querySelector<HTMLInputElement>("#settings-panel-messages #profile-quiet");
    if (!messagesTab || !messagesTab.textContent?.includes("Messages")) throw new Error("Missing English Messages tab");
    messagesTab.click();
    await wait(() => Boolean(messages()?.textContent?.includes("Send silently by default")), "English Messages panel");
    const initialMessages = messages();
    const english = initialMessages?.textContent ?? "";
    for (const label of ["Messages", "Manage message sending in chats.", "Send with Enter", "Shift + Enter inserts a line break.", "Send silently by default", "The bell in the composer changes the mode for the open chat only."]) {
      if (!english.includes(label)) throw new Error("Missing English Messages text: " + label);
    }
    if (/[А-Яа-яЁё]/u.test(english)) throw new Error("Hardcoded Russian in English Messages panel");
    if (!quiet() || quiet()!.checked) throw new Error("Unexpected initial quiet preference");
    quiet()!.click();
    await wait(() => quiet()?.checked === true, "saved quiet preference");
    choose("ja");
    await wait(() => Boolean(messages()?.textContent?.includes("メッセージ")), "Japanese Messages title");
    if (messages() !== initialMessages || quiet()?.checked !== true || !messagesTab.textContent?.includes("メッセージ") || !messages()?.textContent?.includes("Send with Enter")) throw new Error("Messages locale switch lost state or fallback");
    choose("en");
    await wait(() => Boolean(messagesTab.textContent?.includes("Messages")), "English Messages restored");
    if (messages() !== initialMessages || quiet()?.checked !== true || !messages()?.textContent?.includes("Send silently by default")) throw new Error("Messages locale restore lost state");
    return ["notification-catalog-english","notification-catalog-live-japanese-per-key-fallback","notification-catalog-state-preserved", "messages-catalog-english", "messages-catalog-live-japanese-per-key-fallback", "messages-catalog-state-preserved"];
  } finally {root.unmount();host.remove();}
}
