import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

function visitModules(modules, output) {
  if (!Array.isArray(modules)) return;
  for (const item of modules) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.identifier === "string") output.add(item.identifier);
    visitModules(item.modules, output);
  }
}

function visitStats(stats, output) {
  if (!stats || typeof stats !== "object") return;
  visitModules(stats.modules, output);
  if (Array.isArray(stats.children)) {
    for (const child of stats.children) visitStats(child, output);
  }
}

export class ClientModuleInventoryPlugin {
  apply(compiler) {
    compiler.hooks.done.tap("HyperCordClientModuleInventory", (stats) => {
      const json = stats.toJson({ all: false, modules: true, nestedModules: true, children: true });
      const identifiers = new Set();
      visitStats(json, identifiers);
      const output = resolve(process.cwd(), process.env.HYPERCORD_WEB_CLIENT_MODULES ?? ".next/hypercord-client-modules.json");
      mkdirSync(dirname(output), { recursive: true });
      const temporary = output + ".tmp";
      writeFileSync(temporary, JSON.stringify({
        schemaVersion: 1,
        compilation: "webpack-client",
        moduleIdentifiers: [...identifiers].sort(),
      }, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
      renameSync(temporary, output);
    });
  }
}
