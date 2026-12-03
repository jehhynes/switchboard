import { describe, it, expect, vi } from 'vitest';
import { folderEntries, ignoredSet, isIgnored, newTree } from '../repositoryModel.js';
describe('repository helpers', () => {
  it('lists a folder’s folders and files, each sorted', () => {
    expect(folderEntries(['b.ts', 'src/a.ts', 'src/z/y.ts', 'a.md', 'docs/x.md'], '')).toEqual({ dirs: ['docs', 'src'], files: ['a.md', 'b.ts'] });
    expect(folderEntries(['src/a.ts', 'src/z/y.ts'], 'src')).toEqual({ dirs: ['src/z'], files: ['src/a.ts'] });
  });

  it('reads a path ending in / as a folder, never as an entry of itself', () => {
    expect(folderEntries(['out/', 'out/reports/', 'out/reports/r.md', 'a.log'], '')).toEqual({ dirs: ['out'], files: ['a.log'] });
    expect(folderEntries(['out/', 'out/reports/', 'out/reports/r.md'], 'out')).toEqual({ dirs: ['out/reports'], files: [] });
  });

  it('marks an ignored file, an ignored folder and everything under one as ignored, and nothing else', () => {
    const state = { ...newTree(), tree: { scopeGen: 1, paths: ['src/a.ts'], ignored: ['out/', 'src/a.log'], more: false } };

    state.ignored.set('out', ['out/deep/']);

    const known = ignoredSet(state);

    expect(['out', 'out/deep', 'out/deep/x.md', 'src/a.log'].every((path) => isIgnored(known, path))).toBe(true);
    expect(['src', 'src/a.ts', 'outer/x', 'src/a.logs'].some((path) => isIgnored(known, path))).toBe(false);
  });
});

import { fileKind, fileNote } from '../repositoryModel.js';


  it('FileKind_RecordingOrVideoSentAsBytes_PlaysAsTheFileTabDoes', () => {
    const data = (path: string, media: string | null, contents: string | null = null) => ({ path, side: 'disk' as const, contents, binary: contents === null, tooLarge: false, media });

    expect(fileKind(data('a.mp3', 'audio/mpeg'))).toBe('audio');
    expect(fileKind(data('a.mp4', 'video/mp4'))).toBe('video');
    expect(fileKind(data('a.png', 'image/png'))).toBe('image');
    expect(fileKind(data('a.mp4', null))).toBe('code');
    expect(fileNote({ state: 'ok', version: '1', etag: null, data: data('a.mp3', 'audio/mpeg') })).toBeNull();
    expect(fileNote({ state: 'ok', version: '1', etag: null, data: data('a.mp4', null) })).toBe('Binary file not shown.');
  });

import { treePinned } from '../repositoryModel.js';
import { repositoryFixtures, STACK, session, UNCOMMITTED } from './repositoryFixtures.js';


  it('pins the tree from 1,100 px, never under 720 px, and as the device chose between', () => {
    expect(treePinned(1200, null)).toBe(true);
    expect(treePinned(900, null)).toBe(false);
    expect(treePinned(900, '1')).toBe(true);
    expect(treePinned(1400, '0')).toBe(false);
    expect(treePinned(600, '1')).toBe(false);
    // A phone in landscape is wider than the flyout's limit, yet never pins.
    expect(treePinned(1200, '1', true)).toBe(false);
  });
describe('repository reads', () => {
  const fixture = repositoryFixtures();


  it('keeps the refreshed uncommitted list when changes answers before the tree', async () => {
    fixture.start();
    await fixture.openTab();
    const old = { ...UNCOMMITTED, rows: [{ ...UNCOMMITTED.rows[0]!, path: 'old.ts' }] };
    const fresh = { ...UNCOMMITTED, rows: [{ ...UNCOMMITTED.rows[0]!, path: 'new.ts' }] };
    fixture.changesAnswers.push(old);
    fixture.root.querySelector<HTMLElement>('[data-action="tree-range"][data-from="HEAD"][data-to="worktree"]')!.click();
    await fixture.flush();
    await fixture.flush();
    const paths = () => [...fixture.tree().querySelectorAll<HTMLElement>('[data-action="tree-file-change"]')].map((row) => row.dataset['path']);
    expect(paths()).toEqual(['old.ts']);

    let release!: () => void;
    fixture.treeGates.push(new Promise<void>((resolve) => { release = resolve; }));
    fixture.changesAnswers.push(fresh);
    fixture.root.querySelector<HTMLElement>('[data-action="changes-refresh"]')!.click();
    try {
      await fixture.flush();
      await fixture.flush();
      expect(paths()).toEqual(['new.ts']);
    } finally {
      release();
    }
    await fixture.flush();
    await fixture.flush();
    expect(paths()).toEqual(['new.ts']);
  });

  it("keeps a newer tree read's answer when an older one answers after it", async () => {
    let release: () => void = () => {};

    const { source } = fixture.start();

    await fixture.openTab();
    fixture.stackAnswers.push({ ...STACK, repo: 'older' }, { ...STACK, repo: 'newer' });
    fixture.stackGates.push(new Promise<void>((resolve) => (release = resolve)), undefined);
    fixture.root.querySelector<HTMLElement>('[data-action="changes-refresh"]')!.click();
    // A turn's end reads again while Refresh's read is on its way.
    source.emit('session', { session: { ...session, state: 'running' } });
    source.emit('session', { session: { ...session, state: 'idle' } });
    await fixture.flush();
    await fixture.flush();
    expect(fixture.tree().querySelector('.tree-repo-name')!.textContent).toBe('newer');
    release();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.tree().querySelector('.tree-repo-name')!.textContent).toBe('newer');
  });

  it('asks for the stack once more while the stack was pending', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    fixture.stackAnswers.push({ ...STACK, pending: true, notice: null });
    fixture.start();
    fixture.root.querySelector<HTMLElement>('.changes-tab')!.click();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/stack'))).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/stack'))).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/stack'))).toHaveLength(2);
  });
});
