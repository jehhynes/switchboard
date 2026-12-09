import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkCoreTestDependencies } from '../../../tools/test-dependencies.mjs';

let root: string;
function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'test-dependencies-'));
  write('packages/core/package.json', JSON.stringify({
    name: '@volant/core',
    dependencies: { '@volant/protocol': '*' },
    devDependencies: { '@volant/conversation': '*' },
    volant: { testDependencies: ['@volant/claude'] },
  }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('core test dependencies', () => {
  it('passes the repository’s current tests and helpers', () => {
    expect(checkCoreTestDependencies(fileURLToPath(new URL('../../../', import.meta.url)))).toEqual([]);
  });

  it('passes declared dependencies, test dependencies and imports of core itself', () => {
    write('packages/core/src/settings/test/settings.test.ts', `
      import '@volant/protocol';
      import type { Message } from '@volant/conversation/messages';
      export { settings } from '@volant/claude/settings';
      const core = import('@volant/core/settings');
    `);
    expect(checkCoreTestDependencies(root)).toEqual([]);
  });

  it('passes a workspace declared only as an optional dependency', () => {
    write('packages/core/package.json', JSON.stringify({ name: '@volant/core', optionalDependencies: { '@volant/optional': '*' } }));
    write('packages/core/test/optional.test.ts', "import '@volant/optional/entry';");

    expect(checkCoreTestDependencies(root)).toEqual([]);
  });

  it.each([
    "import { value } from '@volant/unlisted/entry';",
    "import type { Value } from '@volant/unlisted';",
    "export * from '@volant/unlisted';",
    "const load = () => import('@volant/unlisted');",
    "const value = require('@volant/unlisted/entry');",
    "import value = require('@volant/unlisted');",
    "type Value = import('@volant/unlisted').Value;",
  ])('refuses an undeclared workspace in a test import: %s', (source) => {
    write('packages/core/src/settings/test/settings.test.ts', source);
    expect(checkCoreTestDependencies(root)).toEqual([
      'packages/core/src/settings/test/settings.test.ts imports @volant/unlisted, absent from packages/core/package.json dependencies and volant.testDependencies',
    ]);
  });

  it('checks helpers and top-level tests without treating example text as imports', () => {
    write('packages/core/test/helper.ts', "import '@volant/unlisted';");
    write('packages/core/src/settings.test.ts', "import '@volant/another';");
    write('packages/core/test/examples.test.ts', `// import '@volant/comment';\nconst example = "import '@volant/example';";`);
    write('packages/core/src/production.ts', "import '@volant/production';");
    expect(checkCoreTestDependencies(root)).toEqual([
      'packages/core/src/settings.test.ts imports @volant/another, absent from packages/core/package.json dependencies and volant.testDependencies',
      'packages/core/test/helper.ts imports @volant/unlisted, absent from packages/core/package.json dependencies and volant.testDependencies',
    ]);
  });
});
