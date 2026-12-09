import {afterEach, describe, expect, it, vi} from "vitest";
import type {ModuleState} from "./contracts";
import {ModuleRuntimeController} from "./registry";
import {monitorRegistryCompatibility} from "@/composition/monitor-compatibility";

const legacy="builtin.tamagotchi", canonical="builtin.server-monitor";
const preference="hc_client_disabled_modules_v1";
function row(id:string):ModuleState {
  return {module_id:id,builtin:true,enabled:true,status:"active",kind:"hybrid",version:"2.0.0",settings:{},
    manifest:{id,builtin:true,kind:"hybrid",name:"Synthetic monitor",version:"2.0.0",api_version:"2.0",
      permissions:["ui:rail","telemetry:read"],entrypoints:{client:{slot:"widget",view_type:"builtin"}}}};
}
function storage(raw:string) {
  const values=new Map([[preference,raw]]);
  vi.stubGlobal("window",{localStorage:{
    getItem:(key:string)=>values.get(key)??null,
    setItem:(key:string,value:string)=>values.set(key,value),
  }});
  return values;
}
afterEach(()=>vi.unstubAllGlobals());

describe("Canonical monitor discovery and stable UI preference",()=>{
  it("requests canonical discovery but accepts a legacy-only response",async()=>{
    const fetch=vi.fn(async()=>({modules:[row(legacy)]}));
    const runtime=new ModuleRuntimeController(fetch, [], monitorRegistryCompatibility);
    try {
      await runtime.setToken("fixture");
      expect(fetch).toHaveBeenCalledWith("/api/modules?monitor_identity=canonical",undefined,"fixture");
      expect(runtime.isModuleEnabled(legacy)).toBe(true);
      expect(runtime.isModuleEnabled(canonical)).toBe(false);
    } finally {await runtime.dispose();}
  });
  it("retains a legacy local-disable preference during transition and rollback",async()=>{
    const raw=JSON.stringify([legacy,"community.unrelated"]);
    const stored=storage(raw);
    let modules=[row(canonical)];
    const runtime=new ModuleRuntimeController(async()=>({modules}), [], monitorRegistryCompatibility);
    try {
      await runtime.setToken("fixture");
      expect(runtime.isModuleEnabled(canonical)).toBe(false);
      expect(runtime.getSnapshot().localDisabledIds).toContain(canonical);
      expect(stored.get(preference)).toBe(raw);
      runtime.setModuleLocallyDisabled(canonical,false);
      expect(runtime.isModuleEnabled(canonical)).toBe(true);
      expect(JSON.parse(stored.get(preference)!)).toEqual(["community.unrelated"]);
      runtime.setModuleLocallyDisabled(canonical,true);
      expect(JSON.parse(stored.get(preference)!)).toEqual(["community.unrelated",legacy]);
      modules=[row(legacy)];
      await runtime.refreshModules();
      expect(runtime.isModuleEnabled(legacy)).toBe(false);
      runtime.setModuleLocallyDisabled(legacy,false);
      expect(runtime.isModuleEnabled(legacy)).toBe(true);
    } finally {await runtime.dispose();}
  });
  it("accepts a previously stored canonical preference without silently rewriting the document",async()=>{
    const raw=JSON.stringify([canonical,"community.unrelated"]);
    const stored=storage(raw);
    const runtime=new ModuleRuntimeController(async()=>({modules:[row(legacy)]}), [], monitorRegistryCompatibility);
    try {
      await runtime.setToken("fixture");
      expect(runtime.isModuleEnabled(legacy)).toBe(false);
      expect(stored.get(preference)).toBe(raw);
    } finally {await runtime.dispose();}
  });
  it.each([
    [row(legacy),row(canonical)],
    [row(canonical),row(canonical)],
    [{...row(canonical),builtin:false}],
    [{...row(canonical),manifest:row(legacy).manifest}],
  ].map(rows=>({rows})))("excludes ambiguous or inconsistent reserved monitor rows without removing unrelated modules",async({rows:bad})=>{
    const unrelated=row("builtin.whiteboard");
    const runtime=new ModuleRuntimeController(async()=>({modules:[...bad,unrelated]}), [], monitorRegistryCompatibility);
    try {
      await runtime.setToken("fixture");
      expect(runtime.getSnapshot().modules.map(m=>m.module_id)).toEqual([unrelated.module_id]);
      expect(runtime.isModuleEnabled(legacy)).toBe(false);
      expect(runtime.isModuleEnabled(canonical)).toBe(false);
      expect(runtime.isModuleEnabled(unrelated.module_id)).toBe(true);
    } finally {await runtime.dispose();}
  });
});
