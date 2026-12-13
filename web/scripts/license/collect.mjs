#!/usr/bin/env node
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const NOTICE = /^(licen[cs]e|copying|unlicense|notice|copyright|authors|patents|third[-_]?party|oss[-_]?licen[cs]e)(?:$|[._-])/i;
const SKIP = new Set(["node_modules", ".git", ".next", "test", "tests", "__tests__", "fixtures", "examples"]);
const NOTICE_DIRS = new Set(["licenses", "licences", "third_party", "third-party", "notices"]);
const MAX_FILE = 16 * 1024 * 1024;
const MAX_ENTRIES = 50000;

function fail(message) { throw new Error(message); }
function hash(data) { return createHash("sha256").update(data).digest("hex"); }
function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
function expectedName(key) {
  const parts = key.split("/");
  const i = parts.lastIndexOf("node_modules");
  return parts[i + 1]?.startsWith("@") ? parts[i + 1] + "/" + (parts[i + 2] ?? "") : parts[i + 1];
}
function mapIdentifier(identifier, keys) {
  const normalized = identifier.replaceAll("\\", "/");
  return keys.filter((key) => normalized.includes(key + "/") || normalized.endsWith(key))
    .sort((a, b) => b.length - a.length)[0] ?? null;
}
// Validate the open file, not just its pathname. Read at most MAX_FILE bytes
// plus one sentinel byte and fail if the entry changes during collection.
function readPackageFile(file, expected, label) {
  if (!expected.isFile()) fail("unsafe " + label);
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.dev !== expected.dev || before.ino !== expected.ino) fail("unsafe " + label);
    if (before.size > MAX_FILE) fail("oversized " + label);
    const chunks = [];
    let total = 0;
    while (true) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, MAX_FILE + 1 - total));
      const count = readSync(fd, chunk, 0, chunk.length, null);
      if (!count) break;
      total += count;
      if (total > MAX_FILE) fail("oversized " + label);
      chunks.push(chunk.subarray(0, count));
    }
    const after = fstatSync(fd);
    if (total !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) fail("changed " + label);
    return Buffer.concat(chunks, total);
  } finally {
    closeSync(fd);
  }
}
function noticeFiles(root) {
  const found = [];
  let visited = 0;
  function walk(dir, insideNoticeDir = false) {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (++visited > MAX_ENTRIES) fail("package file limit exceeded: " + root);
      const file = path.join(dir, entry.name);
      const relative = path.relative(root, file).split(path.sep).join("/");
      const stat = lstatSync(file);
      if (stat.isSymbolicLink()) {
        if (NOTICE.test(entry.name) || NOTICE_DIRS.has(entry.name.toLowerCase())) fail("symlinked notice path: " + relative);
        continue;
      }
      if (stat.isDirectory()) {
        const name = entry.name.toLowerCase();
        if (!SKIP.has(name)) walk(file, insideNoticeDir || NOTICE_DIRS.has(name) || name === "license" || name === "licence");
        continue;
      }
      if (!stat.isFile() || (!insideNoticeDir && !NOTICE.test(entry.name))) continue;
      const data = readPackageFile(file, stat, "notice file: " + relative);
      if (!data.length || data.every((b) => [0, 9, 10, 13, 32].includes(b))) fail("empty notice file: " + relative);
      found.push({ path: relative, data });
    }
  }
  walk(root);
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

export function collect({ root, lock, modules }) {
  if (lock.lockfileVersion !== 3 || !lock.packages || modules.schemaVersion !== 1 ||
      modules.compilation !== "webpack-client" || !Array.isArray(modules.moduleIdentifiers)) {
    fail("unsupported package-lock or module inventory schema");
  }
  const keys = Object.keys(lock.packages).filter((key) => key.startsWith("node_modules/")).sort((a, b) => b.length - a.length);
  const used = new Map(), unresolved = [];
  for (const identifier of modules.moduleIdentifiers) {
    if (typeof identifier !== "string") fail("invalid webpack module identifier");
    if (!identifier.replaceAll("\\", "/").includes("node_modules/")) continue;
    const key = mapIdentifier(identifier, keys);
    if (!key) unresolved.push(identifier);
    else used.set(key, (used.get(key) ?? 0) + 1);
  }
  if (unresolved.length) fail("unmapped node_modules identifiers: " + unresolved.slice(0, 5).join("; "));
  if (!used.size) fail("no third-party modules in client compilation");

  const modulesRoot = realpathSync(path.resolve(root, "node_modules"));
  const packages = [], noticeChunks = [];
  for (const key of [...used.keys()].sort()) {
    const entry = lock.packages[key];
    if (!entry?.version) fail("missing lock entry: " + key);
    const directory = path.resolve(root, key);
    if (!inside(path.resolve(root, "node_modules"), directory) || lstatSync(directory).isSymbolicLink()) fail("unsafe package root: " + key);
    const realDirectory = realpathSync(directory);
    if (!inside(modulesRoot, realDirectory)) fail("package root escapes node_modules: " + key);
    const manifestPath = path.join(realDirectory, "package.json");
    const manifest = JSON.parse(readPackageFile(manifestPath, lstatSync(manifestPath), "package manifest: " + key).toString("utf8"));
    if (manifest.name !== (entry.name ?? expectedName(key)) || manifest.version !== entry.version) fail("package manifest/lock mismatch: " + key);
    if (entry.license && manifest.license && JSON.stringify(entry.license) !== JSON.stringify(manifest.license)) fail("licence metadata mismatch: " + key);
    const files = noticeFiles(realDirectory);
    const license = manifest.license ?? manifest.licenses ?? entry.license ?? null;
    packages.push({
      package: manifest.name, version: manifest.version, lock_path: key,
      integrity: entry.integrity ?? null, optional: entry.optional === true,
      lockfile_license: entry.license ?? null, manifest_license: manifest.license ?? manifest.licenses ?? null,
      license_metadata_missing: license === null,
      module_identifier_count: used.get(key),
      notice_files: files.map((f) => ({ path: f.path, sha256: hash(f.data) })),
      notice_files_missing: files.length === 0, review_required: true,
    });
    for (const file of files) noticeChunks.push(
      Buffer.from("\n===== " + manifest.name + " " + manifest.version + " / " + file.path + " =====\n"),
      file.data, Buffer.from("\n"));
  }
  const inventory = {
    schema_version: 1, status: "client_bundle_candidates_not_legal_clearance",
    package_lock_version: lock.lockfileVersion, compilation: modules.compilation,
    package_count: packages.length,
    unresolved_license_metadata_count: packages.filter((p) => p.license_metadata_missing).length,
    missing_notice_file_count: packages.filter((p) => p.notice_files_missing).length,
    packages,
  };
  return {
    "CLIENT_LICENSE_INVENTORY.json": Buffer.from(JSON.stringify(inventory, null, 2) + "\n"),
    "THIRD_PARTY_NOTICES.txt": Buffer.concat([
      Buffer.from("HyperCord web client third-party notices\nCollected from packages referenced by the production webpack client compilation.\nOriginal notice bytes are preserved; inventory entries require human legal review.\n"),
      ...noticeChunks,
    ]),
  };
}

function main() {
  const args = {}, argv = process.argv.slice(2);
  if (argv.length % 2) fail("expected --root --lock --modules --out");
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith("--") || args[argv[i].slice(2)]) fail("invalid arguments");
    args[argv[i].slice(2)] = argv[i + 1];
  }
  for (const key of ["root", "lock", "modules", "out"]) if (!args[key]) fail("missing --" + key);
  const contents = collect({
    root: path.resolve(args.root),
    lock: JSON.parse(readFileSync(args.lock, "utf8")),
    modules: JSON.parse(readFileSync(args.modules, "utf8")),
  });
  const output = path.resolve(args.out);
  mkdirSync(output, { recursive: true });
  for (const [name, data] of Object.entries(contents)) writeFileSync(path.join(output, name), data, { mode: 0o644 });
  const inventory = JSON.parse(contents["CLIENT_LICENSE_INVENTORY.json"].toString("utf8"));
  process.stdout.write("Collected " + inventory.package_count + " browser package(s); " +
    inventory.unresolved_license_metadata_count + " missing licence metadata record(s); " +
    inventory.missing_notice_file_count + " missing notice file(s).\n");
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
