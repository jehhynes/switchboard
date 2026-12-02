import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptShots } from '../appearance-accept.mjs';
import { RUNS, runsFor } from '../appearance-runs.mjs';
import { encodePng, hashPng, type Image } from '../png.mjs';

const ALL = RUNS.map((run) => run.name);
const HISTORY = ['history-ended', 'history-turn', 'history-waiting', 'history-filter'];

describe('the runs a change affects', () => {
  it('runs nothing for files the page and the checks do not load', () => {
    const files = ['apps/hub/src/main.ts', 'packages/hub/src/flow.ts', 'packages/claude/src/sessions/runner.ts', 'docs/testing.md', 'tools/verify.mjs'];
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
      'packages/web/src/page.css',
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
    const choice = runsFor(['apps/hub/src/main.ts', 'packages/web/src/conversation/replyFade.ts', 'packages/web/src/connection/connection.ts']);

    expect(choice.runs).toEqual(['offline', 'fade']);
    expect(choice.files).toEqual([
      { file: 'apps/hub/src/main.ts', runs: [] },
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

describe('accepting shots', () => {
  const image = (shade: number): Image => ({ width: 2, height: 1, pixels: Buffer.from([shade, 0, 0, 255, 0, shade, 0, 255]) });
  const about = { commit: 'aaaa111', platform: 'win32', browser: 'Chrome/1.0', fonts: ['Segoe UI', 'Consolas'] };
  const OLD = image(10);
  const NEW = image(200);
  let root: string;
  let manifest: string;

  const put = (file: string, body: string | Buffer): void => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
  };
  const json = (file: string): any => JSON.parse(readFileSync(file, 'utf8'));
  const snapshot = (): string[] => [manifest, join(root, 'baseline', 'manifest.json'), join(root, 'baseline', 'fade', 'dark-phone-reply.png')].map((file) => (existsSync(file) ? readFileSync(file, 'hex') : ''));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'appearance-'));
    manifest = join(root, 'appearance.json');
    const baselineShots = { 'fade/dark-phone-reply.png': hashPng(OLD), 'shell/light-phone-list.png': hashPng(OLD) };

    put(manifest, JSON.stringify({ ...about, shots: baselineShots }, null, 2) + '\n');
    put(join(root, 'baseline', 'manifest.json'), JSON.stringify({ ...about, shots: baselineShots }, null, 2) + '\n');
    put(join(root, 'baseline', 'fade', 'dark-phone-reply.png'), encodePng(OLD));
    put(join(root, 'baseline', 'shell', 'light-phone-list.png'), encodePng(OLD));
    put(
      join(root, 'current', 'manifest.json'),
      JSON.stringify({ ...about, commit: 'bbbb222', runs: { fade: 'passed' }, shots: { 'fade/dark-phone-reply.png': hashPng(NEW), 'fade/dark-phone-added.png': hashPng(NEW) } }),
    );
    put(join(root, 'current', 'fade', 'dark-phone-reply.png'), encodePng(NEW));
    put(join(root, 'current', 'fade', 'dark-phone-added.png'), encodePng(NEW));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const accept = (shots: string[], reason: string | null = 'The reply’s fade starts lower.') => acceptShots({ root, manifest, shots, reason, date: '2026-12-01' });

  it('copies the current image into the baseline, so it then compares equal, and records the hash and why', () => {
    expect(accept(['fade/dark-phone-reply.png'])).toBe(true);

    expect(readFileSync(join(root, 'baseline', 'fade', 'dark-phone-reply.png'))).toEqual(readFileSync(join(root, 'current', 'fade', 'dark-phone-reply.png')));
    const record = json(manifest);

    expect(record.shots).toEqual({ 'fade/dark-phone-reply.png': hashPng(NEW), 'shell/light-phone-list.png': hashPng(OLD) });
    expect(json(join(root, 'baseline', 'manifest.json')).shots).toEqual(record.shots);
    expect(record.accepted).toEqual([{ shot: 'fade/dark-phone-reply.png', reason: 'The reply’s fade starts lower.', commit: 'bbbb222', date: '2026-12-01' }]);
    expect(record.commit).toBe('aaaa111');
    expect(readFileSync(join(root, 'baseline', 'shell', 'light-phone-list.png'))).toEqual(encodePng(OLD));
  });

  it('adds a shot only the current run has, in name order, and keeps earlier acceptances', () => {
    accept(['fade/dark-phone-reply.png'], 'First.');
    accept(['fade/dark-phone-added.png'], 'Second.');
    const record = json(manifest);

    expect(Object.keys(record.shots)).toEqual(['fade/dark-phone-added.png', 'fade/dark-phone-reply.png', 'shell/light-phone-list.png']);
    expect(Object.keys(json(join(root, 'baseline', 'manifest.json')).shots)).toEqual(Object.keys(record.shots));
    expect(record.accepted.map((one: { reason: string }) => one.reason)).toEqual(['First.', 'Second.']);
  });

  it('records a shot named twice once', () => {
    accept(['fade/dark-phone-reply.png', 'fade/dark-phone-reply.png']);

    expect(json(manifest).accepted).toHaveLength(1);
  });

  it('changes only appearance.json when there are no local baseline images', () => {
    rmSync(join(root, 'baseline'), { recursive: true });

    expect(accept(['fade/dark-phone-reply.png'])).toBe(false);
    expect(json(manifest).shots['fade/dark-phone-reply.png']).toBe(hashPng(NEW));
    expect(existsSync(join(root, 'baseline'))).toBe(false);
  });

  const reply = ['fade/dark-phone-reply.png'];
  const refusals: [string, () => void, string[], string | null, RegExp][] = [
    ['no reason', () => {}, reply, null, /--reason/],
    ['a blank reason', () => {}, reply, '  ', /--reason/],
    ['no shot', () => {}, [], 'Why.', /Name each shot/],
    ['an unknown shot', () => {}, [...reply, 'fade/nothing.png'], 'Why.', /No shot named fade\/nothing\.png/],
    ['a shot with no current image', () => {}, ['shell/light-phone-list.png'], 'Why.', /No current image of shell\/light-phone-list\.png/],
    ['a shot an earlier capture left but the last one did not take', () => put(join(root, 'current', 'shell', 'light-phone-list.png'), encodePng(NEW)), ['shell/light-phone-list.png'], 'Why.', /No current image of shell\/light-phone-list\.png/],
    ['an image that does not decode, after one that does', () => put(join(root, 'current', 'fade', 'dark-phone-added.png'), 'not a png'), [...reply, 'fade/dark-phone-added.png'], 'Why.', /./],
    ['a shot from a run whose checks failed', () => put(join(root, 'current', 'manifest.json'), JSON.stringify({ ...about, runs: { fade: 'failed' }, shots: { 'fade/dark-phone-reply.png': hashPng(NEW) } })), reply, 'Why.', /fade run that took fade\/dark-phone-reply\.png did not pass/],
    ['a shot from a capture that recorded no run results', () => put(join(root, 'current', 'manifest.json'), JSON.stringify({ ...about, shots: { 'fade/dark-phone-reply.png': hashPng(NEW) } })), reply, 'Why.', /did not pass/],
    ['no current run', () => rmSync(join(root, 'current'), { recursive: true }), reply, 'Why.', /run the comparison first/],
    ['current shots from another browser', () => put(join(root, 'current', 'manifest.json'), JSON.stringify({ ...about, browser: 'Chrome/2.0', shots: {} })), reply, 'Why.', /browser Chrome\/2\.0/],
    ['current shots with other fonts', () => put(join(root, 'current', 'manifest.json'), JSON.stringify({ ...about, fonts: ['Arial'], shots: {} })), reply, 'Why.', /fonts Arial/],
    ['local baseline images that are not appearance.json’s', () => put(join(root, 'baseline', 'manifest.json'), JSON.stringify({ ...about, shots: {} })), reply, 'Why.', /is not the baseline/],
  ];

  it.each(refusals)('refuses %s and changes nothing', (_, setup, shots, reason, message) => {
    setup();
    const before = snapshot();

    expect(() => accept(shots, reason)).toThrow(message);
    expect(snapshot()).toEqual(before);
  });
});
