import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

function visitModules(modules, output) {
  if (!modules || typeof modules[Symbol.iterator] !== "function") return;
  for (const module of modules) {
    if (!module || typeof module !== "object") continue;
    const identifier = typeof module.identifier === "function"
      ? module.identifier()
      : module.identifier;
    if (typeof identifier === "string") output.add(identifier);
    // ConcatenatedModule keeps its constituent modules nested under `modules`.
    visitModules(module.modules, output);
  }
}

function visitCompilation(compilation, output) {
  if (!compilation || typeof compilation !== "object") return;
  // Stats.toJson() applies a display-oriented modulesSpace limit and can omit most of the
  // actual client graph. Read the compilation's full Module set instead.
  visitModules(compilation.modules, output);
  if (Array.isArray(compilation.children)) {
    for (const child of compilation.children) visitCompilation(child, output);
  }
}

function visitStats(stats, output) {
  if (!stats || typeof stats !== "object") return;
  visitCompilation(stats.compilation, output);
  if (Array.isArray(stats.stats)) {
    for (const child of stats.stats) visitStats(child, output);
  }
  if (Array.isArray(stats.children)) {
    for (const child of stats.children) visitStats(child, output);
  }
}

export class ClientModuleInventoryPlugin {
  apply(compiler) {
    compiler.hooks.done.tap("HyperCordClientModuleInventory", (stats) => {
      const identifiers = new Set();
      visitStats(stats, identifiers);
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
