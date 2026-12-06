import { describe, expect, it } from 'vitest';
import { RUNS, runsFor } from '../appearance-runs.mjs';

const ALL = RUNS.map((run) => run.name);
const HISTORY = ['history-ended', 'history-turn', 'history-waiting', 'history-filter'];

describe('the runs a change affects', () => {
  it('runs nothing for files the page and the checks do not load', () => {
    const files = ['apps/server/src/main.ts', 'packages/server/src/flow.ts', 'packages/claude/src/sessions/runner.ts', 'docs/testing.md', 'tools/verify.mjs'];
    const choice = runsFor(files);

    expect(choice.runs).toEqual([]);
    expect(choice.files).toEqual(files.map((file) => ({ file, runs: [] })));
  });

  it('runs nothing for the page workspaces’ tests, Markdown, test configs and the baseline record', () => {
    const files = [
      'packages/web/src/conversation/test/replyFade.test.ts',
      'packages/web/test/fixtures/sample.json',
      'packages/core/src/list/test/icons.test.ts',
      'packages/conversation/test/slices.test.ts',
      'packages/web/README.md',
      'packages/web/vitest.config.ts',
      'packages/core/tsconfig.test.json',
      'packages/web/appearance.json',
    ];

    expect(runsFor(files).runs).toEqual([]);
  });

  it('splits the shell run into one part for each scheme at each size, none twice', () => {
    const shell = RUNS.find((run) => run.name === 'shell')!;
    const pairs = shell.parts.map((part) => part.args.join(' '));

    expect(new Set(pairs).size).toBe(pairs.length);
    expect(pairs.sort()).toEqual(['dark', 'light'].flatMap((scheme) => ['desktop', 'ipad', 'iphone-landscape', 'iphone-portrait'].map((size) => '--schemes ' + scheme + ' --sizes ' + size)).sort());
  });

  it('runs only the console run for check-console.mjs', () => {
    expect(runsFor(['packages/web/scripts/check-console.mjs']).runs).toEqual(['console']);
  });

  it('runs only the fade run for replyFade.ts or check-reply-fade.mjs', () => {
    expect(runsFor(['packages/web/src/conversation/replyFade.ts']).runs).toEqual(['fade']);
    expect(runsFor(['packages/web/scripts/check-reply-fade.mjs']).runs).toEqual(['fade']);
  });

  it('runs only the offline run for the connection, the service worker and the boot screen', () => {
    for (const file of ['src/connection/connection.ts', 'src/pwa/sw.ts', 'src/pwa/swEntry.ts', 'src/pwa/boot.js', 'scripts/check-connection-recovery.mjs']) {
      expect(runsFor(['packages/web/' + file]).runs).toEqual(['offline']);
    }
  });

  it('runs the shell and History runs, but not offline or fade, for check-page-layout.mjs', () => {
    expect(runsFor(['packages/web/scripts/check-page-layout.mjs']).runs).toEqual(['shell', ...HISTORY]);
  });

  it('runs every run for a shared file', () => {
    const shared = [
      'packages/web/src/shell/shell.css',
      'packages/web/src/theme.css',
      'packages/web/src/main.ts',
      'packages/web/src/conversation/timeline.tsx',
      'packages/web/scripts/screenshot-environment.mjs',
      'packages/web/build.mjs',
      'packages/core/src/list/icons.ts',
      'packages/core/icons/f700-hourglass.svg',
      'packages/protocol/src/index.ts',
      'packages/conversation/src/slices.ts',
      'package-lock.json',
      'package.json',
      'tsconfig.base.json',
    ];

    for (const file of shared) expect(runsFor([file]).runs, file).toEqual(ALL);
  });

  it('runs every run for a page file the map does not name', () => {
    expect(runsFor(['packages/web/src/somethingNew.ts']).runs).toEqual(ALL);
  });

  it('joins each file’s runs in the order the runs capture, and names each file’s own runs', () => {
    const choice = runsFor(['apps/server/src/main.ts', 'packages/web/src/conversation/replyFade.ts', 'packages/web/src/connection/connection.ts']);

    expect(choice.runs).toEqual(['offline', 'fade']);
    expect(choice.files).toEqual([
      { file: 'apps/server/src/main.ts', runs: [] },
      { file: 'packages/web/src/conversation/replyFade.ts', runs: ['fade'] },
      { file: 'packages/web/src/connection/connection.ts', runs: ['offline'] },
    ]);
  });

  it('reads Windows path separators as git’s', () => {
    expect(runsFor(['packages\\web\\src\\conversation\\replyFade.ts']).runs).toEqual(['fade']);
  });

  it('runs nothing when no file changed', () => {
    expect(runsFor([])).toEqual({ runs: [], files: [] });
  });
});
