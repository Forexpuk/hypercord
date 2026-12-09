import { describe, expect, it } from "vitest";
import { selectCatalogModules } from "./catalog-projection";
import { createLegacyMonitorAdapter } from "./legacy-monitor-adapter";
import { ModuleRuntimeController } from "./registry";
import type { ClientModuleAdapter, ModuleState } from "./contracts";

function row(id: string, builtin = true): ModuleState {
  return {module_id:id,builtin,enabled:true,status:"active",kind:"hybrid",version:"2.0.0",settings:{},
    manifest:{id,builtin,name:id,kind:"hybrid",version:"2.0.0",api_version:"2.0",
      permissions:[],entrypoints:{client:{slot:"widget",view_type:"builtin"}}}};
}
const ids = (rows: ModuleState[]) => rows.map(m=>m.module_id);
describe("Trusted catalog projection",()=>{
  it("uses generic exact adapter identity and not hardcoded feature names or active status",()=>{
    const hidden = row("builtin.synthetic-navigation");
    const visible = row("builtin.synthetic-ordinary");
    const adapter: ClientModuleAdapter = {id:hidden.module_id,catalogVisibility:"hidden"};
    for (const state of [hidden,{...hidden,enabled:false,status:"disabled" as const},{...hidden,status:"error" as const}]) {
      expect(ids(selectCatalogModules([state,visible],[adapter]))).toEqual([visible.module_id]);
    }
    expect(selectCatalogModules([hidden,visible],[])).toEqual([hidden,visible]);
    expect(selectCatalogModules([hidden,visible],[adapter,{id:adapter.id}])).toEqual([hidden,visible]);
  });
  it("does not accept manifest hints, nonbuiltin rows, mismatched identities or a package self-hide",()=>{
    const external=row("community.synthetic",false);
    Object.assign(external.manifest,{catalogVisibility:"hidden"});
    const builtin=row("builtin.synthetic");
    Object.assign(builtin.manifest,{catalogVisibility:"hidden"});
    const mismatch={...builtin,manifest:{...builtin.manifest,id:"builtin.other"}};
    const wrapped={...builtin,widget_package:{} as NonNullable<ModuleState["widget_package"]>};
    const adapter:ClientModuleAdapter={id:builtin.module_id,catalogVisibility:"hidden"};
    expect(selectCatalogModules([external,builtin],[])).toEqual([external,builtin]);
    expect(selectCatalogModules([external,mismatch,wrapped],[adapter,{id:external.module_id,catalogVisibility:"hidden"}])).toEqual([external,mismatch,wrapped]);
  });
  it("both monitor adapters hide only their own catalog entry without filtering the registry",()=>{
    const legacy=row("builtin.tamagotchi"),canonical=row("builtin.server-monitor"),ordinary=row("builtin.whiteboard");
    const adapters=[createLegacyMonitorAdapter(()=>{}),createLegacyMonitorAdapter(()=>{}, "builtin.server-monitor")];
    expect(selectCatalogModules([legacy,canonical,ordinary],adapters)).toEqual([ordinary]);
    expect(selectCatalogModules([legacy,canonical,ordinary],[adapters[1]])).toEqual([legacy,ordinary]);
  });
  it("projects an independent snapshot, preserving module availability and updating on adapter replacement",async()=>{
    const hidden=row("builtin.synthetic-navigation"),ordinary=row("builtin.synthetic-ordinary");
    let rows=[hidden,ordinary];
    const adapter:ClientModuleAdapter={id:hidden.module_id,catalogVisibility:"hidden",onActivate:()=>{throw Error("synthetic");}};
    const rt=new ModuleRuntimeController(async()=>({modules:rows}),[adapter]);
    try {
      await rt.setToken("fixture");
      expect(ids(rt.getSnapshot().modules)).toEqual([hidden.module_id,ordinary.module_id]);
      expect(ids(rt.getSnapshot().catalogModules)).toEqual([ordinary.module_id]);
      expect(rt.isModuleEnabled(hidden.module_id)).toBe(true);
      rows=[{...hidden,enabled:false,status:"disabled"},ordinary];
      await rt.refreshModules();
      expect(ids(rt.getSnapshot().catalogModules)).toEqual([ordinary.module_id]);
      rt.setAdapters([]);
      expect(ids(rt.getSnapshot().catalogModules)).toEqual([hidden.module_id,ordinary.module_id]);
    } finally {await rt.dispose();}
  });
});
