import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe,it,expect,vi } from "vitest";
import { LegacyMonitorButton,createLegacyMonitorAdapter } from "./legacy-monitor-adapter";
import { BUILTIN_MODULE_IDS,type ModuleState,type ModuleWidgetSnapshot } from "./contracts";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";

const snapshot:ModuleWidgetSnapshot={lastMessageAt:0,connected:true,latencyMs:24,loadHigh:false,
  clientVersion:"1.0.0",serverVersion:"1.0.0",ramPercent:42.7};
const LEGACY_RU_LOOKUP = createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN });
const render=(patch:Partial<ModuleWidgetSnapshot>={})=>renderToStaticMarkup(
  <CoreMessageProvider value={LEGACY_RU_LOOKUP}>
    <LegacyMonitorButton snapshot={{...snapshot,...patch}} onOpen={()=>{}}/>
  </CoreMessageProvider>);
describe("Legacy monitor compatibility without compiled pet",()=>{
  it("preserves monitoring tooltip with ping and RAM and uses only fixed navigation artwork",()=>{
    const html=render();
    expect(html).toContain("Ping: 24 ms • RAM 43%");
    expect(html).toContain('data-monitor-state="ok"');
    expect(html).not.toContain("tamagotchi-pet");
    expect(html).not.toContain("M10 13 C10");
    expect(render({ramPercent:NaN})).not.toContain("RAM");
  });
  it("preserves disconnect, load, latency and upgrade indication",()=>{
    expect(render({connected:false})).toContain("Нет связи с сервером");
    expect(render({latencyMs:301,loadHigh:true})).toContain('data-monitor-state="dead"');
    expect(render({latencyMs:300,loadHigh:true})).toContain('data-monitor-state="hot"');
    expect(render({serverVersion:"v1.0.1"})).toContain("Сервер обновлён до v1.0.1");
    expect(render({serverVersion:"v1.0.1"})).toContain('data-monitor-update="true"');
    expect(render({serverVersion:"0.9.9"})).toContain('data-monitor-update="false"');
  });
  it("retains the old registry identity only for the existing monitor navigation",()=>{
    const open=vi.fn();
    const adapter=createLegacyMonitorAdapter(open, BUILTIN_MODULE_IDS.TAMAGOTCHI, LEGACY_RU_LOOKUP);
    const m={module_id:BUILTIN_MODULE_IDS.TAMAGOTCHI} as ModuleState;
    expect(adapter.id).toBe(m.module_id);
    expect(adapter.getContributions!(m,{isAdmin:false})).toEqual({moduleId:m.module_id});
    const result=adapter.getContributions!(m,{isAdmin:false,widgetSnapshot:snapshot});
    expect(result.widgets).toHaveLength(1);
    expect(result.rail).toBeUndefined();expect(result.spotlight).toBeUndefined();
    expect(result.widgets![0].mobile).toEqual({label:"Монитор",icon:"activity"});
    result.widgets![0].onOpen();
    expect(open).toHaveBeenCalledTimes(1);
  });
  it("renders default mobile contributions in the active locale without recreating either adapter",()=>{
    const catalogs = {ru: LEGACY_RUSSIAN, ja: {"monitor.button.mobileLabel": "モニター"}};
    for (const id of [BUILTIN_MODULE_IDS.TAMAGOTCHI, BUILTIN_MODULE_IDS.SERVER_MONITOR]) {
      const adapter = createLegacyMonitorAdapter(vi.fn(), id);
      const m = {module_id: id} as ModuleState;
      const mobile = adapter.getContributions!(m, {isAdmin: false, widgetSnapshot: snapshot}).widgets![0].mobile!;
      const renderLabel = (locale: string) => renderToStaticMarkup(
        <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}><span>{mobile.label}</span></CoreMessageProvider>,
      );
      expect(renderLabel("en")).toBe("<span>Monitor</span>");
      expect(renderLabel("ja")).toBe("<span>モニター</span>");
      expect(renderLabel("ru")).toBe("<span>Монитор</span>");
      expect(renderLabel("fr")).toBe("<span>Monitor</span>");
    }
  });
  it("renders localized English and partial Japanese labels when provided via CoreMessageProvider",()=>{
    const enHtml=renderToStaticMarkup(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <LegacyMonitorButton snapshot={{...snapshot,serverVersion:"v1.0.1"}} compact={false} onOpen={()=>{}}/>
      </CoreMessageProvider>,
    );
    expect(enHtml).toContain("Server monitoring");
    expect(enHtml).toContain("Server updated to v1.0.1 (you have v1.0.0)");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const adapter=createLegacyMonitorAdapter(()=>{},BUILTIN_MODULE_IDS.SERVER_MONITOR,createCoreMessageLookup("en"));
    const m={module_id:BUILTIN_MODULE_IDS.SERVER_MONITOR} as ModuleState;
    expect(adapter.getContributions!(m,{isAdmin:false,widgetSnapshot:snapshot}).widgets![0].mobile).toEqual({
      label:"Monitor",
      icon:"activity",
    });
  });
});
