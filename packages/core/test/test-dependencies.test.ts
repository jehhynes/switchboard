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
    name: '@switchboard/core',
    dependencies: { '@switchboard/protocol': '*' },
    devDependencies: { '@switchboard/conversation': '*' },
    switchboard: { testDependencies: ['@switchboard/claude'] },
  }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('core test dependencies', () => {
  it('passes the repository’s current tests and helpers', () => {
    expect(checkCoreTestDependencies(fileURLToPath(new URL('../../../', import.meta.url)))).toEqual([]);
  });

  it('passes declared dependencies, test dependencies and imports of core itself', () => {
    write('packages/core/src/settings/test/settings.test.ts', `
      import '@switchboard/protocol';
      import type { Message } from '@switchboard/conversation/messages';
      export { settings } from '@switchboard/claude/settings';
      const core = import('@switchboard/core/settings');
    `);
    expect(checkCoreTestDependencies(root)).toEqual([]);
  });

  it('passes a workspace declared only as an optional dependency', () => {
    write('packages/core/package.json', JSON.stringify({ name: '@switchboard/core', optionalDependencies: { '@switchboard/optional': '*' } }));
    write('packages/core/test/optional.test.ts', "import '@switchboard/optional/entry';");

    expect(checkCoreTestDependencies(root)).toEqual([]);
  });

  it.each([
    "import { value } from '@switchboard/unlisted/entry';",
    "import type { Value } from '@switchboard/unlisted';",
    "export * from '@switchboard/unlisted';",
    "const load = () => import('@switchboard/unlisted');",
    "const value = require('@switchboard/unlisted/entry');",
    "import value = require('@switchboard/unlisted');",
    "type Value = import('@switchboard/unlisted').Value;",
  ])('refuses an undeclared workspace in a test import: %s', (source) => {
    write('packages/core/src/settings/test/settings.test.ts', source);
    expect(checkCoreTestDependencies(root)).toEqual([
      'packages/core/src/settings/test/settings.test.ts imports @switchboard/unlisted, absent from packages/core/package.json dependencies and switchboard.testDependencies',
    ]);
  });

  it('checks helpers and top-level tests without treating example text as imports', () => {
    write('packages/core/test/helper.ts', "import '@switchboard/unlisted';");
    write('packages/core/src/settings.test.ts', "import '@switchboard/another';");
    write('packages/core/test/examples.test.ts', `// import '@switchboard/comment';\nconst example = "import '@switchboard/example';";`);
    write('packages/core/src/production.ts', "import '@switchboard/production';");
    expect(checkCoreTestDependencies(root)).toEqual([
      'packages/core/src/settings.test.ts imports @switchboard/another, absent from packages/core/package.json dependencies and switchboard.testDependencies',
      'packages/core/test/helper.ts imports @switchboard/unlisted, absent from packages/core/package.json dependencies and switchboard.testDependencies',
    ]);
  });
});
