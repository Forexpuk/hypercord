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
    return ["notification-catalog-english","notification-catalog-live-japanese-per-key-fallback","notification-catalog-state-preserved"];
  } finally {root.unmount();host.remove();}
}
