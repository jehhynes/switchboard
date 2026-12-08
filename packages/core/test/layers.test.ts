import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkLayers, specifiers } from '../../../tools/layers.mjs';

let root: string;

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'layers-'));
  write('package.json', JSON.stringify({ workspaces: [] }));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the layer rule', () => {
  it('finds a module named in each form', () => {
    const text = [
      "import { a } from '@switchboard/core/a';",
      "import type { B } from 'node:fs';",
      "export { c } from './c.js';",
      "export const load = () => import('@switchboard/domain/d');",
      "const e = require('node:path');",
      "import f = require('../f.js');",
      "export type G = import('@switchboard/web/g').G;",
    ].join('\n');

    expect(specifiers('a.ts', text)).toEqual(['@switchboard/core/a', 'node:fs', './c.js', '@switchboard/domain/d', 'node:path', '../f.js', '@switchboard/web/g']);
  });

  it("refuses shared's production imports of another workspace, a Node module and a path outside it, and allows its own files, its own package and its tests' imports", () => {
    write('packages/shared/src/routes/a.ts', "import { b } from './b.js';\nimport type { C } from '../c.js';\nimport { timeAgo } from '@switchboard/shared/time';\n");
    write('packages/shared/src/b.ts', "import type { Store } from '@switchboard/core/store';\nimport { readFileSync } from 'node:fs';\nimport { x } from '../../core/src/x.js';\nimport { join } from 'path';\nimport { readFile } from 'fs/promises';\n");
    write('packages/shared/src/test/b.test.ts', "import { readFileSync } from 'node:fs';\nimport { y } from '@switchboard/core/y';\n");
    write('packages/shared/vitest.config.ts', "import { t } from '../../tools/t.js';\n");

    expect(checkLayers(root)).toEqual([
      'packages/shared/src/b.ts imports @switchboard/core/store: shared imports no other workspace and no Node module',
      'packages/shared/src/b.ts imports node:fs: shared imports no other workspace and no Node module',
      'packages/shared/src/b.ts imports ../../core/src/x.js: packages/shared imports nothing outside its folder by a relative path',
      'packages/shared/src/b.ts imports path: shared imports no other workspace and no Node module',
      'packages/shared/src/b.ts imports fs/promises: shared imports no other workspace and no Node module',
    ]);
  });

  it("refuses domain's production imports of anything but shared, of shared's route, event and schema declaration modules, and of a value from a route file", () => {
    write(
      'packages/domain/src/a.ts',
      [
        "import type { Field } from '@switchboard/shared/settings/field';",
        "import { DONE_WORDS } from '@switchboard/shared/list/marks';",
        "import type { ProviderDescriptor } from '@switchboard/shared/routes/newSessionRoutes';",
        "import { type ModelChoice } from '@switchboard/shared/routes/newSessionRoutes';",
        "export type { PullState } from '@switchboard/shared/routes/changeRoutes';",
        "export type Counts = import('@switchboard/shared/routes/sessionRoutes').BackgroundCounts;",
        "import { b } from './b.js';",
        "import type { Model } from '@switchboard/domain/model';",
      ].join('\n'),
    );
    write(
      'packages/domain/src/c.ts',
      [
        "import { reportRoute } from '@switchboard/shared/routes/controlRoutes';",
        "import { type ReportView, claimRoute } from '@switchboard/shared/routes/controlRoutes';",
        "export { COMMANDS } from '@switchboard/shared/routes/sessionRoutes';",
        "const routes = import('@switchboard/shared/routes/sessionRoutes');",
      ].join('\n'),
    );
    write('packages/domain/src/b.ts', "import type { Route } from '@switchboard/shared/routes/route';\nimport { eventOf } from '@switchboard/shared/routes/event';\nimport { objectOf } from '@switchboard/shared/routes/schema';\nimport type { Store } from '@switchboard/core/store';\nimport { join } from 'node:path';\nimport { h } from 'preact';\n");
    write('packages/domain/src/test/a.test.ts', "import { Store } from '@switchboard/core/store';\n");

    expect(checkLayers(root)).toEqual([
      'packages/domain/src/b.ts imports @switchboard/shared/routes/route: domain declares no route or event, so it imports no route, event or schema declaration module',
      'packages/domain/src/b.ts imports @switchboard/shared/routes/event: domain declares no route or event, so it imports no route, event or schema declaration module',
      'packages/domain/src/b.ts imports @switchboard/shared/routes/schema: domain declares no route or event, so it imports no route, event or schema declaration module',
      'packages/domain/src/b.ts imports @switchboard/core/store: domain imports only shared',
      'packages/domain/src/b.ts imports node:path: domain imports only shared',
      'packages/domain/src/b.ts imports preact: domain imports only shared',
      'packages/domain/src/c.ts imports @switchboard/shared/routes/controlRoutes: domain declares no route or event, so it imports only types from a route file',
      'packages/domain/src/c.ts imports @switchboard/shared/routes/controlRoutes: domain declares no route or event, so it imports only types from a route file',
      'packages/domain/src/c.ts imports @switchboard/shared/routes/sessionRoutes: domain declares no route or event, so it imports only types from a route file',
      'packages/domain/src/c.ts imports @switchboard/shared/routes/sessionRoutes: domain declares no route or event, so it imports only types from a route file',
    ]);
  });

  it("refuses an import of core's root entry from each workspace's production code, and allows core's subpaths, tests' imports and a folder that is no workspace", () => {
    write('package.json', JSON.stringify({ workspaces: ['packages/web', 'apps/server'] }));
    write('packages/web/src/a.ts', "import { Store } from '@switchboard/core/db/store';\nimport type { SourcePlugin } from '@switchboard/core';\nimport { x } from '../../shared/src/x.js';\n");
    write('packages/web/src/test/a.test.ts', "import type { SourcePlugin } from '@switchboard/core';\n");
    write('apps/server/src/b.ts', "export type { Source } from '@switchboard/core';\n");
    write('apps/notes/package.json', '{}');
    write('apps/notes/src/c.ts', "import type { Source } from '@switchboard/core';\n");

    expect(checkLayers(root)).toEqual([
      "packages/web/src/a.ts imports @switchboard/core: core's root entry is the source-plugin contract for other repositories; import core's subpath",
      "apps/server/src/b.ts imports @switchboard/core: core's root entry is the source-plugin contract for other repositories; import core's subpath",
    ]);
  });

  it("refuses a module's production import of the server, by name or relative path, and allows its tests' and another workspace's", () => {
    write('packages/claude/src/a.ts', "import { Store } from '@switchboard/server';\nimport type { Row } from '@switchboard/server/rows';\nimport { x } from '../../shared/src/x.js';\n");
    write('packages/zoho/src/b.ts', "export type { Contributions } from '@switchboard/server';\nimport type { Store } from '../../server/src/db/store.js';\n");
    write('packages/codex/src/test/a.test.ts', "import { Store } from '@switchboard/server';\n");
    write('packages/web/src/c.ts', "import type { Row } from '@switchboard/server/rows';\n");

    expect(checkLayers(root)).toEqual([
      'packages/claude/src/a.ts imports @switchboard/server: a module imports no server code',
      'packages/claude/src/a.ts imports @switchboard/server/rows: a module imports no server code',
      'packages/zoho/src/b.ts imports @switchboard/server: a module imports no server code',
      'packages/zoho/src/b.ts imports ../../server/src/db/store.js: a module imports no server code',
    ]);
  });
});
