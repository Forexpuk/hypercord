import React from "react";
import { BUILTIN_MODULE_IDS, type ClientModuleAdapter, type ModuleWidgetSnapshot } from "./contracts";
import { normalizeVersionStr, isServerVersionNewer } from "@/module-sdk/version-display";

// Compatibility navigation only. No pet artwork, package loader or new
// telemetry authority. Each adapter is bound to the exact discovered owner.
// Installed signed packages use the generic Runtime.
export function LegacyMonitorButton({snapshot,onOpen,compact=true,moduleId}:{
  snapshot:ModuleWidgetSnapshot;onOpen:()=>void;compact?:boolean;moduleId?:string;
}) {
  const client=normalizeVersionStr(snapshot.clientVersion),server=normalizeVersionStr(snapshot.serverVersion);
  const update=isServerVersionNewer(server,client);
  const ram=typeof snapshot.ramPercent==="number"&&Number.isFinite(snapshot.ramPercent)
    ? " • RAM "+snapshot.ramPercent.toFixed(0)+"%" : "";
  const title=update
    ? `Сервер обновлён до v${server} (у вас v${client}). Нажмите, чтобы открыть мониторинг и обновить клиент`
    : snapshot.connected
      ? `Мониторинг сервера (Ping: ${snapshot.latencyMs} ms${ram})`
      : "Нет связи с сервером (нажмите для мониторинга)";
  const state=!snapshot.connected||snapshot.latencyMs>300?"dead":snapshot.loadHigh?"hot":"ok";
  return <button type="button" className={compact?"icon legacy-monitor-button":"legacy-monitor-button flex w-full items-center gap-2 rounded-xl border border-zinc-700 px-3 py-2"}
    data-testid="legacy-monitor-button" data-monitor-owner={moduleId} data-monitor-state={state} data-monitor-update={String(update)}
    aria-label="Мониторинг сервера" title={title} onClick={onOpen}>
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor">
      <path d="M3 12h4l2.5-7 5 14 2.5-7H21"/>
    </svg>
    {!compact&&<span>Мониторинг сервера</span>}
    {update&&<span className="legacy-monitor-update" aria-hidden="true"/>}
  </button>;
}

export function createLegacyMonitorAdapter(openMonitor:()=>void,
  id:typeof BUILTIN_MODULE_IDS.TAMAGOTCHI|typeof BUILTIN_MODULE_IDS.SERVER_MONITOR=BUILTIN_MODULE_IDS.TAMAGOTCHI):ClientModuleAdapter {
  return {
    id,
    catalogVisibility: "hidden",
    getContributions(state,ctx){
      const snapshot=ctx.widgetSnapshot;
      if(!snapshot)return {moduleId:state.module_id};
      return {
        moduleId:state.module_id,
        widgets:[{
          id:"monitor",moduleId:state.module_id,slot:"rail-footer",
          onOpen:openMonitor,mobile:{label:"Монитор",icon:"activity"},
          render:onOpen=><LegacyMonitorButton snapshot={snapshot} onOpen={onOpen} moduleId={state.module_id}/>,
        }],
      };
    },
  };
}
