import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// A deliberately conservative candidate inventory, not an AST-based UI census.
// Include comments, identifiers and technical text for manual classification;
// do not claim that every hit is user-facing or that English-only text is migrated.
export function inventoryCyrillicCandidates(root) {
  const files = [];
  const walk = directory => {
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) { walk(path); continue; }
      if (!entry.isFile() || !/\.(?:[cm]?[jt]sx?|css|json)$/u.test(entry.name) || (entry.name.includes(".test.") || entry.name.includes(".spec.") || entry.name.endsWith(".d.ts"))) continue;
      const name = relative(root, path).split(sep).join("/");
      if (name === "lib/localization/core-messages.ts") continue;
      const lines = [];
      readFileSync(path, "utf8").split(/\r?\n/u).forEach((line, i) => {
        if (/\p{Script=Cyrillic}/u.test(line)) lines.push(i + 1);
      });
      if (lines.length) files.push({file: name, lines});
    }
  };
  walk(root);
  files.sort((a,b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  const groupCounts = new Map();
  for (const {file, lines} of files) {
    const group = file.split("/")[0];
    const counts = groupCounts.get(group) ?? {files: 0, lines: 0};
    groupCounts.set(group, counts);
    counts.files++;
    counts.lines += lines.length;
  }
  const groups = Object.fromEntries(groupCounts);
  return {scope: "web/src", method: "Cyrillic source-line candidates (not a verified UI inventory)", filesWithCandidates: files.length, candidateLines: files.reduce((sum, file) => sum + file.lines.length, 0), groups, files};
}

const invoked = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--json")) {
    console.error("Usage: node scripts/localization/inventory.mjs [--json]");
    process.exitCode = 2;
  } else {
    const report = inventoryCyrillicCandidates(resolve(dirname(fileURLToPath(import.meta.url)), "../../src"));
    if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else {
      console.log(`${report.method}: ${report.candidateLines} lines in ${report.filesWithCandidates} files`);
      for (const [group, counts] of Object.entries(report.groups)) console.log(`${group}: ${counts.lines} lines / ${counts.files} files`);
      console.log("Largest candidate files (use --json for all exact source locations):");
      for (const file of [...report.files].sort((a,b) => b.lines.length-a.lines.length || (a.file < b.file ? -1 : 1)).slice(0, 15)) console.log(`${file.lines.length}\t${file.file}`);
    }
  }
}
