import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Deliberately accept only the literal catalog declaration; no execution of source.
export function extractCoreCatalog(source) {
  const marker = 'export const CORE_ENGLISH = Object.freeze({\n';
  const parts = source.split(marker);
  if (parts.length !== 2) throw new Error('Expected exactly one literal Core catalog');
  const end = parts[1].indexOf('\n});');
  if (end < 0) throw new Error('Missing Core catalog terminator');
  const entries = new Map();
  for (const line of parts[1].slice(0, end).split('\n')) {
    const match = /^\s*("(?:[^"\\]|\\.)*"): ("(?:[^"\\]|\\.)*"),\s*$/u.exec(line);
    if (!match) throw new Error('Nonliteral Core catalog entry');
    const key = JSON.parse(match[1]);
    const value = JSON.parse(match[2]);
    if (entries.has(key)) throw new Error('Duplicate Core catalog key');
    entries.set(key, value);
  }
  if (!entries.size) throw new Error('Empty Core catalog');
  return JSON.stringify(Object.fromEntries([...entries].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)), null, 2) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const source = readFileSync(new URL('../../src/lib/localization/core-messages.ts', import.meta.url), 'utf8');
  const output = new URL('../../../server/internal/localization/core-english.json', import.meta.url);
  const catalog = extractCoreCatalog(source);
  const mode = process.argv[2];
  if (mode === '--write') writeFileSync(output, catalog);
  else if (mode === '--check') {
    if (readFileSync(output, 'utf8') !== catalog) throw new Error('Core catalog drift; run npm run localization:export');
  } else throw new Error('Expected --write or --check');
}
