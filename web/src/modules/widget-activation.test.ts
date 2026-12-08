import { generateKeyPairSync, sign, webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ModuleRuntimeController } from "./registry";
import type { ModuleManifest, ModuleState } from "./contracts";
import { validateClientPluginManifest } from "./validate-manifest";
import type { PresentationFacts, PresentationFactName } from "./widget-presentation";
import type {WidgetPackageInstallPolicy} from "./widget-package-installation";
import {reviewWidgetActivation, type WidgetActivationHost} from "./widget-activation";
import {MAX_WIDGET_APPROVAL_MS} from "./widget-presentation-session";

const format = "hypercord.widget-package.prototype/1";
const id = "community.signed-activation";
const account = "synthetic-signed-activation-account";
const source: ModuleManifest = {id, name:"Signed widget",version:"1.0.0",kind:"client",api_version:"2.0",
  permissions:["ui:rail","telemetry:read"],entrypoints:{client:{slot:"widget",view_type:"declarative"}}};
const manifest = JSON.stringify(validateClientPluginManifest(source));
const artifact = execFileSync(process.execPath,[fileURLToPath(new URL("../../../plugins/packages/tamagotchi/build.mjs",import.meta.url)),"--renderable"],{encoding:"utf8"});
const keys = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const publicHex = (key: typeof keys.publicKey) => {
  const jwk=key.export({format:"jwk"});
  return Buffer.from(jwk.x!,"base64url").toString("hex");
};
const pin=publicHex(keys.publicKey);
// Independent Node/OpenSSL signing reference, not the browser verifier.
function signed(m=manifest,p=artifact,key=keys.privateKey,domain=format) {
  return JSON.stringify({format,manifest:m,presentation:p,
    signature:sign(null,Buffer.from(JSON.stringify([domain,m,p])),key).toString("hex")});
}
const raw=signed();
const facts:PresentationFacts={connected:true,latencyMs:20,idleSeconds:0,loadHigh:false,hasServerVersion:true,updateAvailable:false};
const required:PresentationFactName[]=["connected","hasServerVersion","idleSeconds","latencyMs","loadHigh","updateAvailable"];

const key = "hc_local_client_plugins_v1:" + account;
let values: Map<string,string>;
beforeEach(()=>{
  values=new Map();
  const storage={get length(){return values.size;},key:(i:number)=>Array.from(values.keys())[i]??null,
    getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>{
      values.set(k,v);
    },removeItem:(k:string)=>{values.delete(k);}};
  vi.stubGlobal("window",{localStorage:storage});
  vi.stubGlobal("localStorage",storage);
  vi.stubGlobal("crypto",webcrypto);
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
async function controller(user=account, server:ModuleState[]=[]){
  const ctrl=new ModuleRuntimeController(async()=>({modules:server}));
  ctrl.setUserId(user); await ctrl.setToken("fixture-session"); return ctrl;
}
const revised=(version:string,fields:Partial<ModuleManifest>={})=>
  signed(JSON.stringify(validateClientPluginManifest({...source,version,...fields})));
const row=(ctrl:ModuleRuntimeController)=>ctrl.getSnapshot().modules.find(m=>m.module_id===id);
const install=(ctrl:ModuleRuntimeController,pkg=raw,publicKey=pin,policy:WidgetPackageInstallPolicy=()=>true)=>
  ctrl.installSignedWidgetPackage(pkg,publicKey,policy);
function hostFixture(){
  let allowed=true;
  const listeners=new Set<()=>void>();
  const openOwnModule=vi.fn<WidgetActivationHost["openOwnModule"]>();
  const host:WidgetActivationHost={isAllowed:()=>allowed,subscribe(fn){listeners.add(fn);return()=>{listeners.delete(fn);};},openOwnModule};
  return {host,listeners,openOwnModule,revoke(){allowed=false;for(const listener of [...listeners])listener();},
    restore(){allowed=true;}};
}
const projected=(ctrl:ModuleRuntimeController)=>ctrl.resolveContributions({isAdmin:false}).find(c=>c.managedWidget)?.managedWidget;
describe("Trusted installed widget activation",()=>{
  it("uses explicit generation-bound consent, keeps own-module action separate, and removes projection on revoke",async()=>{
    const ctrl=await controller();const h=hostFixture();
    try{
      const m=await install(ctrl);
      const review=reviewWidgetActivation(m,pin,account);
      expect(review.facts).toEqual(required);
      expect(projected(ctrl)).toBeUndefined();
      await ctrl.activateInstalledWidget({...review,allowOpen:false},h.host);
      const first=projected(ctrl)!;
      expect(row(ctrl)?.enabled).toBe(true);
      expect(Object.isFrozen(first.session)).toBe(true);
      expect(Object.keys(first.session).sort()).toEqual(["canOpen","canSelect","getSnapshot","identity","open","select","subscribe"]);
      expect(first.session.select(facts)?.frame.id).toBe("normal:white");
      expect(first.session.open()).toBe(false);
      expect(h.openOwnModule).not.toHaveBeenCalled();
      ctrl.revokeInstalledWidget(id);
      expect(first.session.select(facts)).toBeNull();
      expect(projected(ctrl)).toBeUndefined();
      expect(h.listeners.size).toBe(0);
      await ctrl.activateInstalledWidget({...review,allowOpen:true},h.host);
      const second=projected(ctrl)!;
      expect(second.session.identity.bindingId).not.toBe(first.session.identity.bindingId);
      expect(second.session.open()).toBe(true);
      expect(h.openOwnModule).toHaveBeenCalledWith(expect.objectContaining({module_id:id}),second.session.identity.bindingId);
      h.revoke();
      expect(second.session.open()).toBe(false);
      expect(projected(ctrl)).toBeUndefined();
      h.restore();
      expect(projected(ctrl)).toBeUndefined();
      expect(h.listeners.size).toBe(0);
    }finally{await ctrl.dispose();}
  });
  it("denies mismatched key, facts, account, generation or digest before enabling",async()=>{
    const ctrl=await controller();const h=hostFixture();
    try{
      const m=await install(ctrl);
      expect(()=>reviewWidgetActivation(m,publicHex(other.publicKey),account)).toThrow();
      const review=reviewWidgetActivation(m,pin,account);
      const before=values.get(key);
      const consent={...review,allowOpen:false};
      for(const invalid of [{...consent,accountId:"other"}, {...consent,generation:"wrong"},
        {...consent,facts:[]}, {...consent,identity:{...consent.identity,packageSha256:"wrong"}}]){
        await expect(ctrl.activateInstalledWidget(invalid,h.host)).rejects.toThrow();
        expect(values.get(key)).toBe(before);
        expect(projected(ctrl)).toBeUndefined();
      }
      h.revoke();
      await expect(ctrl.activateInstalledWidget(consent,h.host)).rejects.toThrow();
      expect(values.get(key)).toBe(before);
    }finally{await ctrl.dispose();}
  });
  it("retires expired sessions automatically and requires a fresh explicit activation",async()=>{
    const ctrl=await controller();const h=hostFixture();
    try{
      const m=await install(ctrl);const review=reviewWidgetActivation(m,pin,account);
      vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
      await ctrl.activateInstalledWidget({...review,allowOpen:true},h.host);
      const p=projected(ctrl)!;
      const notify=vi.fn();const unsub=ctrl.subscribe(notify);
      vi.advanceTimersByTime(MAX_WIDGET_APPROVAL_MS-1);
      expect(p.session.canSelect()).toBe(true);expect(p.session.canOpen()).toBe(true);
      vi.advanceTimersByTime(1);
      expect(projected(ctrl)).toBeUndefined();
      expect(p.session.open()).toBe(false);
      expect(h.listeners.size).toBe(0);
      expect(notify).toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      unsub();
      await ctrl.activateInstalledWidget({...review,allowOpen:false},h.host);
      expect(projected(ctrl)?.session.canOpen()).toBe(false);
    }finally{await ctrl.dispose();}
  });
  it("retires on disable, update, user switch and removal; old review cannot activate replacement",async()=>{
    const ctrl=await controller();const h=hostFixture();
    try{
      const m=await install(ctrl);const consent={...reviewWidgetActivation(m,pin,account),allowOpen:true};
      await ctrl.activateInstalledWidget(consent,h.host);
      const first=projected(ctrl)!;
      ctrl.setModuleLocallyDisabled(id,true);
      expect(first.session.open()).toBe(false);expect(projected(ctrl)).toBeUndefined();
      await expect(ctrl.activateInstalledWidget(consent,h.host)).rejects.toThrow();
      ctrl.setModuleLocallyDisabled(id,false);
      expect(projected(ctrl)).toBeUndefined();
      await ctrl.activateInstalledWidget(consent,h.host);
      const second=projected(ctrl)!;
      const next=await install(ctrl,revised("1.0.1"));
      expect(second.session.open()).toBe(false);expect(projected(ctrl)).toBeUndefined();
      await expect(ctrl.activateInstalledWidget(consent,h.host)).rejects.toThrow();
      const current={...reviewWidgetActivation(next,pin,account),allowOpen:true};
      await ctrl.activateInstalledWidget(current,h.host);
      const third=projected(ctrl)!;
      ctrl.setUserId("other-synthetic-account");
      expect(third.session.open()).toBe(false);expect(projected(ctrl)).toBeUndefined();
      ctrl.setUserId(account);
      await ctrl.activateInstalledWidget(current,h.host);
      const fourth=projected(ctrl)!;
      await ctrl.uninstallModule(id);
      expect(fourth.session.open()).toBe(false);expect(projected(ctrl)).toBeUndefined();
      expect(h.listeners.size).toBe(0);
    }finally{await ctrl.dispose();}
  });
  it("explicit revocation cancels a pending activation before its hash completes",async()=>{
    const ctrl=await controller();const h=hostFixture();
    try{
      const m=await install(ctrl);const consent={...reviewWidgetActivation(m,pin,account),allowOpen:true};
      let finish!: (value:ArrayBuffer)=>void, started!:()=>void;
      const entered=new Promise<void>(r=>{started=r;});
      const hash=new Promise<ArrayBuffer>(r=>{finish=r;});
      vi.stubGlobal("crypto",{...webcrypto,randomUUID:()=>webcrypto.randomUUID(),subtle:{digest:()=>{started();return hash;}}});
      const pending=ctrl.activateInstalledWidget(consent,h.host);
      const rejected=expect(pending).rejects.toThrow();
      await entered;
      ctrl.revokeInstalledWidget(id);
      const real=await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode(artifact));
      finish(real);
      await rejected;
      expect(projected(ctrl)).toBeUndefined();expect(h.listeners.size).toBe(0);
    }finally{await ctrl.dispose();}
  });
  it("denies simultaneous activation and host revocation during asynchronous hashing",async()=>{
    const ctrl=await controller();const h=hostFixture();
    try{
      const m=await install(ctrl);const consent={...reviewWidgetActivation(m,pin,account),allowOpen:true};
      let finish!: (value:ArrayBuffer)=>void, started!:()=>void;
      const entered=new Promise<void>(r=>{started=r;});
      const hash=new Promise<ArrayBuffer>(r=>{finish=r;});
      vi.stubGlobal("crypto",{...webcrypto,randomUUID:()=>webcrypto.randomUUID(),subtle:{digest:()=>{started();return hash;}}});
      const pending=ctrl.activateInstalledWidget(consent,h.host);
      const rejected=expect(pending).rejects.toThrow();
      await entered;
      await expect(ctrl.activateInstalledWidget(consent,h.host)).rejects.toThrow();
      h.revoke();
      const real=await webcrypto.subtle.digest("SHA-256",new TextEncoder().encode(artifact));
      finish(real);
      await rejected;
      expect(projected(ctrl)).toBeUndefined();expect(h.listeners.size).toBe(0);
      expect(h.openOwnModule).not.toHaveBeenCalled();
    }finally{await ctrl.dispose();}
  });
});
