import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it, expect } from "vitest";
import { inventoryCyrillicCandidates } from "./inventory.mjs";

describe("Core localization candidate inventory", () => {
  it("reports stable source locations without including text, tests, catalogs or symlinks", () => {
    const root = mkdtempSync(join(tmpdir(), "hc-locale-inventory-"));
    try {
      const write = (name, text) => {const path = join(root, name); mkdirSync(dirname(path), {recursive:true}); writeFileSync(path, text);};
      write("components/z.tsx", "<p>English</p>\r\n<p>Привет</p>\r\n// українська\r\n");
      write("components/a.ts", "// Serbian: Ж\n");
      write("modules/widget.ts", "const label = 'Привет';\n");
      write("components/z.test.tsx", "Привет");
      write("components/z.spec.ts", "Привет");
      write("components/z.spec.extra.ts", "Привет");
      write("components/z.test.extra.tsx", "Привет");
      write("components/z.d.ts", "Привет");
      write("lib/localization/core-messages.ts", "Привет");
      write("components/README.md", "Привет");
      symlinkSync(join(root,"components/z.tsx"),join(root,"components/link.tsx"));
      const result = inventoryCyrillicCandidates(root);
      expect(result.files).toEqual([{file:"components/a.ts",lines:[1]},{file:"components/z.tsx",lines:[2,3]},{file:"modules/widget.ts",lines:[1]}]);
      expect(result.groups).toEqual({components:{files:2,lines:3},modules:{files:1,lines:1}});
      expect(result.candidateLines).toBe(4);
      expect(result.filesWithCandidates).toBe(3);
      expect(JSON.stringify(result)).not.toContain("Привет");
    } finally {rmSync(root,{recursive:true,force:true});}
  });
  it("reports an empty source directory without inventing coverage", () => {
    const root=mkdtempSync(join(tmpdir(),"hc-locale-empty-"));
    try {expect(inventoryCyrillicCandidates(root)).toMatchObject({filesWithCandidates:0,candidateLines:0,files:[],groups:{}});}
    finally {rmSync(root,{recursive:true,force:true});}
  });
});
