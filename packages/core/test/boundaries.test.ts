import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkBoundaries, namePlaces, parse, specifiers } from '../../../tools/boundaries.mjs';

/** A workspace of each layer of architecture.md § Boundaries, two of them modules and two the extension. */
const WORKSPACES: Record<string, string> = {
  'packages/shared': '@volant/shared',
  'packages/domain': '@volant/domain',
  'packages/core': '@volant/core',
  'packages/holder': '@volant/holder',
  'packages/server': '@volant/server',
  'packages/web': '@volant/web',
  'extensions/chrome': '@volant/chrome',
  'extensions/firefox': '@volant/firefox',
  'packages/github': '@volant/github',
  'packages/claude': '@volant/claude',
  'apps/server': '@volant/server-app',
};

const ROOTS = "only a composition root imports a module: apps/server, and the page's and the extension's entry files";
const TEST_ROOTS = `${ROOTS}; a test imports a module's links entry, and a module's code only in the server's and domain's tests`;

let root: string;

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

/** The specifiers each failing import line of `failures` names, by file. */
function refusedBy(failures: string[]): Record<string, string[]> {
  const refused: Record<string, string[]> = {};
  for (const line of failures) {
    const [, file, specifier] = /^(\S+) imports (\S+):/.exec(line)!;
    (refused[file!] ??= []).push(specifier!);
  }
  return refused;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'boundaries-'));
  write('package.json', JSON.stringify({ workspaces: Object.keys(WORKSPACES) }));
  for (const [dir, name] of Object.entries(WORKSPACES)) write(`${dir}/package.json`, JSON.stringify({ name }));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the boundary rule', () => {
  it('finds a module named in each form', () => {
    const text = [
      "import { a } from '@volant/core/a';",
      "import type { B } from 'node:fs';",
      "export { c } from './c.js';",
      "export const load = () => import('@volant/domain/d');",
      "const e = require('node:path');",
      "import f = require('../f.js');",
      "export type G = import('@volant/web/g').G;",
    ].join('\n');

    expect(specifiers('a.ts', text)).toEqual(['@volant/core/a', 'node:fs', './c.js', '@volant/domain/d', 'node:path', '../f.js', '@volant/web/g']);
  });

  it("refuses each layer's production import of a layer § 3.1 does not give it, and accepts each one it does", () => {
    const imports = [
      "import { a } from '@volant/shared/a';",
      "import { b } from '@volant/domain/b';",
      "import { c } from '@volant/core/exec';",
      "import { d } from '@volant/holder';",
      "import { e } from '@volant/server';",
      "import { f } from '@volant/web';",
      "import { g } from '@volant/chrome';",
      "import { h } from '@volant/claude';",
      "import { i } from '@volant/server-app';",
    ].join('\n');
    const from = ['packages/shared', 'packages/domain', 'packages/core', 'packages/holder', 'packages/github', 'packages/server', 'packages/web', 'extensions/chrome', 'apps/server'];
    for (const dir of from) write(`${dir}/src/edges.ts`, imports);

    expect(refusedBy(checkBoundaries(root))).toEqual({
      'packages/shared/src/edges.ts': ['@volant/domain/b', '@volant/core/exec', '@volant/holder', '@volant/server', '@volant/web', '@volant/chrome', '@volant/claude', '@volant/server-app'],
      'packages/domain/src/edges.ts': ['@volant/core/exec', '@volant/holder', '@volant/server', '@volant/web', '@volant/chrome', '@volant/claude', '@volant/server-app'],
      'packages/core/src/edges.ts': ['@volant/holder', '@volant/server', '@volant/web', '@volant/chrome', '@volant/claude', '@volant/server-app'],
      'packages/holder/src/edges.ts': ['@volant/domain/b', '@volant/core/exec', '@volant/server', '@volant/web', '@volant/chrome', '@volant/claude', '@volant/server-app'],
      'packages/github/src/edges.ts': ['@volant/server', '@volant/web', '@volant/chrome', '@volant/claude', '@volant/server-app'],
      'packages/server/src/edges.ts': ['@volant/chrome', '@volant/claude', '@volant/server-app'],
      'packages/web/src/edges.ts': ['@volant/core/exec', '@volant/holder', '@volant/server', '@volant/chrome', '@volant/claude', '@volant/server-app'],
      'extensions/chrome/src/edges.ts': ['@volant/core/exec', '@volant/holder', '@volant/server', '@volant/web', '@volant/claude', '@volant/server-app'],
    });
  });

  it("refuses an import of the server's code from every workspace in the root manifest but packages/server and apps/server", () => {
    for (const dir of Object.keys(WORKSPACES)) write(`${dir}/src/server.ts`, "import type { Store } from '@volant/server/db/store';\n");

    expect(Object.keys(refusedBy(checkBoundaries(root)))).toEqual(
      Object.keys(WORKSPACES).filter((dir) => !['packages/server', 'apps/server'].includes(dir)).map((dir) => `${dir}/src/server.ts`),
    );
  });

  it('gives the reason for each refusal', () => {
    write('packages/web/src/a.ts', "import { e } from '@volant/server';\nimport { h } from '@volant/claude/files';\n");
    write('packages/github/src/a.ts', "import { h } from '@volant/claude';\n");

    expect(checkBoundaries(root)).toEqual([
      'packages/web/src/a.ts imports @volant/server: web imports only shared, domain and web',
      `packages/web/src/a.ts imports @volant/claude/files: ${ROOTS}`,
      `packages/github/src/a.ts imports @volant/claude: ${ROOTS}`,
    ]);
  });

  it("refuses an import of core's root entry from every layer, the composition root's included, and accepts core's subpaths", () => {
    write('packages/server/src/a.ts', "import type { SourcePlugin } from '@volant/core';\nimport { log } from '@volant/core/log';\n");
    write('packages/claude/src/a.ts', "export type { Source } from '@volant/core';\nimport { run } from '@volant/core/exec';\n");
    write('apps/server/src/a.ts', "export type { Source } from '@volant/core';\nimport { paths } from '@volant/core/folders/paths';\n");
    write('packages/core/src/a.ts', "export type { SourcePlugin } from '@volant/core';\nimport { run } from '@volant/core/exec';\n");
    write('packages/web/src/a.ts', "import type { SourcePlugin } from '@volant/core/index';\n");

    const reason = "core's root entry is the source-plugin contract for other repositories; import core's subpath";
    expect(checkBoundaries(root)).toEqual([
      `packages/core/src/a.ts imports @volant/core: ${reason}`,
      `packages/server/src/a.ts imports @volant/core: ${reason}`,
      `packages/web/src/a.ts imports @volant/core/index: ${reason}`,
      `packages/claude/src/a.ts imports @volant/core: ${reason}`,
      `apps/server/src/a.ts imports @volant/core: ${reason}`,
    ]);
  });

  it('accepts the holder importing core\'s answers folder only, and a module importing the holder\'s client entry only', () => {
    write('packages/holder/src/a.ts', "import { answers } from '@volant/core/folders/answers';\nimport { paths } from '@volant/core/folders/paths';\n");
    write('packages/claude/src/a.ts', "import { HolderError } from '@volant/holder';\nimport { host } from '@volant/holder/host';\n");

    expect(checkBoundaries(root)).toEqual([
      'packages/holder/src/a.ts imports @volant/core/folders/paths: the holder imports only @volant/core/folders/answers from core',
      "packages/claude/src/a.ts imports @volant/holder/host: a module imports only the holder's client entry, @volant/holder",
    ]);
  });

  it("refuses shared's and domain's imports of a Node module, domain's of a package, of a declaration module and of a value from a route file, and accepts domain's types from a route file", () => {
    write('packages/shared/src/a.ts', "import { readFileSync } from 'node:fs';\nimport { join } from 'path';\nimport { z } from 'zod';\n");
    write(
      'packages/domain/src/a.ts',
      [
        "import type { ProviderDescriptor } from '@volant/shared/routes/newSessionRoutes';",
        "import { type ModelChoice } from '@volant/shared/routes/newSessionRoutes';",
        "export type Counts = import('@volant/shared/routes/sessionRoutes').BackgroundCounts;",
        "import { reportRoute } from '@volant/shared/routes/controlRoutes';",
        "import type { Route } from '@volant/shared/routes/route';",
        "import { h } from 'preact';",
        "import { join } from 'node:path';",
      ].join('\n'),
    );
    write('packages/core/src/a.ts', "import { join } from 'node:path';\n");

    expect(checkBoundaries(root)).toEqual([
      'packages/shared/src/a.ts imports node:fs: shared imports no Node module',
      'packages/shared/src/a.ts imports path: shared imports no Node module',
      'packages/domain/src/a.ts imports @volant/shared/routes/controlRoutes: domain declares no route or event, so it imports only types from a route file',
      'packages/domain/src/a.ts imports @volant/shared/routes/route: domain declares no route or event, so it imports no route, event or schema declaration module',
      'packages/domain/src/a.ts imports preact: domain imports only shared',
      'packages/domain/src/a.ts imports node:path: domain imports no Node module',
    ]);
  });

  it("accepts a module's links entry in the page's and the extension's entry files and refuses its server entry, and accepts any module in apps/server", () => {
    write('packages/web/src/entry.ts', "import { githubLinkKinds } from '@volant/github/links';\nimport { GithubCodeHost } from '@volant/github';\n");
    write('extensions/chrome/src/entry.ts', "import { githubLinkKinds } from '@volant/github/links';\nexport const load = () => import('@volant/claude/source');\n");
    write('extensions/firefox/src/entry.ts', "import { startBackground } from '../../chrome/src/background.js';\n");
    write('apps/server/src/main.ts', "import { claude } from '@volant/claude';\nimport { github } from '@volant/github';\n");

    const reason = "the page's and the extension's entry files import only a module's links entry, such as @volant/github/links";
    expect(checkBoundaries(root)).toEqual([
      `packages/web/src/entry.ts imports @volant/github: ${reason}`,
      `extensions/chrome/src/entry.ts imports @volant/claude/source: ${reason}`,
    ]);
  });

  it('refuses a relative path that leaves its layer or every workspace, and accepts one between two workspaces of one layer', () => {
    write('packages/domain/src/a.ts', "import { x } from '../../shared/src/x.js';\nimport { y } from './y.js';\n");
    write('packages/claude/src/a.ts', "import type { Store } from '../../server/src/db/store.js';\n");
    write('packages/web/src/a.ts', "import { t } from '../../../tools/t.mjs';\n");
    write('extensions/firefox/src/a.ts', "import { messages } from '../../chrome/src/bridge/messages.js';\n");
    write('packages/server/src/b.ts', "import { claude } from '../../claude';\n");

    expect(checkBoundaries(root)).toEqual([
      'packages/domain/src/a.ts imports ../../shared/src/x.js: a relative path does not leave its layer; import @volant/shared by name',
      'packages/server/src/b.ts imports ../../claude: a relative path does not leave its layer; import @volant/claude by name',
      'packages/web/src/a.ts imports ../../../tools/t.mjs: web imports nothing outside the workspaces',
      'packages/claude/src/a.ts imports ../../server/src/db/store.js: a relative path does not leave its layer; import @volant/server by name',
    ]);
  });

  it('refuses production code importing test code, by a relative path or a package subpath', () => {
    write('packages/domain/src/a.ts', "import { PROVIDERS } from './providers/test/providers.js';\nimport { b } from './b.js';\n");
    write('packages/server/src/a.ts', "import { PROVIDERS } from '@volant/domain/providers/test/providers';\n");

    expect(checkBoundaries(root)).toEqual([
      'packages/domain/src/a.ts imports ./providers/test/providers.js: production code imports no test code',
      'packages/server/src/a.ts imports @volant/domain/providers/test/providers: production code imports no test code',
    ]);
  });

  it("holds a module's links entry, and the files it imports, to shared and domain, and the module's other files to the module's layer", () => {
    write('packages/github/package.json', JSON.stringify({ name: '@volant/github', exports: { '.': { source: './src/index.ts' }, './links': { source: './src/links.ts' } } }));
    write('packages/github/src/links.ts', "import type { LinkKind } from '@volant/domain/contract/linkKind';\nimport { run } from '@volant/core/exec';\nimport { pull } from './pull.js';\n");
    write('packages/github/src/pull.ts', "import { HolderError } from '@volant/holder';\nimport { marks } from '@volant/shared/marks';\n");
    write('packages/github/src/index.ts', "import { run } from '@volant/core/exec';\nimport { HolderError } from '@volant/holder';\n");

    const reason = "the page and the extension bundle a module's links entry, so it and what it imports import only shared and domain";
    expect(checkBoundaries(root)).toEqual([
      `packages/github/src/links.ts imports @volant/core/exec: ${reason}`,
      `packages/github/src/pull.ts imports @volant/holder: ${reason}`,
    ]);
  });

  it('fails on a workspace that has no layer', () => {
    write('package.json', JSON.stringify({ workspaces: [...Object.keys(WORKSPACES), 'packages/notes'] }));
    write('packages/notes/package.json', JSON.stringify({ name: '@volant/notes' }));

    expect(checkBoundaries(root)).toEqual(['packages/notes has no layer; add it to LAYERS in tools/boundaries.mjs']);
  });

  it("holds tests to the module edge alone: a links entry anywhere, a module's code in the server's, domain's and its own tests", () => {
    write('packages/web/src/console/test/a.test.ts', "import { CLAUDE_TERMINAL } from '@volant/claude';\nimport { Store } from '@volant/server';\nimport { icons } from '@volant/core/list/icons';\n");
    write('packages/web/src/test/linkKinds.ts', "import { githubLinkKinds } from '@volant/github/links';\n");
    write('packages/core/test/a.test.ts', "import { claude } from '@volant/claude';\nimport { readFileSync } from 'node:fs';\n");
    write('packages/github/src/test/a.test.ts', "import { claude } from '@volant/claude';\nimport { githubLinkKinds } from '../../links.js';\n");
    write('packages/claude/src/test/a.test.ts', "import { githubLinkKinds } from '@volant/github/links';\nimport { view } from '../view.js';\n");
    write('packages/server/src/test/a.test.ts', "import { claude } from '@volant/claude';\nimport { github } from '@volant/github';\n");
    write('packages/domain/src/providers/test/providers.ts', "import { CLAUDE } from '../../../../claude/src/provider.js';\n");
    write('apps/server/test/a.test.ts', "import { claude } from '@volant/claude';\n");
    write('packages/web/test/helper.cjs', "const claude = require('../../claude');\n");

    expect(checkBoundaries(root)).toEqual([
      `packages/core/test/a.test.ts imports @volant/claude: ${TEST_ROOTS}`,
      `packages/web/src/console/test/a.test.ts imports @volant/claude: ${TEST_ROOTS}`,
      `packages/web/test/helper.cjs imports ../../claude: ${TEST_ROOTS}`,
      `packages/github/src/test/a.test.ts imports @volant/claude: ${TEST_ROOTS}`,
    ]);
  });

  it("holds a workspace's tooling outside src/ to the module edge alone, and not to its layer's edges or the names rule", () => {
    write(
      'packages/web/scripts/check.mjs',
      "import { claude } from '@volant/claude';\nimport { icons } from '@volant/core/list/icons';\nimport { t } from '../../../tools/t.mjs';\nexport const isClaude = (p) => p === 'claude';\nexport const icon = markOf('codex');\n",
    );
    write('packages/web/vitest.config.ts', "import { source } from '../../tools/vitest-source.js';\nexport const providers = ['claude', 'codex'] as const;\n");
    write('packages/claude/build.mjs', "export const self = (p) => p === 'claude';\n");
    write('apps/server/build.mjs', "import { claude } from '@volant/claude';\n");

    expect(checkBoundaries(root)).toEqual([`packages/web/scripts/check.mjs imports @volant/claude: ${ROOTS}`]);
  });

  it("refuses an implementation's name in production code outside the modules and the composition roots, with a constant from another workspace", () => {
    write('packages/domain/src/sources.ts', "export const ADHOC_SOURCE = 'adhoc';\n");
    write('packages/web/src/a.ts', "import { ADHOC_SOURCE } from '@volant/domain/sources';\nexport const adhoc = (source: string) => source !== ADHOC_SOURCE;\nexport const start = () => run('schedule');\n");
    write('packages/server/src/a.ts', "export const isCodex = (provider: string) => provider === 'codex';\n");
    write('packages/claude/src/a.ts', "export const self = (p: string) => p === 'claude' && run('codex');\n");
    write('apps/server/src/a.ts', "export const isGithub = (p: string) => p === 'github' && run('claude');\n");
    write('packages/web/src/entry.ts', "export const isGithub = (p: string) => p === 'github';\n");
    write('packages/web/src/test/a.test.ts', "export const isGithub = (p: string) => p === 'github' && run('claude');\n");

    expect(checkBoundaries(root)).toEqual([
      'packages/server/src/a.ts:1: names an implementation outside the modules (comparison): provider === \'codex\'',
      'packages/web/src/a.ts:2: names an implementation outside the modules (comparison): source !== ADHOC_SOURCE',
      "packages/web/src/a.ts:3: names an implementation outside the modules (argument): 'schedule'",
    ]);
  });
});

describe('namePlaces', () => {
  const places = (text: string, path = 'a.ts') =>
    namePlaces(parse(path, text), new Map([['ADHOC_SOURCE', 'adhoc'], ['CLAUDE_ID', 'claude']])).map((p: { what: string; text: string }) => `${p.what}: ${p.text}`);

  it('finds comparisons, cases, unions and flag tests of names and flags', () => {
    const text = [
      "if (session.codeMode === true && session.execution !== 'app-server') run();",
      "switch (source) { case 'github': break; case 'local': break; }",
      "type Provider = 'claude' | 'codex';",
      "export const PROVIDERS = ['claude', 'codex'] as const;",
      "if (['adhoc', 'schedule'].includes(source)) skip();",
      'if (!(held.withoutCodeMode)) resume();',
      'const shown = codeMode ? 1 : 2;',
      'if (source == ADHOC_SOURCE) skip();',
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

  it('finds a name passed as a literal argument to a call or a constructor, with or without a type assertion', () => {
    const text = ["start('claude');", 'providers.get(`codex`);', "new Host('github', 1);", "send(('zoho'));", "run({ execution: 'app-server' }, 'app-server');", "open('adhoc');", "open('schedule' as const);", "open('claude' satisfies string);"].join('\n');

    expect(places(text)).toEqual(["argument: 'claude'", 'argument: `codex`', "argument: 'github'", "argument: ('zoho')", "argument: 'app-server'", "argument: 'adhoc'", "argument: 'schedule' as const", "argument: 'claude' satisfies string"]);
  });

  it('finds nothing for names that are not compared or passed as a literal, or for a constant that holds one passed as an argument', () => {
    const text = [
      "const provider = 'claude';",
      "const sessions = { provider: 'codex', codeMode: false, execution: null };",
      "// provider === 'claude'",
      "const note = \"provider === 'claude'\";",
      "type Kind = 'local' | 'remote';",
      "if (provider === 'other') run();",
      'const mode = session.codeMode;',
      "send({ codeMode: session.codeMode, execution: 'app-server' });",
      "entryPages('schedules', names);",
      'open(CLAUDE_ID, ADHOC_SOURCE);',
      "const load = () => import('claude');",
      "log('claude session');",
    ].join('\n');

    expect(places(text)).toEqual([]);
  });

  it('parses JSX in a .tsx file', () => {
    expect(places("export const A = () => <div>{provider === 'codex' ? 'Codex' : 'Claude'}</div>;", 'a.tsx')).toEqual(["comparison: provider === 'codex'"]);
  });
});
