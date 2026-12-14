#!/usr/bin/env node
/**
 * Synchronizes (or checks) server/internal/localization/core_reference_en.json
 * from the authoritative CORE_ENGLISH catalog in web/src/lib/localization/core-messages.ts.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const CORE_MESSAGES_TS = path.join(REPO_ROOT, "web", "src", "lib", "localization", "core-messages.ts");
const SERVER_REF_JSON = path.join(REPO_ROOT, "server", "internal", "localization", "core_reference_en.json");

export function extractCoreEnglishFromSource(tsSource) {
  const marker = "export const CORE_ENGLISH = Object.freeze({";
  const startIdx = tsSource.indexOf(marker);
  if (startIdx === -1) {
    throw new Error("Could not locate CORE_ENGLISH = Object.freeze({ in core-messages.ts");
  }
  const objStart = startIdx + "export const CORE_ENGLISH = Object.freeze(".length;
  // Find matching closing `});` or `} as const);`
  let depth = 0;
  let inStr = false;
  let quote = "";
  let escaped = false;
  let objEnd = -1;
  for (let i = objStart; i < tsSource.length; i++) {
    const ch = tsSource[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        inStr = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      inStr = true;
      quote = ch;
      continue;
    }
    if (ch === "/" && tsSource[i + 1] === "/") {
      while (i < tsSource.length && tsSource[i] !== "\n") i++;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        objEnd = i + 1;
        break;
      }
    }
  }
  if (objEnd === -1) {
    throw new Error("Could not find end of CORE_ENGLISH object literal");
  }
  const literal = tsSource.slice(objStart, objEnd);
  const evaluated = vm.runInNewContext(`(${literal})`, Object.create(null), { timeout: 1000 });
  if (!evaluated || typeof evaluated !== "object" || Array.isArray(evaluated)) {
    throw new Error("Evaluated CORE_ENGLISH is not a plain object");
  }
  const sorted = {};
  for (const key of Object.keys(evaluated).sort()) {
    const val = evaluated[key];
    if (typeof val !== "string" || val.trim() === "") {
      throw new Error(`Invalid CORE_ENGLISH entry for key "${key}"`);
    }
    sorted[key] = val;
  }
  return sorted;
}

export function buildCanonicalReferenceJson(messages) {
  return (
    JSON.stringify(
      {
        core_schema_version: 1,
        messages,
      },
      null,
      2,
    ) + "\n"
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const checkOnly = process.argv.includes("--check");
  const tsSource = fs.readFileSync(CORE_MESSAGES_TS, "utf8");
  const messages = extractCoreEnglishFromSource(tsSource);
  const expected = buildCanonicalReferenceJson(messages);
  if (checkOnly) {
    const current = fs.existsSync(SERVER_REF_JSON)
      ? fs.readFileSync(SERVER_REF_JSON, "utf8").replace(/\r\n/g, "\n")
      : "";
    if (current !== expected) {
      console.error("server/internal/localization/core_reference_en.json is out of sync with CORE_ENGLISH.");
      console.error("Run: node web/scripts/localization/sync-core-reference.mjs");
      process.exit(1);
    }
    console.log(`OK: core_reference_en.json matches CORE_ENGLISH (${Object.keys(messages).length} keys)`);
  } else {
    fs.writeFileSync(SERVER_REF_JSON, expected, "utf8");
    console.log(`Wrote ${SERVER_REF_JSON} (${Object.keys(messages).length} keys)`);
  }
}
