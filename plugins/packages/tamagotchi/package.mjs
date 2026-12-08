// Experimental offline package builder. Uses only Node and the data-only
// signing helper from the SDK, never Core or an embedded trust key.
import { execFileSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { signWidgetPackage } from "../../sdk/sign-widget-package.mjs";

export function buildSignedTamagotchiPackage(privateKey) {
  const manifest=JSON.stringify({
    id:"community.tamagotchi",name:"Тамагочи",version:"1.0.0",
    description:"Декларативный питомец с состоянием связи, нагрузки, простоя и обновления.",
    kind:"client",builtin:false,api_version:"2.0",icon:"activity",category:"custom",
    permissions:["ui:rail","telemetry:read"],
    entrypoints:{client:{slot:"widget",view_type:"declarative",title:"Тамагочи"}},
  });
  const drawing=execFileSync(process.execPath,[fileURLToPath(new URL("./build.mjs",import.meta.url)),"--renderable"],
    {encoding:"utf8",timeout:10000,maxBuffer:128*1024});
  return signWidgetPackage(manifest,drawing,privateKey);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==3)throw new Error("Usage: node package.mjs <Ed25519-private-key.pem>");
  // Never emit or copy private-key bytes. The caller owns the key lifecycle.
  process.stdout.write(buildSignedTamagotchiPackage(createPrivateKey(readFileSync(process.argv[2]))));
}
