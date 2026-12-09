import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { imports, owner, violation, compare, scan } from './check-boundaries.mjs';

test('classifies existing and future packages and keeps the SDK independent', () => {
  assert.equal(owner('server/internal/kanban/service.go'), 'module:kanban');
  assert.equal(owner('web/src/components/AdminBotsTab.tsx'), 'module:mcp');
  assert.equal(owner('server/internal/modules/registry.go'), 'core');
  assert.equal(owner('web/src/features/new/entry.ts'), 'module:new');
  assert.equal(owner('plugins/packages/new/client.ts'), 'module:new');
  assert.equal(owner('server/pkg/moduleapi/v2'), 'sdk');
  assert(violation('server/internal/api/new.go','server/internal/kanban'));
  assert(violation('server/modules/new/main.go','server/internal/store'));
  assert(violation('web/src/features/a/index.ts','web/src/features/b/index.ts'));
  assert(violation('plugins/sdk/types.ts','web/src/lib/crypto.ts'));
  assert(!violation('web/src/features/a/index.ts','plugins/sdk/types.ts'));
  assert(!violation('server/modules/a/main.go','server/pkg/moduleapi/v2'));
  assert(!violation('web/src/features/a/index.ts','plugins/packages/a/client.ts'));
});
test('retired pet assembly and reference cannot be imported by Core', () => {
  const assembly = 'web/src/composition/official-widgets.tsx';
  const pet = 'web/src/components/TamagotchiPet.tsx';
  const reference = 'web/e2e/reference/tamagotchi/TamagotchiPet.tsx';
  const helper = 'web/src/module-sdk/version-display.ts';
  assert.equal(owner(helper), 'sdk');
  assert.equal(owner(reference), 'module:tamagotchi');
  assert(violation(assembly, pet));
  assert(violation('web/src/app/page.tsx', pet));
  assert(violation('web/src/app/page.tsx', reference));
  assert(violation('web/src/components/template/TemplateWorkspace.tsx', pet));
  assert(violation(assembly, 'web/src/components/KanbanBoardModal.tsx'));
  assert(violation(helper, 'web/src/lib/crypto.ts'));
  assert(!violation(reference, helper));
  assert(!violation('web/src/components/ServerMonitorModal.tsx', helper));
});
test('actual scanner rejects reintroduced pet assembly and imports of the frozen oracle', () => {
  const repo = mkdtempSync(path.join(tmpdir(), 'hc-widget-boundaries-'));
  const put = (p, value) => {
    const f = path.join(repo, p);
    mkdirSync(path.dirname(f), {recursive: true});
    writeFileSync(f, value);
  };
  try {
    put('server/internal/api/control.go', 'package api\n');
    put('web/src/app/page.tsx', "import '@/composition/official-widgets';");
    put('web/src/composition/official-widgets.tsx', "import '@/components/TamagotchiPet'; import '@/components/KanbanBoardModal';");
    put('web/src/components/TamagotchiPet.tsx', "import '@/module-sdk/version-display';");
    put('web/e2e/reference/tamagotchi/TamagotchiPet.tsx', "export const x = 1;");
    put('web/src/components/KanbanBoardModal.tsx', 'export const x = 1;');
    put('web/src/module-sdk/version-display.ts', "import '@/lib/crypto';");
    put('web/src/lib/crypto.ts', 'export const x = 1;');
    put('web/src/components/template/TemplateWorkspace.tsx', "import '../../../e2e/reference/tamagotchi/TamagotchiPet'; import '@/components/TamagotchiPet';");
    assert.deepEqual(scan(repo), [
      'web/src/components/template/TemplateWorkspace.tsx -> web/e2e/reference/tamagotchi/TamagotchiPet.tsx',
      'web/src/components/template/TemplateWorkspace.tsx -> web/src/components/TamagotchiPet.tsx',
      'web/src/composition/official-widgets.tsx -> web/src/components/KanbanBoardModal.tsx',
      'web/src/composition/official-widgets.tsx -> web/src/components/TamagotchiPet.tsx',
      'web/src/module-sdk/version-display.ts -> web/src/lib/crypto.ts',
    ].sort());
  } finally { rmSync(repo, {recursive: true, force: true}); }
});
test('parser handles multiline imports, re-exports, dynamic and type imports, not comments', () => {
  const code = `// import fake from './fake';
    import type { X }\nfrom './types'; export * from './exports';
    const dynamic = () => import('./dynamic'); type T = import('./type').T;
    import compat = require('./compat'); const c = require('./require');
    const text = "import('./string')";`;
  assert.deepEqual(imports(code,'example.ts'), ['./types','./exports','./dynamic','./type','./compat','./require']);
});
test('only exact existing edges are accepted; obsolete exceptions must be removed', () => {
  assert.deepEqual(compare(['old','new'],['old','removed']), {added:['new'],stale:['removed']});
  assert.deepEqual(compare(['old'],['old']), {added:[],stale:[]});
});
test('real source scanner finds injected Go and TS violations, ignores tests, and accepts SDK imports', () => {
  const repo = mkdtempSync(path.join(tmpdir(),'hc-boundaries-'));
  const put = (p, value) => {const f=path.join(repo,p); mkdirSync(path.dirname(f),{recursive:true}); writeFileSync(f,value);};
  try {
    put('server/internal/api/new.go', 'package api\nimport k "hypercord/server/internal/kanban"\n');
    put('server/internal/api/new_test.go', 'package api\nimport "hypercord/server/internal/mcp"\n');
    put('server/modules/demo/main.go', 'package demo\nimport ("hypercord/server/internal/store"; "hypercord/server/pkg/moduleapi/v2")\n');
    put('web/src/app/new.tsx', `export const load = () => import('@/features/demo');`);
    put('web/src/app/new.test.tsx', `import '@/features/demo';`);
    put('web/src/features/demo/index.ts', `import '../../lib/crypto'; import '../../../../plugins/sdk/types';`);
    put('web/src/lib/crypto.ts', 'export const x = 1;');
    put('plugins/sdk/types.ts', 'export type T = string;');
    assert.deepEqual(scan(repo), [
      'server/internal/api/new.go -> server/internal/kanban',
      'server/modules/demo/main.go -> server/internal/store',
      'web/src/app/new.tsx -> web/src/features/demo/index.ts',
      'web/src/features/demo/index.ts -> web/src/lib/crypto.ts',
    ]);
  } finally { rmSync(repo,{recursive:true,force:true}); }
});


test('localization SDK cannot depend on Core or any module; each module owns its catalog', () => {
  const sdk = 'web/src/module-sdk/localization.ts';
  const moduleCatalog = 'web/src/features/server-monitor/localization.ts';
  const coreCatalog = 'web/src/lib/localization/core-messages.ts';
  assert.equal(owner(sdk), 'sdk');
  assert.equal(owner(moduleCatalog), 'module:server-monitor');
  assert(violation(sdk, coreCatalog));
  assert(violation(sdk, moduleCatalog));
  assert(violation(moduleCatalog, coreCatalog));
  assert(violation(coreCatalog, moduleCatalog));
  assert(!violation(moduleCatalog, sdk));
  assert(!violation(coreCatalog, sdk));
  assert(!violation('web/src/components/ServerMonitorModal.tsx', moduleCatalog));
});
