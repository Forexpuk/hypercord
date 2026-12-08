import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { reviewSignedWidget, reviewedWidgetPolicy } from "./SignedWidgetInstaller";
import { validateClientPluginManifest } from "@/modules/validate-manifest";
import type { ModuleManifest, ModuleState } from "@/modules/contracts";
import type { WidgetPackageInstallRequest } from "@/modules/widget-package-installation";

const format = "hypercord.widget-package.prototype/1";
const account = "synthetic-reviewed-account";
const source: ModuleManifest = {id:"community.review-widget", name:"Reviewed widget", version:"1.0.0",
  kind:"client",api_version:"2.0",permissions:["ui:rail"],entrypoints:{client:{slot:"widget",view_type:"declarative"}}};
const keys=generateKeyPairSync("ed25519");
const pin=Buffer.from(keys.publicKey.export({format:"jwk"}).x!,"base64url").toString("hex");
const presentation=JSON.stringify({
  format:"hypercord.widget-presentation.prototype/2",name:"review-widget",size:{width:16,height:16,viewBox:"0 0 16 16"},
  axes:[{id:"status",rules:[{select:"on",any:[[]]}]}],
  frames:[{id:"on",motion:"none",badge:false,nodes:[{tag:"circle",attrs:{cx:"8",cy:"8",r:"4"}}]}],
},null,2)+"\n";
const make=(version:string,fields:Partial<ModuleManifest>={})=>{
  const manifest=JSON.stringify(validateClientPluginManifest({...source,version,...fields}));
  const signature=sign(null,Buffer.from(JSON.stringify([format,manifest,presentation])),keys.privateKey).toString("hex");
  return JSON.stringify({format,manifest,presentation,signature});
};
const raw=make("1.0.0");
const generation="12345678-1234-4234-9234-123456789abc";
const previous:ModuleState={module_id:source.id,version:source.version,manifest:source,
  kind:"client",builtin:false,enabled:false,status:"disabled",install_scope:"local",settings:{},
  installed_by:account,widget_package:{envelope:raw,publicKey:pin,generation}};

describe("Signed installer review",()=>{
  it("binds approval to all reviewed identity fields and account, operation and previous generation",()=>{
    const review=reviewSignedWidget(make("1.0.1"),pin,account,[previous],source.id);
    const policy=reviewedWidgetPolicy(review);
    const request:WidgetPackageInstallRequest={accountId:account,operation:"update",identity:review.verified.identity,
      generation:"another-generation",previousVersion:"1.0.0",previousGeneration:generation};
    for(const bad of [{accountId:"other"}, {operation:"install" as const},
      {previousVersion:"0.9.9"}, {previousGeneration:"another-install"}]){
      expect(policy({...request,...bad})).toBe(false);
    }
    for(const field of Object.keys(request.identity) as (keyof typeof request.identity)[]){
      expect(policy({...request,identity:{...request.identity,[field]:"different"}})).toBe(false);
    }
    expect(policy(request)).toBe(true);
    expect(policy(request)).toBe(false);
    expect(policy({...request,generation:"new-generation"})).toBe(false);
  });
  it("requires a fresh install decision when the same ID appears after preview",()=>{
    const review=reviewSignedWidget(raw,pin,account,[]);
    const policy=reviewedWidgetPolicy(review);
    expect(policy({accountId:account,operation:"update",identity:review.verified.identity,generation,
      previousVersion:"1.0.0",previousGeneration:generation})).toBe(false);
    const request:WidgetPackageInstallRequest={accountId:account,operation:"install",identity:review.verified.identity,generation,
      previousVersion:null,previousGeneration:null};
    expect(policy(request)).toBe(true);
    expect(policy({...request,generation:"reinstalled"})).toBe(false);
  });
  it("rejects foreign key and tampered package before a review exists",()=>{
    expect(()=>reviewSignedWidget(raw,"00".repeat(32),account,[])).toThrow();
    expect(()=>reviewSignedWidget(raw+" ",pin,account,[])).toThrow();
  });
  it("rejects equal/older versions, wrong update target, foreign owner and unsigned collision",()=>{
    for(const pkg of [raw,make("0.9.0")]) expect(()=>reviewSignedWidget(pkg,pin,account,[previous])).toThrow();
    expect(()=>reviewSignedWidget(make("1.0.1"),pin,account,[previous],"community.other")).toThrow();
    expect(()=>reviewSignedWidget(make("1.0.1"),pin,account,[],source.id)).toThrow();
    for(const m of [{...previous,installed_by:"other"},{...previous,widget_package:undefined},
      {...previous,install_scope:"server" as const}]){
      expect(()=>reviewSignedWidget(make("1.0.1"),pin,account,[m])).toThrow();
    }
  });
  it("rejects unsupported signed permissions and prerelease versions",()=>{
    expect(()=>reviewSignedWidget(make("1.0.0",{permissions:["ui:rail","storage:module"]}),pin,account,[])).toThrow();
    expect(()=>reviewSignedWidget(make("1.0.0-rc.1"),pin,account,[])).toThrow();
  });
});
