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
});
