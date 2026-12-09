import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ServerMonitorModal } from "../../src/components/ServerMonitorModal";
import { AudioStreamTile, VideoTile } from "../../src/components/call/MediaTiles";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "../../src/lib/localization/core-messages";

export async function runMonitorMediaLocalizationFlow(): Promise<string[]> {
  const host = document.createElement("section"); document.body.appendChild(host);
  const root = createRoot(host);
  const canvas = document.createElement("canvas"); canvas.width = 32; canvas.height = 24;
  const ctx = canvas.getContext("2d")!; ctx.fillRect(0, 0, 32, 24);
  const stream = canvas.captureStream(10);
  const audioStream = new MediaStream();
  const label = "Peer {name} 日本語", stats = "60 FPS · 18 ms";
  const metrics = {version:"2.3.1", uptime_sec:7200, goroutines:40, num_cpu:4, alloc_mb:32.1, sys_mb:80.4, ram_available:true, ram_used_mb:2560, ram_total_mb:4096, ram_percent:62.5, ws_clients:4, db_messages:512, load_high:false, sfu_peers:3, ssh_failed_since_boot:4, ssh_failed_total:99, ssh_log_available:false};
  const history = [{ts:1,pingMs:40,available:100,packetLossPct:0.5},{ts:2,pingMs:0,available:0,packetLossPct:5},{ts:3,pingMs:60,available:100,packetLossPct:1.5}];
  const catalogs = {ru:LEGACY_RUSSIAN,ja:{"monitor.modal.title":"サーバー監視","monitor.modal.close":"閉じる","monitor.modal.versionUpdated":"v{version} に更新","monitor.modal.availability":"{percent}% の接続可用性","mediaTile.fullscreen":"全画面","workspace.nav.soundOff":"ミュート"}};
  let choose:(locale:string)=>void = ()=>{}; let updateConnected:(connected:boolean)=>void = ()=>{};let updateOpen:(open:boolean)=>void=()=>{};let closeCount=0,fullscreenCount=0;
  function Fixture(){
    const [locale,setLocale]=useState("en");choose=setLocale;
    const [connected,setConnected]=useState(true);updateConnected=setConnected;
    const [open,setOpen]=useState(true);updateOpen=setOpen;
    return <CoreMessageProvider value={createCoreMessageLookup(locale,catalogs)}>
      <ServerMonitorModal locale={locale} isOpen={open} onClose={()=>{closeCount++;setOpen(false);}} wsConnected={connected} pingMs={60} packetLossPct={1.5} serverMetrics={metrics} clientVersion="2.3.0" telemetryHistory={history} formatDuration={()=>"02:00:00"}/>
      <VideoTile stream={stream} mirror={false} muted label={label} statsText={stats} onFullscreen={()=>{fullscreenCount++;}}/>
      <AudioStreamTile stream={audioStream} muted label={label}/>
    </CoreMessageProvider>;
  }
  const wait=async(test:()=>boolean,message:string)=>{const end=performance.now()+5000;while(performance.now()<end){if(test())return;await new Promise<void>(r=>requestAnimationFrame(()=>r()));}throw new Error(message);};
  const el=<T extends HTMLElement=HTMLElement>(s:string)=>host.querySelector<T>(s)!;
  const monitor=()=>el('[data-testid="server-monitor-modal"]');const video=()=>el<HTMLVideoElement>('video');const audio=()=>el<HTMLAudioElement>('audio');
  const full=()=>host.querySelector<HTMLButtonElement>('video')?.parentElement?.querySelector<HTMLButtonElement>('button')!;
  const close=()=>monitor().querySelector<HTMLButtonElement>('button[aria-label]')!;
  const chart=()=>el('[data-testid="chart-ping"]');const ram=()=>el('[data-testid="monitor-ram-usage"]');
  const title=()=>monitor().querySelector('h3')!.textContent;
  try {
    root.render(<Fixture/>);await wait(()=>!!monitor()&&!!video()?.srcObject&&!!audio()?.srcObject,"Monitor/media fixture mount");
    if(title()!=="Server and connection monitor"||full().title!=="Full screen"||close().getAttribute("aria-label")!=="Close monitor")throw new Error("English monitor/media presentation missing");
    if(!chart().textContent?.includes("50ms")||!ram().textContent?.includes("2.50 GiB / 4.00 GiB (62.5%)")||!monitor().textContent?.includes("SFU 3 participants")||!monitor().textContent?.includes("4 / 99"))throw new Error("Monitor numeric presentation changed");
    const oldMonitor=monitor(),oldChart=chart(),oldRam=ram(),oldVideo=video(),oldAudio=audio(),oldFull=full(),oldClose=close();
    const geometry=Array.from(chart().querySelectorAll('path')).map(x=>x.getAttribute('d')).join('|');
    oldClose.focus();choose("ja");await wait(()=>title()==="Server and connection monitor"&&full().title==="全画面","Japanese media labels and owner-local English monitor fallback");
    if(monitor()!==oldMonitor||chart()!==oldChart||ram()!==oldRam||close()!==oldClose||document.activeElement!==oldClose||video()!==oldVideo||audio()!==oldAudio||full()!==oldFull||video().srcObject!==stream||audio().srcObject!==audioStream||!audio().muted)throw new Error("Locale replaced media or monitor state");
    if(oldClose.getAttribute("aria-label")!=="Close monitor"||Array.from(chart().querySelectorAll('path')).map(x=>x.getAttribute('d')).join('|')!==geometry||!el('[data-testid="chart-availability"]').textContent?.includes("Connection availability (66.7%)")||!monitor().textContent?.includes("Server updated to v2.3.1")||!host.textContent?.includes(label)||!host.textContent?.includes(stats)||!el('[data-testid="audio-stream-tile"]').textContent?.includes("ミュート"))throw new Error("Locale changed literal values or chart geometry");
    updateConnected(false);await wait(()=>monitor().textContent?.includes("Disconnected")===true,"Disconnected fallback");
    choose("ru");await wait(()=>title()==="Мониторинг сервера и связи"&&full().title==="На весь экран","Russian compatibility");
    if(!ram().textContent?.includes("2.50 ГБ / 4.00 ГБ (62.5%)")||!monitor().textContent?.includes("SFU 3 уч.")||!monitor().textContent?.includes("Обрыв"))throw new Error("Russian monitor presentation changed");
    oldClose.click();await wait(()=>!monitor(),"Monitor close");if(closeCount!==1)throw new Error("Monitor close callback changed");
    oldFull.click();if(fullscreenCount!==1)throw new Error("Fullscreen callback changed");
    updateOpen(true);await wait(()=>!!monitor(),"Monitor reopened");choose("en");await wait(()=>title()==="Server and connection monitor","English restored");
    return ["monitor-modal-localization-preserves-telemetry-and-actions","media-tile-localization-preserves-stream-and-controls"];
  }finally{root.unmount();stream.getTracks().forEach(track=>track.stop());host.remove();}
}
