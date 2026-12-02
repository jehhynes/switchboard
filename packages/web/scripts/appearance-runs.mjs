// The runs appearance.mjs captures, and which of them a set of changed files affects (testing.md § Appearance baseline).

/**
 * Each check run, its shots in a folder of its name, and its parts: the processes that capture it at once, each with its arguments and its
 * own browser. The shell run, the longest by far, captures each scheme at each size in a part of its own.
 */
export const RUNS = [
  {
    name: 'shell',
    script: 'check-page-layout.mjs',
    parts: ['dark', 'light'].flatMap((scheme) => ['iphone-portrait', 'iphone-landscape', 'ipad', 'desktop'].map((size) => ({ name: scheme + '-' + size, args: ['--schemes', scheme, '--sizes', size] }))),
  },
  ...['ended', 'turn', 'waiting', 'filter'].map((one) => ({ name: 'history-' + one, script: 'check-page-layout.mjs', parts: [{ name: 'all', args: ['--views', 'history', '--history-case', one] }] })),
  { name: 'offline', script: 'check-connection-recovery.mjs', parts: [{ name: 'main', args: ['--skip', 'sizes'] }, { name: 'sizes', args: ['--only', 'sizes'] }] },
  { name: 'fade', script: 'check-reply-fade.mjs', parts: [{ name: 'all', args: [] }] },
  { name: 'console', script: 'check-console.mjs', parts: [{ name: 'all', args: [] }] },
];

const ALL = RUNS.map((run) => run.name);

/** What the page bundles or the checks read: these workspaces, and the root files that set their builds' dependencies and settings. */
const PAGE_FOLDERS = ['packages/web/', 'packages/core/', 'packages/protocol/', 'packages/conversation/'];
const PAGE_FILES = ['package.json', 'package-lock.json', 'tsconfig.base.json'];
/** Files in those folders that neither the page nor the checks load. */
const NOT_LOADED = [/\/test\//, /\.md$/, /\/vitest\.config\.ts$/, /\/tsconfig\.test\.json$/, /^packages\/web\/appearance\.json$/];
/** Files only some runs exercise, as testing.md § Required checks maps them; every other page file affects every run. */
const SOME_RUNS = {
  'packages/web/scripts/check-page-layout.mjs': ALL.filter((name) => name === 'shell' || name.startsWith('history-')),
  'packages/web/src/conversation/replyFade.ts': ['fade'],
  'packages/web/scripts/check-reply-fade.mjs': ['fade'],
  'packages/web/src/connection/connection.ts': ['offline'],
  'packages/web/src/pwa/sw.ts': ['offline'],
  'packages/web/src/pwa/swEntry.ts': ['offline'],
  'packages/web/src/pwa/boot.js': ['offline'],
  'packages/web/scripts/check-connection-recovery.mjs': ['offline'],
  'packages/web/scripts/check-console.mjs': ['console'],
};

/** The runs each changed file affects, by its path from the repository root, and the runs any of them affects, in RUNS' order. */
export function runsFor(files) {
  const each = files.map((file) => {
    const path = file.replaceAll('\\', '/');
    const loaded = (PAGE_FILES.includes(path) || PAGE_FOLDERS.some((folder) => path.startsWith(folder))) && !NOT_LOADED.some((rule) => rule.test(path));

    return { file: path, runs: loaded ? (SOME_RUNS[path] ?? ALL) : [] };
  });

  return { runs: ALL.filter((name) => each.some((one) => one.runs.includes(name))), files: each };
}
