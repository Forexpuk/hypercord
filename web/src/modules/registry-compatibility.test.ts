import {afterEach, describe, expect, it, vi} from "vitest";
import {createRegistryCompatibility, DEFAULT_REGISTRY_COMPATIBILITY} from "./registry-compatibility";
import {ModuleRuntimeController, moduleStoragePrefix} from "./registry";
import type {ModuleState} from "./contracts";

const old="builtin.synthetic-old", current="builtin.synthetic-new", unrelated="community.other";
const pref="hc_client_disabled_modules_v1";
function row(id:string, builtin=true):ModuleState {
  return {module_id:id,builtin,kind:"hybrid",enabled:true,status:"active",version:"1.0.0",settings:{},
    manifest:{id,builtin,name:id,version:"1.0.0",kind:"hybrid",api_version:"2.0",
      permissions:[],entrypoints:{client:{slot:"widget",view_type:"builtin"}}}};
}
function storage(raw:string) {
  const values=new Map([[pref,raw]]);
  vi.stubGlobal("window",{localStorage:{
    getItem:(key:string)=>values.get(key)??null,
    setItem:(key:string,value:string)=>values.set(key,value),
  }});
  return values;
}
afterEach(()=>vi.unstubAllGlobals());

describe("Trusted registry identity compatibility",()=>{
  it("uses only the explicitly composed generic discovery and UI preference group",async()=>{
    const raw=JSON.stringify([old,unrelated]), values=storage(raw);
    const policy=createRegistryCompatibility([{ids:[old,current],kind:"hybrid"}],{identity:"current"});
    let rows=[row(current),row(unrelated,false)];
    const fetch=vi.fn(async()=>({modules:rows}));
    const rt=new ModuleRuntimeController(fetch,[],policy);
    try {
      await rt.setToken("fixture");
      expect(fetch).toHaveBeenCalledWith("/api/modules?identity=current",undefined,"fixture");
      expect(rt.getSnapshot().modules.map(m=>m.module_id)).toEqual([current,unrelated]);
      expect(rt.getSnapshot().localDisabledIds).toEqual([old,current,unrelated]);
      expect(rt.isModuleEnabled(current)).toBe(false);
      expect(values.get(pref)).toBe(raw);
      rt.setModuleLocallyDisabled(current,false);
      expect(rt.isModuleEnabled(current)).toBe(true);
      expect(rt.isModuleEnabled(old)).toBe(false);
      expect(rt.getScopedAPI(old).hasPermission("ui:rail")).toBe(false);
      expect(moduleStoragePrefix(old)).not.toBe(moduleStoragePrefix(current));
      rt.setModuleLocallyDisabled(current,true);
      expect(JSON.parse(values.get(pref)!)).toEqual([unrelated,old]);
      rows=[row(old),row(unrelated,false)];
      await rt.refreshModules();
      expect(rt.isModuleEnabled(old)).toBe(false);
      rt.setModuleLocallyDisabled(old,false);
      expect(rt.isModuleEnabled(old)).toBe(true);
    } finally {await rt.dispose();}
  });
  it("default Runtime has no feature-specific path or preference aliases",async()=>{
    const raw=JSON.stringify([old]),values=storage(raw);
    const fetch=vi.fn(async()=>({modules:[row(current)]}));
    const rt=new ModuleRuntimeController(fetch);
    try {
      await rt.setToken("fixture");
      expect(fetch).toHaveBeenCalledWith("/api/modules",undefined,"fixture");
      expect(rt.getSnapshot().localDisabledIds).toEqual([old]);
      expect(rt.isModuleEnabled(current)).toBe(true);
      expect(values.get(pref)).toBe(raw);
    } finally {await rt.dispose();}
    expect(DEFAULT_REGISTRY_COMPATIBILITY.preferenceId("builtin.server-monitor")).toBe("builtin.server-monitor");
  });
  it("rejects malformed or overlapping groups at trusted composition time",()=>{
    for(const ids of [[old],[old,old],[old,unrelated]]) {
      expect(()=>createRegistryCompatibility([{ids,kind:"hybrid"}])).toThrow();
    }
    expect(()=>createRegistryCompatibility([{ids:[old,current],kind:"hybrid"},{ids:[current,"builtin.third"],kind:"hybrid"}])).toThrow();
  });
  it("copies trusted configuration and excludes only ambiguous or inconsistent groups",()=>{
    const ids=[old,current], q={identity:"current"};
    const policy=createRegistryCompatibility([{ids,kind:"hybrid"}],q);
    ids[0]="builtin.replaced";q.identity="other";
    expect(policy.discoveryPath).toBe("/api/modules?identity=current");
    expect(policy.preferenceId(current)).toBe(old);
    expect(Object.isFrozen(policy.expandPreferenceId(current))).toBe(true);
    const rest=row(unrelated,false);
    for(const bad of [
      [row(old),row(current)],[row(current),row(current)],[row(current,false)],
      [{...row(current),kind:"server" as const}],[{...row(current),manifest:row(old).manifest}],
      [{...row(current),manifest:{...row(current).manifest,builtin:false}}],
      [{...row(current),widget_package:{} as NonNullable<ModuleState["widget_package"]>}],
    ]) expect(policy.filterServerModules([...bad,rest])).toEqual([rest]);
    const good=row(current);
    expect(policy.filterServerModules([good,rest])).toEqual([good,rest]);
    expect(policy.filterServerModules([rest])).toEqual([rest]);
  });
});
