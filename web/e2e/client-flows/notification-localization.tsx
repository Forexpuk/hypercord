import React, { useRef, useState } from "react";
import { useResizableLayout, LAYOUT_SIZES_STORAGE_KEY } from "../../src/hooks/useResizableLayout";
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
  const previousSizes = localStorage.getItem(LAYOUT_SIZES_STORAGE_KEY);
  localStorage.setItem(LAYOUT_SIZES_STORAGE_KEY, JSON.stringify({nav: 300}));
  let choose: (locale: string) => void = () => {};
  const japanese = { ja: {
    "settings.notifications.title": "通知",
    "settings.messages.title": "メッセージ",
    "settings.appearance.title": "外観",
    "settings.appearance.layout.restored": "既定のサイズに戻しました。",
    "settings.notifications.messageSounds": "通知音",
  }};
  function Fixture() {
    const [locale, setLocale] = useState("en");
    choose = setLocale;
    const [prefs, setPrefs] = useState<TemplateUIPrefs>({layout:"team",compact:false,seasonal:false,smoothScroll:true,enterToSend:true,quietByDefault:false,sounds:true});
    const [client, setClient] = useState(DEFAULT_CLIENT_SETTINGS);
    const shellRef = useRef<HTMLDivElement>(null);
    const {resetAllLayoutSizes, resetNotice} = useResizableLayout(shellRef, "locale-fixture");
    return <CoreMessageProvider value={createCoreMessageLookup(locale, japanese)}>
      <div ref={shellRef} data-testid="locale-layout-shell" />
      <TemplateSettingsDialog open initialTab="notifications" onClose={()=>{}}
        uiPrefs={prefs} onSaveUiPrefs={setPrefs}
        clientSettings={client} onUpdateClientSettings={setClient}
        onResetLayoutSizes={resetAllLayoutSizes} layoutResetStatus={resetNotice}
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
    const appearanceTab = host.querySelector<HTMLButtonElement>("#settings-tab-appearance");
    const appearance = () => host.querySelector<HTMLElement>("#settings-panel-appearance:not([hidden])");
    const status = () => host.querySelector<HTMLElement>("#layout-reset-status");
    const compact = () => host.querySelector<HTMLInputElement>("#profile-compact");
    const layoutShell = host.querySelector<HTMLElement>('[data-testid="locale-layout-shell"]');
    if (!appearanceTab || !appearanceTab.textContent?.includes("Appearance")) throw new Error("Missing Appearance tab");
    appearanceTab.click();
    await wait(() => Boolean(appearance()?.textContent?.includes("Panel sizes")), "English Appearance panel");
    const initialAppearance = appearance();
    const appearanceEnglish = initialAppearance?.textContent ?? "";
    for (const label of ["Appearance", "Message density and chat appearance.", "Compact message list", "Reduce spacing between messages.", "Seasonal effects", "Light snow and frost around the message composer.", "Smooth scrolling", "Smooth wheel scrolling and transitions. System reduced motion takes precedence.", "Panel sizes", "Reset all", "Drag a boundary. Double-click to restore its default size."]) {
      if (!appearanceEnglish.includes(label)) throw new Error("Missing English Appearance text: " + label);
    }
    if (/[А-Яа-яЁё]/u.test(appearanceEnglish) || status()?.getAttribute("aria-live") !== "polite") throw new Error("Appearance baseline or accessibility regression");
    await wait(() => layoutShell?.style.getPropertyValue("--size-nav") === "300px", "saved layout applied");
    compact()!.click();
    await wait(() => compact()?.checked === true, "compact preference saved");
    choose("ja");
    await wait(() => Boolean(appearanceTab.textContent?.includes("外観")), "Japanese Appearance title");
    if (!status()?.textContent?.includes("Drag a boundary") || appearance() !== initialAppearance || !compact()?.checked) throw new Error("Appearance hint fallback or state lost");
    host.querySelector<HTMLButtonElement>("#layout-reset")!.click();
    await wait(() => status()?.textContent?.includes("既定のサイズに戻しました。") === true, "Japanese reset status");
    if (layoutShell?.style.getPropertyValue("--size-nav") !== "" || localStorage.getItem(LAYOUT_SIZES_STORAGE_KEY) !== "{}") throw new Error("Actual layout reset did not clear applied and persisted sizes");
    choose("en");
    await wait(() => status()?.textContent?.includes("Default sizes restored.") === true, "English restored status");
    if (appearance() !== initialAppearance || !compact()?.checked) throw new Error("Appearance state lost after locale restore");
    return ["notification-catalog-english","notification-catalog-live-japanese-per-key-fallback","notification-catalog-state-preserved", "messages-catalog-english", "messages-catalog-live-japanese-per-key-fallback", "messages-catalog-state-preserved", "appearance-catalog-english", "appearance-catalog-live-japanese-per-key-fallback", "appearance-real-layout-reset-and-live-status", "appearance-catalog-state-preserved"];
  } finally {
    root.unmount();host.remove();
    if (previousSizes === null) localStorage.removeItem(LAYOUT_SIZES_STORAGE_KEY);
    else localStorage.setItem(LAYOUT_SIZES_STORAGE_KEY, previousSizes);
  }
}
