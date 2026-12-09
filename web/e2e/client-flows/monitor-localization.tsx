import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { TemplateSettingsDialog } from "../../src/components/template/TemplateSettingsDialog";
import type { TemplateUIPrefs } from "../../src/components/template/TemplateDialogs";
import { DEFAULT_CLIENT_SETTINGS } from "../../src/lib/app-types";
import { logger } from "../../src/lib/logger";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";

export async function runMonitorLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const oldMode = logger.getMode();
  const oldStoredMode = localStorage.getItem("hc_log_level");
  const oldEntries = logger.getEntries().slice();
  const originalCreateURL = URL.createObjectURL;
  const originalRevokeURL = URL.revokeObjectURL;
  const originalAnchorClick = HTMLAnchorElement.prototype.click;
  let exported: Blob | null = null;
  let filename = "";
  let choose: (locale: string) => void = () => {};
  let setConnected: (connected: boolean) => void = () => {};
  let setUptime: (seconds: number) => void = () => {};
  let setRole: (role: string) => void = () => {};
  const catalogs = {ja: {
    "settings.monitor.title": "サーバーモニター",
    "settings.monitor.sparkline.ms": "平均 {average}、現在 {latest} ms",
    "settings.monitor.uptime.days": "{days}日 {hours}時間",
    "settings.monitor.logLevel.debug": "デバッグ",
    "settings.monitor.reconnecting": "再接続中…",
    "settings.monitor.export": "エクスポート",
  }};
  const prefs: TemplateUIPrefs = {layout:"team",compact:false,seasonal:false,smoothScroll:true,enterToSend:true,quietByDefault:false,sounds:true};
  function Fixture() {
    const [locale, localeChange] = useState("en");
    const [connected, connectionChange] = useState(true);
    const [uptime, uptimeChange] = useState(93600);
    const [role, roleChange] = useState("admin");
    const [client, setClient] = useState({...DEFAULT_CLIENT_SETTINGS, logLevel:"production" as typeof DEFAULT_CLIENT_SETTINGS.logLevel});
    choose = localeChange; setConnected = connectionChange; setUptime = uptimeChange; setRole = roleChange;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
      <TemplateSettingsDialog open initialTab="monitor" onClose={()=>{}} uiPrefs={prefs} onSaveUiPrefs={()=>{}}
        clientSettings={client} onUpdateClientSettings={setClient}
        onResetLayoutSizes={()=>{}} layoutResetStatus="hint" userId="fixture" username="fixture" role={role}
        wsConnected={connected} pingMs={23} packetLossPct={1.25} clientVersion="2.3.0"
        serverMetrics={{version:"3.0.0-rc.1",uptime_sec:uptime,goroutines:42,num_cpu:4,alloc_mb:1,sys_mb:2,ws_clients:2,db_messages:3,load_high:false}}
        telemetryHistory={[{ts:1,pingMs:12,available:0,packetLossPct:0},{ts:2,pingMs:23,available:100,packetLossPct:1.25}]} />
    </CoreMessageProvider>;
  }
  const wait = async (condition:()=>boolean,label:string) => {
    const deadline=performance.now()+5000;
    while(performance.now()<deadline) {if(condition())return; await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));}
    throw new Error("Monitor locale fixture: "+label);
  };
  const panel = () => host.querySelector<HTMLElement>("#settings-panel-monitor:not([hidden])");
  const contains = (text:string) => Boolean(panel()?.textContent?.includes(text));
  const paths = () => Array.from(panel()?.querySelectorAll("svg path") ?? []).map(path=>path.getAttribute("d"));
  const logText = () => panel()?.querySelector('[data-testid="logs-viewer"]')?.textContent;
  try {
    logger.clear();
    root.render(<Fixture/>);
    await wait(()=>contains("Server monitor and diagnostics") && contains("No log entries yet…"), "English empty monitor");
    const initial=panel()!;
    const geometry=JSON.stringify(paths());
    if (paths().length!==2 || !contains("Online (23 ms)") || !contains("v3.0.0-rc.1 (client v2.3.0)") || !contains("1.3%") || !contains("1d 2h · 42") || !contains("23 ms · avg 18") || !contains("100.0 % · avg 50.0") || /[А-Яа-яЁё]/u.test(initial.textContent??"")) throw new Error("Monitor baseline or telemetry values incorrect");
    const debug=Array.from(initial.querySelectorAll<HTMLButtonElement>("button")).find(button=>button.textContent?.trim()==="Debug")!;
    debug.click();
    await wait(()=>logger.getMode()==="debug" && debug.getAttribute("aria-pressed")==="true", "Actual logging mode changed");
    logger.warn("FIXTURE", "Literal {latest} log entry");
    await wait(()=>Boolean(logText()?.includes("[WARN] [FIXTURE] Literal {latest} log entry")), "Raw log rendered");
    const raw=logText();
    const exportBefore=logger.exportText();
    choose("ja");
    await wait(()=>contains("サーバーモニター") && contains("平均 18、現在 23 ms"), "Japanese telemetry");
    if(panel()!==initial || JSON.stringify(paths())!==geometry || logText()!==raw || logger.exportText()!==exportBefore || !contains("1日 2時間 · 42") || !contains("100.0 % · avg 50.0") || !contains("デバッグ") || debug.getAttribute("aria-pressed")!=="true") throw new Error("Locale switch changed telemetry geometry, raw logs or selected mode");
    URL.createObjectURL=(blob)=>{if(blob instanceof Blob)exported=blob;return "blob:monitor-fixture";};
    URL.revokeObjectURL=()=>{};
    HTMLAnchorElement.prototype.click=function(){filename=this.download;};
    Array.from(initial.querySelectorAll<HTMLButtonElement>("button")).find(button=>button.textContent?.trim()==="エクスポート")!.click();
    const captured=exported as Blob | null;
    if(!captured || await captured.text()!==exportBefore || !/^hypercord-logs-\d+\.txt$/.test(filename)) throw new Error("Export content or filename changed");
    setConnected(false); setUptime(3661);
    await wait(()=>contains("再接続中…") && contains("1h 1m · 42"),"Disconnected and hours fallback");
    setUptime(61);
    await wait(()=>contains("1m 1s · 42"),"Minutes fallback");
    choose("en");
    await wait(()=>contains("Reconnecting…"),"English restored");
    if(panel()!==initial || debug.getAttribute("aria-pressed")!=="true" || JSON.stringify(paths())!==geometry) throw new Error("Monitor state lost");
    setRole("member");
    await wait(()=>!host.querySelector("#settings-panel-monitor") && !host.querySelector("#settings-tab-monitor"),"Member monitor gate");
    return ["monitor-localized-telemetry-and-geometry", "monitor-log-mode-and-export-preserved", "monitor-live-connection-uptime-and-role-gate"];
  } finally {
    root.unmount();host.remove();
    URL.createObjectURL=originalCreateURL;URL.revokeObjectURL=originalRevokeURL;HTMLAnchorElement.prototype.click=originalAnchorClick;
    logger.setMode(oldMode);logger.clear();logger.getEntries().push(...oldEntries);
    if(oldStoredMode===null)localStorage.removeItem("hc_log_level");else localStorage.setItem("hc_log_level",oldStoredMode);
  }
}
