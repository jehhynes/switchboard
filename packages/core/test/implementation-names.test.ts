import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkNames, INVENTORY, parse, readInventory, scan, takeInventory, updateNames } from '../../../tools/implementation-names.mjs';

const WORKSPACES = { 'packages/core': '@switchboard/core', 'packages/web': '@switchboard/web', 'packages/claude': '@switchboard/claude', 'apps/server': '@switchboard/server-app' };

let root: string;

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** Records the current tree as the inventory, as the commit that adds it does. */
function record(): void {
  const { imports, counts } = takeInventory(root);
  write(INVENTORY, JSON.stringify({ imports, counts }));
}

function places(text: string, path = 'a.ts'): string[] {
  return scan(parse(path, text), new Set(['ADHOC_SOURCE'])).places.map((p: { what: string; text: string }) => `${p.what}: ${p.text}`);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'names-'));
  write('package.json', JSON.stringify({ workspaces: Object.keys(WORKSPACES) }));
  for (const [dir, name] of Object.entries(WORKSPACES)) write(`${dir}/package.json`, JSON.stringify({ name }));
  write('packages/core/src/flow.ts', "export const ADHOC_SOURCE = 'adhoc';\nexport const isCodex = (provider: string) => provider === 'codex';\n");
  write('packages/web/src/a.ts', "import { claudeFile } from '@switchboard/claude';\nexport const isClaude = (provider: string) => provider === 'claude';\n");
  write('packages/web/src/b.ts', 'export const b = 1;\n');
  write('packages/claude/src/index.ts', "export const claudeFile = 'x';\nexport const self = (p: string) => p === 'claude';\n");
  record();
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('checkNames', () => {
  it('passes on the tree the inventory records', () => {
    expect(checkNames(root)).toEqual([]);
    expect(readInventory(root)).toEqual({ imports: { 'packages/web/src/a.ts': ['@switchboard/claude'] }, counts: { 'packages/core': 1, 'packages/web': 1 } });
  });

  it('fails on an added import of an implementation package, in each import form', () => {
    write('packages/web/src/b.ts', "export * from '@switchboard/claude/files';\n");
    write('packages/core/src/c.ts', "export type T = import('@switchboard/claude').Exec;\nexport const load = () => import('@switchboard/claude');\n");
    write('packages/web/src/d.js', "const zoho = require('@switchboard/zoho');\n");
    write('packages/web/src/a.ts', "import type { Gh } from '@switchboard/github';\nimport { claudeFile } from '@switchboard/claude';\nexport const isClaude = (provider: string) => provider === 'claude';\n");

    expect(checkNames(root)).toEqual([
      'packages/core/src/c.ts imports @switchboard/claude; only a composition root (apps/server, packages/server/src/read-model/snapshotWorkerMain.ts, packages/web/src/entry.ts, extensions/chrome/src/entry.ts) may import an implementation package',
      'packages/web/src/a.ts imports @switchboard/github; only a composition root (apps/server, packages/server/src/read-model/snapshotWorkerMain.ts, packages/web/src/entry.ts, extensions/chrome/src/entry.ts) may import an implementation package',
      'packages/web/src/b.ts imports @switchboard/claude; only a composition root (apps/server, packages/server/src/read-model/snapshotWorkerMain.ts, packages/web/src/entry.ts, extensions/chrome/src/entry.ts) may import an implementation package',
      'packages/web/src/d.js imports @switchboard/zoho; only a composition root (apps/server, packages/server/src/read-model/snapshotWorkerMain.ts, packages/web/src/entry.ts, extensions/chrome/src/entry.ts) may import an implementation package',
    ]);
  });

  it('passes an import in a composition root, a root entry file included, a test, a build or the package itself', () => {
    write('apps/server/src/main.ts', "import { claudeFile } from '@switchboard/claude';\nexport const isClaude = (p: string) => p === 'claude';\n");
    write('packages/web/src/entry.ts', "import { githubIssue } from '@switchboard/github/links';\nexport const isGithub = (p: string) => p === 'github';\n");
    write('packages/web/test/a.test.ts', "import { claudeFile } from '@switchboard/claude';\nexpect(p === 'codex');\n");
    write('packages/web/src/a.test.ts', "import { claudeFile } from '@switchboard/claude';\n");
    write('packages/claude/src/more.ts', "import { claudeFile } from '@switchboard/claude';\nexport const c = (p: string) => p === 'codex';\n");
    write('packages/web/dist/a.js', "import { claudeFile } from '@switchboard/claude';\n");

    expect(checkNames(root)).toEqual([]);
  });

  it("fails when the page's or the extension's entry file imports more than an implementation's links entry, and --update refuses it", () => {
    write('package.json', JSON.stringify({ workspaces: [...Object.keys(WORKSPACES), 'extensions/chrome'] }));
    write('extensions/chrome/package.json', JSON.stringify({ name: '@switchboard/chrome' }));
    write('packages/web/src/entry.ts', "import { githubLinkKinds } from '@switchboard/github/links';\n");
    write('extensions/chrome/src/entry.ts', "import { githubLinkKinds } from '@switchboard/github/links';\n");
    record();
    expect(checkNames(root)).toEqual([]);

    write('packages/web/src/entry.ts', "import { githubLinkKinds } from '@switchboard/github/links';\nimport { GithubCodeHost } from '@switchboard/github';\n");
    write('extensions/chrome/src/entry.ts', "export const load = () => import('@switchboard/zoho/source');\n");

    const refused = [
      "extensions/chrome/src/entry.ts imports @switchboard/zoho/source; the page's and the extension's entry files may import only an implementation's links entry, such as @switchboard/github/links",
      "packages/web/src/entry.ts imports @switchboard/github; the page's and the extension's entry files may import only an implementation's links entry, such as @switchboard/github/links",
    ];
    expect(checkNames(root)).toEqual(refused);
    expect(updateNames(root)).toEqual(refused);
  });

  it('fails on a raised count, naming the package', () => {
    write('packages/web/src/b.ts', "export const b = (source: string) => source === 'zoho';\n");

    expect(checkNames(root)).toEqual(['packages/web has 2 comparisons with implementation names or flags, up from 1; node tools/implementation-names.mjs --list packages/web lists them']);
  });

  it('fails on a fix that lowers the inventory until --update records it, then passes', () => {
    write('packages/web/src/a.ts', 'export const isClaude = (provider: string) => provider === defaultProvider;\n');

    expect(checkNames(root)).toEqual([
      'packages/web/src/a.ts imports @switchboard/claude no longer',
      'packages/web has 0 comparisons with implementation names or flags, down from 1',
      `record these in ${INVENTORY} with node tools/implementation-names.mjs --update`,
    ]);
    expect(updateNames(root)).toEqual([]);
    expect(checkNames(root)).toEqual([]);
    expect(readInventory(root)).toEqual({ imports: {}, counts: { 'packages/core': 1, 'packages/web': 0 } });
  });

  it('refuses to record a rise beside a fall and leaves the inventory unchanged', () => {
    const before = readFileSync(join(root, INVENTORY), 'utf8');
    write('packages/web/src/a.ts', "import { claudeFile } from '@switchboard/claude';\n");
    write('packages/core/src/flow.ts', "export const isCodex = (provider: string) => provider === 'codex' || provider === 'claude';\n");

    expect(updateNames(root)).toEqual(['packages/core has 2 comparisons with implementation names or flags, up from 1; node tools/implementation-names.mjs --list packages/core lists them']);
    expect(readFileSync(join(root, INVENTORY), 'utf8')).toBe(before);
  });

  it('passes when counted code moves within a package', () => {
    write('packages/web/src/a.ts', "import { claudeFile } from '@switchboard/claude';\n");
    write('packages/web/src/nested/b.ts', "export const isClaude = (provider: string) => provider === 'claude';\n");

    expect(checkNames(root)).toEqual([]);
  });

  it('fails when counted code moves to another package until the inventory moves the count', () => {
    write('packages/web/src/a.ts', "import { claudeFile } from '@switchboard/claude';\n");
    write('packages/core/src/b.ts', "export const isClaude = (provider: string) => provider === 'claude';\n");

    expect(checkNames(root)).toEqual([
      'packages/core has 2 comparisons with implementation names or flags, up from 1; node tools/implementation-names.mjs --list packages/core lists them',
      'packages/web has 0 comparisons with implementation names or flags, down from 1',
      `record this in ${INVENTORY} with node tools/implementation-names.mjs --update`,
    ]);
  });

  it('counts comparisons with a constant that holds a name, in every package', () => {
    write('packages/web/src/b.ts', "import { ADHOC_SOURCE } from '@switchboard/core';\nexport const adhoc = (source: string) => source !== ADHOC_SOURCE;\n");

    expect(checkNames(root)).toEqual(['packages/web has 2 comparisons with implementation names or flags, up from 1; node tools/implementation-names.mjs --list packages/web lists them']);
  });
});

describe('scan', () => {
  it('counts comparisons, cases, unions and flag tests of names and flags', () => {
    const text = [
      "if (session.codeMode === true && session.execution !== 'app-server') run();",
      "switch (source) { case 'github': break; case 'local': break; }",
      "type Provider = 'claude' | 'codex';",
      "export const PROVIDERS = ['claude', 'codex'] as const;",
      "if (['adhoc', 'schedule'].includes(source)) skip();",
      'if (!(held.withoutCodeMode)) resume();',
      'const shown = codeMode ? 1 : 2;',
      "if (source == ADHOC_SOURCE) skip();",
      "if (provider === ('claude')) run();",
      "if (session['codeMode']) run();",
      'type Source = typeof ADHOC_SOURCE | typeof flow.ADHOC_SOURCE;',
      'const SOURCES = [ADHOC_SOURCE] as const;',
    ].join('\n');

    expect(places(text)).toEqual([
      'comparison: session.codeMode === true',
      "comparison: session.execution !== 'app-server'",
      "case: 'github'",
      "union: 'claude' | 'codex'",
      "union: ['claude', 'codex'] as const",
      "comparison: ['adhoc', 'schedule'].includes(source)",
      'flag test: held.withoutCodeMode',
      'flag test: codeMode',
      'comparison: source == ADHOC_SOURCE',
      "comparison: provider === ('claude')",
      "flag test: session['codeMode']",
      'union: typeof ADHOC_SOURCE | typeof flow.ADHOC_SOURCE',
      'union: [ADHOC_SOURCE] as const',
    ]);
  });

  it('counts nothing for names that are not compared', () => {
    const text = [
      "const provider = 'claude';",
      "const sessions = { provider: 'codex', codeMode: false, execution: null };",
      "// provider === 'claude'",
      "const note = \"provider === 'claude'\";",
      "type Kind = 'local' | 'remote';",
      "if (provider === 'other') run();",
      'const mode = session.codeMode;',
      "send({ codeMode: session.codeMode, execution: 'app-server' });",
    ].join('\n');

    expect(places(text)).toEqual([]);
  });

  it('parses JSX in a .tsx file', () => {
    expect(places("export const A = () => <div>{provider === 'codex' ? 'Codex' : 'Claude'}</div>;", 'a.tsx')).toEqual(["comparison: provider === 'codex'"]);
  });
});
