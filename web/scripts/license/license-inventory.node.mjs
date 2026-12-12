import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ClientModuleInventoryPlugin } from "./client-module-inventory-plugin.mjs";
import { collect } from "./collect.mjs";

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "hypercord-license-"));
  mkdirSync(path.join(root, "node_modules"));
  const lock = { lockfileVersion: 3, packages: {
    "node_modules/@scope/crypto": { version: "2.0.0", license: "MIT", integrity: "sha512-test" },
    "node_modules/next": { version: "16.4.6", license: "MIT" },
    "node_modules/next/node_modules/postcss": { version: "8.5.23", license: "MIT" },
  }};
  for (const [key, pkg] of Object.entries(lock.packages)) {
    const dir = path.join(root, key);
    mkdirSync(dir, { recursive: true });
    const name = key.includes("@scope/") ? "@scope/crypto" : key.endsWith("/postcss") ? "postcss" : "next";
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: pkg.version, license: pkg.license }));
    writeFileSync(path.join(dir, "LICENSE"), Buffer.from("original\r\n" + name));
  }
  const modules = { schemaVersion: 1, compilation: "webpack-client", moduleIdentifiers: [
    "/workspace/web/node_modules/@scope/crypto/index.js",
    "/workspace/web/node_modules/next/dist/client/index.js",
    "/workspace/web/node_modules/next/node_modules/postcss/lib/postcss.js",
  ]};
  return { root, lock, modules };
}

test("collects exact client packages and preserves original notice bytes", (t) => {
  const data = fixture(); t.after(() => rmSync(data.root, { recursive: true, force: true }));
  const result = collect(data);
  const inventory = JSON.parse(result["CLIENT_LICENSE_INVENTORY.json"].toString("utf8"));
  assert.equal(inventory.package_count, 3);
  assert.deepEqual(inventory.packages.map((p) => p.package), ["@scope/crypto", "next", "postcss"]);
  assert.equal(inventory.packages.find((p) => p.package === "next").module_identifier_count, 1);
  assert.ok(result["THIRD_PARTY_NOTICES.txt"].includes(Buffer.from("original\r\nnext")));
});

test("nested package is not confused with its parent", (t) => {
  const data = fixture(); t.after(() => rmSync(data.root, { recursive: true, force: true }));
  const inventory = JSON.parse(collect(data)["CLIENT_LICENSE_INVENTORY.json"].toString("utf8"));
  assert.equal(inventory.packages.find((p) => p.package === "postcss").lock_path, "node_modules/next/node_modules/postcss");
});

test("unmapped and empty module inventories fail closed", (t) => {
  const data = fixture(); t.after(() => rmSync(data.root, { recursive: true, force: true }));
  assert.throws(() => collect({ ...data, modules: { ...data.modules, moduleIdentifiers: ["/web/node_modules/unlocked/index.js"] } }), /unmapped/);
  assert.throws(() => collect({ ...data, modules: { ...data.modules, moduleIdentifiers: [] } }), /no third-party/);
});

test("manifest mismatch and symlinked notice are rejected", (t) => {
  const data = fixture(); t.after(() => rmSync(data.root, { recursive: true, force: true }));
  const manifest = path.join(data.root, "node_modules/next/package.json");
  writeFileSync(manifest, JSON.stringify({ name: "next", version: "99.0.0", license: "MIT" }));
  assert.throws(() => collect(data), /manifest\/lock mismatch/);
  writeFileSync(manifest, JSON.stringify({ name: "next", version: "16.4.6", license: "MIT" }));
  const license = path.join(data.root, "node_modules/next/LICENSE");
  rmSync(license);
  const outside = path.join(data.root, "outside.txt"); writeFileSync(outside, "outside");
  symlinkSync(outside, license);
  assert.throws(() => collect(data), /symlinked notice/);
});

test("oversized notice and symlinked package manifest are refused", (t) => {
  const data = fixture(); t.after(() => rmSync(data.root, { recursive: true, force: true }));
  const dir = path.join(data.root, "node_modules/next");
  const notice = path.join(dir, "LICENSE");
  truncateSync(notice, 16 * 1024 * 1024 + 1);
  assert.throws(() => collect(data), /oversized notice/);
  writeFileSync(notice, "MIT notice");
  const manifest = path.join(dir, "package.json");
  const outside = path.join(data.root, "outside-manifest.json");
  writeFileSync(outside, readFileSync(manifest));
  rmSync(manifest);
  symlinkSync(outside, manifest);
  assert.throws(() => collect(data), /unsafe package manifest|ELOOP/);
});

test("licence metadata disagreement is rejected", (t) => {
  const data = fixture(); t.after(() => rmSync(data.root, { recursive: true, force: true }));
  writeFileSync(path.join(data.root, "node_modules/next/package.json"),
    JSON.stringify({ name: "next", version: "16.4.6", license: "Apache-2.0" }));
  assert.throws(() => collect(data), /licence metadata mismatch/);
});

test("CLI writes both notice outputs to the static export directory", (t) => {
  const data = fixture(); t.after(() => rmSync(data.root, { recursive: true, force: true }));
  const lockPath = path.join(data.root, "package-lock.json");
  const modulesPath = path.join(data.root, "module-inventory.json");
  const output = path.join(data.root, "out", "licenses");
  writeFileSync(lockPath, JSON.stringify(data.lock));
  writeFileSync(modulesPath, JSON.stringify(data.modules));
  const script = new URL("./collect.mjs", import.meta.url);
  const result = spawnSync(process.execPath, [
    script.pathname, "--root", data.root, "--lock", lockPath,
    "--modules", modulesPath, "--out", output,
  ], { cwd: data.root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Collected 3 browser package/);
  const inventory = JSON.parse(readFileSync(path.join(output, "CLIENT_LICENSE_INVENTORY.json"), "utf8"));
  assert.equal(inventory.package_count, 3);
  assert.ok(readFileSync(path.join(output, "THIRD_PARTY_NOTICES.txt")).length > 0);
});

test("missing licence metadata and notice files are explicitly reported", (t) => {
  const data = fixture(); t.after(() => rmSync(data.root, { recursive: true, force: true }));
  const key = "node_modules/@scope/crypto"; delete data.lock.packages[key].license;
  writeFileSync(path.join(data.root, key, "package.json"), JSON.stringify({ name: "@scope/crypto", version: "2.0.0" }));
  rmSync(path.join(data.root, key, "LICENSE"));
  const inventory = JSON.parse(collect(data)["CLIENT_LICENSE_INVENTORY.json"].toString("utf8"));
  const entry = inventory.packages.find((p) => p.package === "@scope/crypto");
  assert.equal(entry.license_metadata_missing, true);
  assert.equal(entry.notice_files_missing, true);
});

test("webpack plugin records the full compilation module graph deterministically", (t) => {
  const output = path.join(os.tmpdir(), "hypercord-modules-" + process.pid + ".json");
  t.after(() => rmSync(output, { force: true }));
  process.env.HYPERCORD_WEB_CLIENT_MODULES = output;
  t.after(() => { delete process.env.HYPERCORD_WEB_CLIENT_MODULES; });
  let callback;
  const compiler = { hooks: { done: { tap(name, handler) { assert.equal(name, "HyperCordClientModuleInventory"); callback = handler; } } } };
  new ClientModuleInventoryPlugin().apply(compiler);
  const module = (identifier, nested = []) => ({ identifier: () => identifier, modules: nested });
  callback({
    compilation: {
      modules: new Set([
        module("/repo/node_modules/a/index.js", [module("/repo/node_modules/b/index.js")]),
        module("/repo/node_modules/a/index.js"),
      ]),
      children: [{ modules: new Set([module("/repo/node_modules/f/index.js")]) }],
    },
    stats: [{
      compilation: { modules: new Set([module("/repo/node_modules/c/index.js")]) },
      children: [{ compilation: { modules: new Set([module("/repo/node_modules/d/index.js")]) } }],
    }],
    children: [{ compilation: { modules: new Set([module("/repo/node_modules/e/index.js")]) } }],
  });
  assert.deepEqual(JSON.parse(readFileSync(output, "utf8")).moduleIdentifiers,
    ["/repo/node_modules/a/index.js", "/repo/node_modules/b/index.js", "/repo/node_modules/c/index.js", "/repo/node_modules/d/index.js", "/repo/node_modules/e/index.js", "/repo/node_modules/f/index.js"]);
});
