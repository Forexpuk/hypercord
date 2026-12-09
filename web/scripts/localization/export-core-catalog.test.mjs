import { describe, expect, it } from 'vitest';
import { extractCoreCatalog } from './export-core-catalog.mjs';
import { readFileSync } from 'node:fs';

const declaration = entries => `export const CORE_ENGLISH = Object.freeze({\n${entries}\n});`;
describe('deterministic Core catalog export', () => {
  it('exports the current source byte-for-byte', () => {
    const source = readFileSync(new URL('../../src/lib/localization/core-messages.ts', import.meta.url), 'utf8');
    const generated = readFileSync(new URL('../../../server/internal/localization/core-english.json', import.meta.url), 'utf8');
    expect(extractCoreCatalog(source)).toBe(generated);
  });
  it('orders keys independently of source order', () => {
    expect(extractCoreCatalog(declaration('  "z.key": "z",\n  "a.key": "a",'))).toBe('{\n  "a.key": "a",\n  "z.key": "z"\n}\n');
  });
  it.each(['  "a.key": "a",\n  "a.key": "b",', '  "a.key": value,', '  ...other,', ''])('rejects unsupported declarations: %s', entries => {
    expect(() => extractCoreCatalog(declaration(entries))).toThrow();
  });
});
