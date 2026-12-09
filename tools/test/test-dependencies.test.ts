import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkTestDependencies } from '../test-dependencies.mjs';

let root: string;
function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'test-dependencies-'));
  write('package.json', JSON.stringify({ workspaces: ['packages/core', 'packages/web'] }));
  write('packages/web/package.json', JSON.stringify({ name: '@volant/web', dependencies: { '@volant/shared': '*' } }));
  write('packages/core/package.json', JSON.stringify({
    name: '@volant/core',
    dependencies: { '@volant/protocol': '*' },
    devDependencies: { '@volant/conversation': '*' },
    volant: { testDependencies: ['@volant/claude'] },
  }));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('test dependencies', () => {
  it('passes the repository’s current tests and helpers', () => {
    expect(checkTestDependencies(fileURLToPath(new URL('../../', import.meta.url)))).toEqual([]);
  });

  it('passes declared dependencies, test dependencies and imports of core itself', () => {
    write('packages/core/src/settings/test/settings.test.ts', `
      import '@volant/protocol';
      import type { Message } from '@volant/conversation/messages';
      export { settings } from '@volant/claude/settings';
      const core = import('@volant/core/settings');
    `);
    expect(checkTestDependencies(root)).toEqual([]);
  });

  it('passes a workspace declared only as an optional dependency', () => {
    write('packages/core/package.json', JSON.stringify({ name: '@volant/core', optionalDependencies: { '@volant/optional': '*' } }));
    write('packages/core/test/optional.test.ts', "import '@volant/optional/entry';");

    expect(checkTestDependencies(root)).toEqual([]);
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
    expect(checkTestDependencies(root)).toEqual([
      'packages/core/src/settings/test/settings.test.ts imports @volant/unlisted, absent from packages/core/package.json dependencies and volant.testDependencies',
    ]);
  });

  it('checks helpers and top-level tests without treating example text as imports', () => {
    write('packages/core/test/helper.ts', "import '@volant/unlisted';");
    write('packages/core/src/settings.test.ts', "import '@volant/another';");
    write('packages/core/test/examples.test.ts', `// import '@volant/comment';\nconst example = "import '@volant/example';";`);
    write('packages/core/src/production.ts', "import '@volant/production';");
    expect(checkTestDependencies(root)).toEqual([
      'packages/core/src/settings.test.ts imports @volant/another, absent from packages/core/package.json dependencies and volant.testDependencies',
      'packages/core/test/helper.ts imports @volant/unlisted, absent from packages/core/package.json dependencies and volant.testDependencies',
    ]);
  });

  it("checks every workspace's tests against that workspace's own dependencies", () => {
    write('packages/web/src/test/page.test.ts', "import '@volant/shared/marks';\nimport '@volant/claude';");
    expect(checkTestDependencies(root)).toEqual([
      'packages/web/src/test/page.test.ts imports @volant/claude, absent from packages/web/package.json dependencies and volant.testDependencies',
    ]);
  });

  it("refuses any workspace in the tools' tests and helpers", () => {
    write('tools/test/tool.test.ts', "import '@volant/core/settings';\nimport { readFileSync } from 'node:fs';");
    write('tools/test/helper.ts', "export { x } from '@volant/shared';");
    write('tools/tool.mjs', "import '@volant/web';");
    expect(checkTestDependencies(root)).toEqual([
      "tools/test/helper.ts imports @volant/shared: the tools' tests run only when a file outside every workspace changes, so they import no workspace",
      "tools/test/tool.test.ts imports @volant/core: the tools' tests run only when a file outside every workspace changes, so they import no workspace",
    ]);
  });
});
