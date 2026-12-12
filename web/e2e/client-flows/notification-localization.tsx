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
  const devices = navigator.mediaDevices;
  const previousEnumerate = Object.getOwnPropertyDescriptor(devices, "enumerateDevices");
  let enumerationCount = 0;
  const originalFetch = window.fetch;
  let deviceRequests = 0;
  let deviceResponse: "http" | "invalid" | "success" | "network" = "http";
  const deviceRows = [
    {device_id:"current-fixture", device_name:"Рабочий компьютер", created_at:1, last_seen_at:2, active_sessions:2, is_current:true},
    {device_id:"other-fixture", device_name:"", created_at:1, last_seen_at:2, active_sessions:1, is_current:false},
  ];
  const deviceFixture = [
    {kind:"audioinput", deviceId:"fixture-mic", label:"Микрофон USB", groupId:"fixture"},
    {kind:"audioinput", deviceId:"fixture-mic2", label:"", groupId:"fixture"},
    {kind:"audiooutput", deviceId:"fixture-output", label:"", groupId:"fixture"},
    {kind:"videoinput", deviceId:"fixture-camera", label:"", groupId:"fixture"},
  ];
  const japanese = { ja: {
    "settings.notifications.title": "通知",
    "settings.security.title": "セキュリティとデバイス",
    "settings.security.error.http": "デバイスを読み込めません ({status})。",
    "settings.security.current": "現在: {name}",
    "settings.media.title": "通話とメディア E2EE",
    "settings.media.device.microphone": "{number} 番のマイク",
    "settings.media.ptt.capture": "キーを押してください…",
    "settings.media.ptt.space": "スペース",
    "settings.shell.title": "設定",
    "settings.shell.close": "設定を閉じる",
    "settings.shell.categories": "設定カテゴリ",
    "settings.shell.saved": "保存済み",
    "settings.messages.title": "メッセージ",
    "settings.appearance.title": "外観",
    "settings.appearance.layout.restored": "既定のサイズに戻しました。",
    "settings.notifications.messageSounds": "通知音",
  }};
  function Fixture() {
    const [locale, setLocale] = useState("en");
    const [open, setOpen] = useState(true);
    choose = setLocale;
    const [prefs, setPrefs] = useState<TemplateUIPrefs>({layout:"team",compact:false,seasonal:false,smoothScroll:true,enterToSend:true,quietByDefault:false,sounds:true});
    const [client, setClient] = useState(DEFAULT_CLIENT_SETTINGS);
    const shellRef = useRef<HTMLDivElement>(null);
    const {resetAllLayoutSizes, resetNotice} = useResizableLayout(shellRef, "locale-fixture");
    return <CoreMessageProvider value={createCoreMessageLookup(locale, japanese)}>
      <div ref={shellRef} data-testid="locale-layout-shell" />
      <TemplateSettingsDialog open={open} initialTab="notifications" onClose={()=>setOpen(false)}
        uiPrefs={prefs} onSaveUiPrefs={setPrefs}
        clientSettings={client} onUpdateClientSettings={setClient}
        onResetLayoutSizes={resetAllLayoutSizes} layoutResetStatus={resetNotice}
        token="synthetic-local-fixture" userId="fixture" username="fixture" role="member" currentEpoch={7} safetyCodeStr="FIXTURE-SAFETY-CODE" onLogout={()=>{}} />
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
    Object.defineProperty(devices, "enumerateDevices", {configurable:true, value: async () => { enumerationCount++; return deviceFixture; }});
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname;
      if (url === "/api/devices") {
        if (init?.method && init.method !== "GET") throw new Error("Unexpected device mutation in localization fixture");
        deviceRequests++;
        if (deviceResponse === "network") throw new Error("opaque transport failure");
        if (deviceResponse === "http") return new Response(JSON.stringify({error:"opaque server text"}), {status:503});
        return new Response(JSON.stringify(deviceResponse === "invalid" ? {devices:[{}]} : {devices:deviceRows}), {status:200});
      }
      if (url === "/api/users/me/totp/recovery-codes" || url === "/api/auth/passkeys") {
        if (init?.method && init.method !== "GET") throw new Error("Unexpected security mutation in localization fixture");
        return new Response(JSON.stringify({remaining:0,total:0,credentials:[]}), {status:200});
      }
      return originalFetch(input, init);
    };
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
    for (const label of ["Appearance", "Message density and chat appearance.", "Compact message list", "Reduce spacing between messages.", "Seasonal effects", "Light snow and frost around the message composer.", "Smooth scrolling", "Smooth wheel scrolling and navigation to the latest message. System reduced motion takes precedence.", "Panel sizes", "Reset all", "Drag a boundary. Double-click to restore its default size."]) {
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
    const dialog = host.querySelector<HTMLDialogElement>("#settings-dialog");
    const heading = host.querySelector<HTMLElement>("#settings-title");
    const header = host.querySelector<HTMLElement>("#settings-dialog .modal-head");
    const nav = host.querySelector<HTMLElement>("#settings-dialog [role=tablist]");
    const close = header?.querySelector<HTMLButtonElement>("button.x");
    const autosave = header?.querySelector<HTMLElement>('[data-testid="settings-autosave-status"]');
    if (!dialog?.open || dialog.getAttribute("aria-labelledby") !== heading?.id || heading?.textContent !== "Settings" || close?.getAttribute("aria-label") !== "Close settings" || nav?.getAttribute("aria-label") !== "Settings categories") throw new Error("English shell or accessible names missing");
    if (!header?.textContent?.includes("Saved automatically in this browser.") || /[А-Яа-яЁё]/u.test(header.textContent ?? "") || /[А-Яа-яЁё]/u.test(nav?.textContent ?? "")) throw new Error("English settings shell incomplete");
    if (!nav?.textContent?.includes("Calls and E2EE") || !nav.textContent.includes("Security") || nav.querySelector("#settings-tab-monitor, #settings-tab-mcp")) throw new Error("Member navigation labels or role gate regression");
    if (autosave?.getAttribute("role") !== "status" || autosave.getAttribute("aria-live") !== "polite") throw new Error("Autosave live region lost");
    await wait(() => autosave?.textContent === "Autosave", "English idle autosave status");
    compact()!.click();
    await wait(() => autosave?.textContent === "Saved", "English saved status");
    appearanceTab.focus();
    choose("ja");
    await wait(() => heading?.textContent === "設定", "Japanese dialog title");
    if (close?.getAttribute("aria-label") !== "設定を閉じる" || nav?.getAttribute("aria-label") !== "設定カテゴリ" || autosave?.textContent !== "保存済み" || document.activeElement !== appearanceTab || appearance() !== initialAppearance || !header.textContent?.includes("Saved automatically in this browser.")) throw new Error("Live settings shell translation, fallback or focus lost");
    await wait(() => autosave?.textContent === "Autosave", "Japanese missing idle status falls back to English");
    appearanceTab.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowDown", bubbles:true, cancelable:true}));
    await wait(() => messages() !== null && document.activeElement === messagesTab, "Keyboard navigation in translated dialog");
    if (messagesTab.getAttribute("aria-selected") !== "true" || appearanceTab.getAttribute("aria-selected") !== "false" || messagesTab.tabIndex !== 0 || appearanceTab.tabIndex !== -1) throw new Error("Translated tab semantics changed");
    choose("en");
    await wait(() => heading?.textContent === "Settings", "English shell restored");
    if (document.activeElement !== messagesTab || !quiet()?.checked || close?.getAttribute("aria-label") !== "Close settings") throw new Error("Shell restore lost focus, preference or label");
    const mediaTab = host.querySelector<HTMLButtonElement>("#settings-tab-media")!;
    const media = () => host.querySelector<HTMLElement>("#settings-panel-media:not([hidden])");
    mediaTab.click();
    await wait(() => Boolean(media()?.querySelector('option[value="fixture-mic2"]')), "Media panel enumerates fixture devices");
    const initialMedia = media()!;
    const selects = Array.from(initialMedia.querySelectorAll<HTMLSelectElement>("select"));
    const [mic, output, camera, codec] = selects;
    const numberedMicLabel = () => mic.options[2].text;
    if (selects.length !== 4 || mic.options[0].text !== "Default" || mic.options[1].text !== "Микрофон USB" || numberedMicLabel() !== "Microphone 2" || output.options[1].text !== "Output 1" || camera.options[1].text !== "Camera 1" || codec.options[0].text !== "Auto") throw new Error("Media labels or OS device names incorrect");
    const ownedText = initialMedia.cloneNode(true) as HTMLElement;
    ownedText.querySelector('option[value="fixture-mic"]')?.remove();
    if (/[А-Яа-яЁё]/u.test(ownedText.textContent ?? "")) throw new Error("Unlocalized application-owned Media text");
    mic.value = "fixture-mic2"; mic.dispatchEvent(new Event("change", {bubbles:true}));
    await wait(() => mic.value === "fixture-mic2", "Microphone selected");
    const ptt = initialMedia.querySelector<HTMLButtonElement>("button.secondary")!;
    if (ptt.title !== "Click to change the key") throw new Error("Missing PTT accessible tooltip");
    ptt.click();
    await wait(() => ptt.textContent === "Press a key…", "English PTT capture");
    choose("ja");
    await wait(() => ptt.textContent === "キーを押してください…", "Japanese active PTT capture");
    if (media() !== initialMedia || mic.value !== "fixture-mic2" || numberedMicLabel() !== "2 番のマイク" || mic.options[1].text !== "Микрофон USB" || output.options[1].text !== "Output 1" || enumerationCount !== 1) throw new Error("Locale switch changed device names, choice or enumeration");
    window.dispatchEvent(new KeyboardEvent("keydown", {code:"Space", key:" ", bubbles:true, cancelable:true}));
    await wait(() => ptt.textContent === "スペース", "Japanese captured Space label");
    choose("en");
    await wait(() => ptt.textContent === "Space", "English captured Space label");
    if (media() !== initialMedia || mic.value !== "fixture-mic2" || enumerationCount !== 1 || numberedMicLabel() !== "Microphone 2") throw new Error("English restore lost Media state");
    ptt.click();
    await wait(() => ptt.textContent === "Press a key…", "Second capture");
    window.dispatchEvent(new KeyboardEvent("keydown", {code:"Escape", key:"Escape", bubbles:true, cancelable:true}));
    await wait(() => ptt.textContent === "Space", "Cancel capture preserves key");
    const securityTab = host.querySelector<HTMLButtonElement>("#settings-tab-security")!;
    const security = () => host.querySelector<HTMLElement>("#settings-panel-security:not([hidden])");
    securityTab.click();
    await wait(() => Boolean(security()?.textContent?.includes("Unable to load the device list (503).")), "English device HTTP error");
    const initialSecurity = security()!;
    const refresh = Array.from(initialSecurity.querySelectorAll<HTMLButtonElement>("button")).find(button => button.textContent?.trim() === "Refresh")!;
    if (!initialSecurity.textContent?.includes("Room key (Epoch #7)") || !initialSecurity.textContent.includes("FIXTURE-SAFETY-CODE") || !initialSecurity.textContent.includes("Current account: @fixture") || initialSecurity.textContent.includes("opaque server text")) throw new Error("Security identifiers or error boundary changed");
    choose("ja");
    await wait(() => Boolean(security()?.textContent?.includes("デバイスを読み込めません (503)。")), "Japanese retained HTTP error");
    if (deviceRequests !== 1 || security() !== initialSecurity) throw new Error("Locale switch reloaded device list or remounted panel");
    deviceResponse = "invalid"; refresh.click();
    await wait(() => Boolean(security()?.textContent?.includes("The server returned an invalid device list.")), "Invalid payload English fallback");
    deviceResponse = "network"; refresh.click();
    await wait(() => Boolean(security()?.textContent?.includes("Unable to load devices")), "Transport failure English fallback");
    if (security()?.textContent?.includes("opaque transport failure")) throw new Error("Raw transport error rendered");
    deviceResponse = "success"; refresh.click();
    await wait(() => Boolean(security()?.textContent?.includes("現在: Рабочий компьютер")), "Device names retained after refresh");
    if (!security()?.textContent?.includes("Active devices (2)") || !security()?.textContent?.includes("Sessions: 2 · current-fixt") || !security()?.textContent?.includes("Sessions: 1 · other-fixtur") || initialSecurity.textContent?.includes("Unable to load devices")) throw new Error("Device identifiers or error recovery changed");
    const revokeButtons = () => Array.from(initialSecurity.querySelectorAll<HTMLButtonElement>("button")).filter(button => button.textContent?.trim() === "Revoke");
    if (revokeButtons().length !== 1 || revokeButtons()[0].closest(".settings-row")?.textContent?.includes("Рабочий компьютер")) throw new Error("Current device revoke gate changed");
    choose("en");
    await wait(() => Boolean(security()?.textContent?.includes("Рабочий компьютер (current)")), "English device status restored");
    if (security() !== initialSecurity || Number(deviceRequests) !== 4 || !security()?.textContent?.includes("FIXTURE-SAFETY-CODE") || revokeButtons().length !== 1) throw new Error("Locale restore lost device state");
    close!.click();
    await wait(() => dialog.open === false, "Translated close button closes actual dialog");
    return ["notification-catalog-english","notification-catalog-live-japanese-per-key-fallback","notification-catalog-state-preserved", "messages-catalog-english", "messages-catalog-live-japanese-per-key-fallback", "messages-catalog-state-preserved", "appearance-catalog-english", "appearance-catalog-live-japanese-per-key-fallback", "appearance-real-layout-reset-and-live-status", "appearance-catalog-state-preserved", "settings-shell-english-accessible-names", "settings-shell-live-autosave-and-fallback", "settings-shell-keyboard-focus-and-close", "media-catalog-device-labels-and-fallback", "media-catalog-live-ptt-capture", "media-catalog-device-state-preserved", "security-catalog-error-state-and-fallback", "security-catalog-device-identifiers-and-role-gates", "security-catalog-state-preserved"];
  } finally {
    root.unmount();host.remove();
    window.fetch = originalFetch;
    if (previousEnumerate) Object.defineProperty(devices, "enumerateDevices", previousEnumerate);
    else Reflect.deleteProperty(devices, "enumerateDevices");
    if (previousSizes === null) localStorage.removeItem(LAYOUT_SIZES_STORAGE_KEY);
    else localStorage.setItem(LAYOUT_SIZES_STORAGE_KEY, previousSizes);
  }
}
