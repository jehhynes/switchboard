import { rendered } from '../../test/rendered.js';
import { describe, it, expect, vi } from 'vitest';
import { act } from 'preact/test-utils';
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


  it('plays a recording or video sent as bytes as the file tab does', () => {
    const data = (path: string, media: string | null, contents: string | null = null) => ({ path, side: 'disk' as const, contents, binary: contents === null, tooLarge: false, media });

    expect(fileKind(data('a.mp3', 'audio/mpeg'))).toBe('audio');
    expect(fileKind(data('a.mp4', 'video/mp4'))).toBe('video');
    expect(fileKind(data('a.png', 'image/png'))).toBe('image');
    expect(fileKind(data('a.mp4', null))).toBe('code');
    expect(fileNote({ state: 'ok', version: '1', etag: null, data: data('a.mp3', 'audio/mpeg') })).toBeNull();
    expect(fileNote({ state: 'ok', version: '1', etag: null, data: data('a.mp4', null) })).toBe('Binary file not shown.');
  });

import { treePinned } from '../repositoryModel.js';
import { PEEKS_KEPT } from '../repositoryModel.js';
import { repositoryFixtures, STACK, session, scope, UNCOMMITTED, C2, C3, NOW } from './repositoryFixtures.js';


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
    await fixture.start();
    await fixture.openTab();
    const old = { ...UNCOMMITTED, rows: [{ ...UNCOMMITTED.rows[0]!, path: 'old.ts' }] };
    const fresh = { ...UNCOMMITTED, rows: [{ ...UNCOMMITTED.rows[0]!, path: 'new.ts' }] };
    fixture.changesAnswers.push(old);
    fixture.root.querySelector<HTMLElement>('[data-action="tree-range"][data-from="HEAD"][data-to="worktree"]')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    const paths = () => [...fixture.tree().querySelectorAll<HTMLElement>('[data-action="tree-file-change"]')].map((row) => row.dataset['path']);
    expect(paths()).toEqual(['old.ts']);

    let release!: () => void;
    fixture.treeGates.push(new Promise<void>((resolve) => { release = resolve; }));
    fixture.changesAnswers.push(fresh);
    fixture.root.querySelector<HTMLElement>('[data-action="changes-refresh"]')!.click();
    await rendered();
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

    const { source } = await fixture.start();

    await fixture.openTab();
    fixture.stackAnswers.push({ ...STACK, repo: 'older' }, { ...STACK, repo: 'newer' });
    fixture.stackGates.push(new Promise<void>((resolve) => (release = resolve)), undefined);
    fixture.root.querySelector<HTMLElement>('[data-action="changes-refresh"]')!.click();
    await rendered();
    // A turn's end reads again while Refresh's read is on its way.
    source.emit('session', { session: { ...session, state: 'running' } });
    await rendered();
    source.emit('session', { session: { ...session, state: 'idle' } });
    await rendered();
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
    await fixture.start();
    fixture.root.querySelector<HTMLElement>('.changes-tab')!.click();
    await rendered();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/stack'))).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/stack'))).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/stack'))).toHaveLength(2);
  });

  /** Leaves the page's conversation for another work item's, as the page does when the operator opens one. */
  const leave = async (source: { emit(type: string, data: unknown): void }) => {
    const other = { ...scope(), scopeGen: 4, workItemId: 2, workItem: { ...scope().workItem!, workItemId: 2 } };

    source.emit('scope', { scope: other });
    await rendered();
    source.emit('hello', { key: 'pk', groups: [], scope: other, sessions: [session], items: [], more: false, status: null, artifacts: [], unread: 0 });
    await rendered();
  };

  it("drops a commit's files read for the conversation the page left, though the next opens the same commit", async () => {
    let release: () => void = () => {};
    const { source } = await fixture.start();
    const commit = 'query the match pool by exact distance';

    await fixture.openTab();
    fixture.changesAnswers.push({ ...UNCOMMITTED, from: C2, to: C3, rows: [{ ...UNCOMMITTED.rows[0]!, path: 'left.ts' }] });
    fixture.changesGates.push(new Promise<void>((done) => (release = done)));
    fixture.row(commit).querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await leave(source);
    await fixture.openTab();

    const before = fixture.listGets().length;

    fixture.changesGates.push(new Promise<void>(() => {}));
    fixture.row(commit).querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.listGets().slice(before)).toEqual([`/v1/conversation/changes?pageKey=pk&from=${C2}&to=${C3}`]);
    release();
    await fixture.handled((url) => url.endsWith(`&from=${C2}&to=${C3}`));
    expect(fixture.row('left.ts')).toBeUndefined();
  });

  it("drops a tree read for the conversation the page left, which answers before the next conversation's read", async () => {
    let release: () => void = () => {};
    // On a narrow page the tabs are the conversation's, so none opens, and reads, on its own after the page follows another work item.
    const { source } = await fixture.start(800);
    const treeRead = (url: string) => url === '/v1/conversation/tree?pageKey=pk';

    fixture.treeGates.push(new Promise<void>((done) => (release = done)), new Promise<void>(() => {}));
    fixture.treeAnswers.push({ status: 200, body: { scopeGen: 3, paths: ['left.ts'], ignored: [], more: false } });
    await fixture.openFilesTab();
    await leave(source);
    release();
    await fixture.handled(treeRead);
    expect(fixture.gets.filter(treeRead)).toHaveLength(1);
    await fixture.openFilesTab();
    expect(fixture.gets.filter(treeRead)).toHaveLength(2);
    expect(fixture.row('left.ts')).toBeUndefined();
    expect(fixture.root.querySelector('.files-view .changes-tree')!.textContent).toContain('Reading the files…');
  });

  it("keeps the files of the commits opened last, up to its limit, reading an older one's again when it opens", async () => {
    const shas = Array.from({ length: PEEKS_KEPT + 1 }, (_, at) => String(at).padStart(2, '0').repeat(20));
    const infos = shas.map((one, at) => ({ sha: one, parent: shas[at + 1] ?? C2, subject: `commit ${at}`, authored: NOW - 3600, committed: NOW - 3600, files: ['a.ts'] }));

    fixture.stackAnswers.push({ ...STACK, commitIds: shas, infos });
    await fixture.start();
    await fixture.openTab();

    const toggle = async (at: number) => {
  fixture.row(`commit ${at}`).querySelector<HTMLElement>('.tree-row')!.click();
  await rendered();
};
    const reads = (at: number) => fixture.listGets().filter((url) => url.endsWith(`&to=${shas[at]}`)).length;

    for (let at = 0; at <= PEEKS_KEPT; at++) {
      await toggle(at);
      await fixture.flush();
      await toggle(at);
    }

    // The second opened is the oldest kept; the first was given up.
    await toggle(1);
    await fixture.flush();
    expect(reads(1)).toBe(1);
    await toggle(0);
    await fixture.flush();
    expect(reads(0)).toBe(2);
  });

  it("shows the newer search's matches when an older search answers after it", async () => {
    let release: () => void = () => {};
    const found = (path: string) => ({ scopeGen: 3, files: [{ path, matches: [{ line: 1, text: path }] }], more: false });

    await fixture.start();
    await fixture.openFilesTab();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    fixture.searchAnswers.push({ body: found('older.ts'), gate: new Promise<void>((done) => (release = done)) }, { body: found('newer.ts') });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = 'old';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-option="text"]')!.click());
    await rendered();
    vi.useRealTimers();
    await fixture.flush();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-option="matchCase"]')!.click());
    await rendered();
    await vi.waitFor(() => expect(fixture.rows().map(([label]) => label)).toEqual(['newer.ts', 'newer.ts']));
    release();
    await fixture.handled((url) => url.startsWith('/v1/conversation/search') && url.includes('&case=0'));
    expect(fixture.rows().map(([label]) => label)).toEqual(['newer.ts', 'newer.ts']);
  });

  it('filters the Files tab by name, with any option, without asking the server to search the text', async () => {
    await fixture.start();
    await fixture.openFilesTab();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = 'pool';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    vi.advanceTimersByTime(1000);
    vi.useRealTimers();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-action="tree-options"]')!.click());
    await rendered();
    act(() => fixture.tree().querySelector<HTMLElement>('[data-option="matchCase"]')!.click());
    await rendered();
    await fixture.flush();
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/search'))).toEqual([]);
    expect(fixture.rows().slice(1).map(([label]) => label)).toEqual(['pool.ts', 'pool.bench.ts']);
  });

  it("reads the worktree's files again when the Files tab shows after a refused read", async () => {
    const refused = { status: 500, body: { error: 'git did not answer.' } };

    fixture.treeAnswers.push(refused, refused);
    await fixture.start();
    await fixture.openFilesTab();
    expect(fixture.row('README.md')).toBeUndefined();
    fixture.root.querySelector<HTMLElement>('[data-side="console"]')!.click();
    await rendered();
    await fixture.openFilesTab();
    expect(fixture.row('README.md')).toBeDefined();
  });
});
