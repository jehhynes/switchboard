// The runs appearance.mjs captures, and which of them a set of changed files affects (testing.md § Appearance baseline).

/** Each check run and its arguments; its shots go to a folder of its name. */
export const RUNS = [
  { name: 'shell', script: 'check-shell.mjs', args: [] },
  ...['ended', 'turn', 'waiting', 'filter'].map((one) => ({ name: 'history-' + one, script: 'check-shell.mjs', args: ['--views', 'history', '--history-case', one] })),
  { name: 'offline', script: 'check-offline.mjs', args: [] },
  { name: 'fade', script: 'check-fade.mjs', args: [] },
];

const ALL = RUNS.map((run) => run.name);

/** What the page bundles or the checks read: these workspaces, and the root files that set their builds' dependencies and settings. */
const PAGE_FOLDERS = ['packages/web/', 'packages/core/', 'packages/protocol/', 'packages/conversation/'];
const PAGE_FILES = ['package.json', 'package-lock.json', 'tsconfig.base.json'];
/** Files in those folders that neither the page nor the checks load. */
const NOT_LOADED = [/\/test\//, /\.md$/, /\/vitest\.config\.ts$/, /\/tsconfig\.test\.json$/, /^packages\/web\/appearance\.json$/, /^packages\/web\/check-console\.mjs$/];
/** Files only some runs exercise, as testing.md § Required checks maps them; every other page file affects every run. */
const SOME_RUNS = {
  'packages/web/check-shell.mjs': ALL.filter((name) => name === 'shell' || name.startsWith('history-')),
  'packages/web/src/replyFade.ts': ['fade'],
  'packages/web/check-fade.mjs': ['fade'],
  'packages/web/src/connection.ts': ['offline'],
  'packages/web/src/sw.ts': ['offline'],
  'packages/web/src/swEntry.ts': ['offline'],
  'packages/web/src/boot.js': ['offline'],
  'packages/web/check-offline.mjs': ['offline'],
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
