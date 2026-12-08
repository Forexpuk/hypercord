import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync,writeFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe,it,expect } from "vitest";
import { verifyWidgetPackage } from "./widget-package-verification";
import { validateWidgetInstallManifest } from "./widget-package-installation";

const builder=fileURLToPath(new URL("../../../plugins/packages/tamagotchi/package.mjs",import.meta.url));
const pin=(key:KeyObject)=>
  Buffer.from(key.export({format:"jwk"}).x!,"base64url").toString("hex");
describe("Standalone Tamagotchi package builder",()=>{
  it("builds a deterministic installable signed artifact with a caller-owned ephemeral key",()=>{
    const dir=mkdtempSync(join(tmpdir(),"hc-package-test-"));
    try{
      const keys=generateKeyPairSync("ed25519");
      const keyPath=join(dir,"test.pem");
      writeFileSync(keyPath,keys.privateKey.export({format:"pem",type:"pkcs8"}),{mode:0o600});
      const build=()=>execFileSync(process.execPath,[builder,keyPath],{encoding:"utf8",timeout:10000,maxBuffer:512*1024});
      const raw=build();
      expect(build()).toBe(raw);
      const verified=verifyWidgetPackage(raw,pin(keys.publicKey));
      expect(verified.identity.moduleId).toBe("community.tamagotchi");
      expect(verified.identity.artifactSha256).toBe("22f47ee4915a6b391c6a26af47e4c616c6c1784cdbede1f0a80a14d184ee7473");
      const manifest=JSON.parse(verified.manifest);
      expect(manifest.name).toBe("Тамагочи");
      expect(manifest.permissions).toEqual(["ui:rail","telemetry:read"]);
      expect(()=>validateWidgetInstallManifest(manifest)).not.toThrow();
      expect(()=>verifyWidgetPackage(raw,pin(generateKeyPairSync("ed25519").publicKey))).toThrow();
      expect(raw).not.toContain("PRIVATE KEY");
    }finally{rmSync(dir,{recursive:true,force:true});}
  });
});
