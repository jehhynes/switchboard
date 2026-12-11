import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { patchLines } from '../changes.js';
import { quoteText } from '../../files/fileView.js';
import { treePinned, folderEntries, ignoredSet, isIgnored, newTree } from '../../files/repositoryModel.js';
import type { ChangesList, StackData, StackLink } from '@volant/shared/routes/changeRoutes';
import { linkInfo } from '../changesTree.js';
import type { DiffModule } from '../../diff/types.js';
import { startPage } from '../../main.js';
import { fullTime } from '../../shell/formatTime.js';
import { setUseCommitterDate, usesCommitterDate } from '../commitDate.js';
import { rendered } from '../../test/rendered.js';
import { serverAnswer } from '../../test/pageFixtures.js';

import { FakeSource, sha, BASE, C1, C2, C3, FORK, NOW, COMMITS, LIST, UNCOMMITTED, link, STACK, session, scope, repositoryFixtures } from '../../files/test/repositoryFixtures.js';
describe('tree helpers', () => {

  it("says a base's commits, behind count, pull request and why it is not measured", () => {
    expect(linkInfo(link({ pr: { number: 200, state: 'merged', url: '' }, upstreamMissing: true }))).toBe('1 commit · behind 3 · #200 merged · upstream missing · from local history');
    expect(linkInfo(link({ relation: 'above', lacks: 2, labels: [], notInClone: true }))).toBe("lacks 2 of this branch's commits · not in this clone");
  });

  it('quotes lines with their file, side and revision, from a whole side or the patch', () => {
    expect(quoteText('a.ts', 2, 3, 'new', 'on disk', ['b', 'c'])).toBe('`a.ts:2-3` (new side, on disk):\n```\nb\nc\n```\n');
    expect(quoteText('a.ts', 4, 4, null, null, ['```'])).toBe('`a.ts:4`:\n````\n```\n````\n');

    const patch = { path: 'a.ts', status: 'M', patch: 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -10,3 +10,3 @@\n keep\n-old\n+new\n tail\n', old: null, new: null, binary: false, tooLarge: null };

    expect(patchLines(patch, 'new', 11, 12)).toEqual(['new', 'tail']);
    expect(patchLines(patch, 'old', 11, 11)).toEqual(['old']);
    expect(patchLines({ ...patch, new: 'one\ntwo\nthree' }, 'new', 2, 3)).toEqual(['two', 'three']);
  });
});

describe('the Changes tree', () => {
  const fixture = repositoryFixtures();
  it('shows the repository, the uncommitted files, this branch’s commits, its base collapsed, a branch above it and main', async () => {
    await fixture.start();
    await fixture.openTab();

    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-pinned')).toBe(true);
    expect(fixture.tree().querySelector('.tree-repo-name')!.textContent).toBe('jessy');
    expect(fixture.tree().querySelector('.tree-worktree')!.textContent).toBe('jessy-201worktree · /wt/jessy-201');
    expect(fixture.rows()).toEqual([
      ['CHANGES', '2'],
      ['pool.ts', 'src/match'],
      ['README.md', ''],
      ['COMMITS', ''],
      ['202-ui', "lacks 1 of this branch's commits · #202"],
      ['201-exact-scan', 'this branch · 2 commits'],
      ['query the match pool by exact distance', '3 h ago'],
      ['drop HNSW rebuild job', '4 h ago'],
      ['200-match-table', '1 commit · behind 3 · #200'],
      ['main', 'behind 15 · last fetch here 2 h ago'],
    ]);
    expect(fixture.row('202-ui').querySelector('[data-action="tree-range"]')).toBeNull();
    // The Changes tab's tree shows the changed files alone: the whole worktree is the Files tab's.
    expect(fixture.tree().querySelector('[data-action="tree-files"]')).toBeNull();
    // Reads kept apart from the list: the stack, the files and the uncommitted changes.
    expect(fixture.gets).toContain('/v1/conversation/stack?pageKey=pk');
    expect(fixture.gets).toContain('/v1/conversation/tree?pageKey=pk');
    expect(fixture.listGets()).toContain('/v1/conversation/changes?pageKey=pk&from=HEAD&to=worktree');
  });

  it('opens a base to its commits and a commit to its files, without changing what the diffs compare', async () => {
    await fixture.start();
    await fixture.openTab();

    const before = fixture.listGets().length;

    fixture.row('200-match-table').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    expect(fixture.rows().map(([label]) => label)).toContain('add match table');

    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.listGets().slice(before)).toEqual([`/v1/conversation/changes?pageKey=pk&from=${C2}&to=${C3}`]);
    expect(fixture.rows().map(([label]) => label)).toContain('3.ts');
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('All changes');
  });

  it('sets what the diffs compare from a hash, a base’s diff since, FILES’ diff and main’s, keeping the tree', async () => {
    await fixture.start();
    await fixture.openTab();

    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.listGets().at(-1)).toBe(`/v1/conversation/changes?pageKey=pk&from=${C2}&to=${C3}`);
    expect(fixture.row('201-exact-scan')).toBeDefined();

    fixture.row('200-match-table').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.listGets().at(-1)).toBe(`/v1/conversation/changes?pageKey=pk&from=${C1}&to=worktree`);

    fixture.row('CHANGES').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('Uncommitted');

    fixture.row('main').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('All changes');
  });

  it('ticks an uncommitted file viewed from the tree for the uncommitted range, and the list to disk follows', async () => {
    await fixture.start();
    await fixture.openTab();
    expect(fixture.root.querySelector('.changes-tab .unread-dot')).not.toBeNull();
    fixture.row('pool.ts').querySelector<HTMLInputElement>('[data-action="tree-viewed"]')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.posts).toEqual([expect.objectContaining({ path: 'src/match/pool.ts', hash: 'h-pool', viewed: true, from: 'HEAD', to: 'worktree' })]);
    expect(fixture.row('pool.ts').classList.contains('viewed')).toBe(true);
    expect(fixture.root.querySelector('.changes-tab .unread-dot')).toBeNull();
  });

  it("ticks a file from the tree as its diff's tick does while the diffs show the uncommitted changes, collapsing it, and keeps the last choice", async () => {
    await fixture.start();
    await fixture.openTab();
    fixture.row('CHANGES').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    fixture.collapses.length = 0;

    const tick = async () => {
      fixture.row('pool.ts').querySelector<HTMLInputElement>('[data-action="tree-viewed"]')!.click();
      await rendered();
    };

    await tick();
    await tick();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.collapses).toEqual([
      ['src/match/pool.ts', true],
      ['src/match/pool.ts', false],
    ]);
    // Two clicks before the first post answered: one post, then the last choice, in order.
    expect(fixture.posts.map((one) => [one['viewed'], one['from'], one['to']])).toEqual([
      [true, 'HEAD', 'worktree'],
      [false, 'HEAD', 'worktree'],
    ]);
    expect(fixture.row('pool.ts').classList.contains('viewed')).toBe(false);
  });

  it("sends the tree's tick of a file after its diff's tick of the same content has answered, as both set one tick on the server", async () => {
    let release = () => {};

    await fixture.start();
    await fixture.openTab();
    fixture.viewedGates.push(new Promise<void>((done) => (release = done)));
    // All changes shows the file on disk at the content the uncommitted list has: the diff's tick, then the tree's untick before it answers.
    fixture.root.querySelector<HTMLElement>('.changes-goto')!.click();
    await rendered();
    await fixture.flush();
    fixture.root.querySelector<HTMLInputElement>('.change-viewed input')!.click();
    await rendered();
    await fixture.flush();
    fixture.row('pool.ts').querySelector<HTMLInputElement>('[data-action="tree-viewed"]')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.posts.map((one) => one['viewed'])).toEqual([true]);

    release();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.posts.map((one) => [one['path'], one['viewed']])).toEqual([
      ['src/match/pool.ts', true],
      ['src/match/pool.ts', false],
    ]);
    expect(fixture.row('pool.ts').classList.contains('viewed')).toBe(false);
  });

  it("lists only an open commit's matching files when the commit is found by a path, and all of them when found by its subject", async () => {
    await fixture.start();
    await fixture.openTab();
    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.rows().map(([label]) => label)).toEqual(expect.arrayContaining(['3.ts', 'pool.ts']));

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;
    const commitFiles = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-row[data-action="tree-file-diff"] .tree-label')].map((one) => one.textContent);

    box.value = 'pool.ts';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(commitFiles()).toEqual(['pool.ts']);

    box.value = 'exact distance';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(commitFiles()).toEqual(['3.ts', 'pool.ts']);
  });

  it("compares a point with one chosen in the picker under the bar, in either order, and Escape closes the picker", async () => {
    await fixture.start();
    await fixture.openTab();

    const menu = (label: string) => fixture.row(label).querySelector<HTMLElement>('[data-action="tree-menu"]')!;
    const picker = () => fixture.root.querySelector<HTMLElement>('.changes-bar .compare-menu');
    const options = () => [...picker()!.querySelectorAll<HTMLButtonElement>('[data-action="tree-compare-pick"]')].map((one) => [one.querySelector('.menu-option-text')!.textContent, one.disabled]);

    // From the newer commit: the picker lists every other commit and base, newest first, and the default branch; a base's commit that is its
    // fork point shows once, by the base's name.
    act(() => menu('query the match pool by exact distance').click());
    await rendered();
    act(() => fixture.tree().querySelector<HTMLElement>('.tree-menu [data-action="tree-compare"]')!.click());
    await rendered();
    expect(picker()!.querySelector('.compare-head')!.textContent).toBe('Compare query the match pool by exact distance with');
    expect(document.activeElement).toBe(picker()!.querySelector('input[data-compare-filter]'));
    expect(options()).toEqual([
      ['drop HNSW rebuild job', false],
      ['200-match-table', false],
      ['main', false],
    ]);

    const filter = picker()!.querySelector<HTMLInputElement>('input[data-compare-filter]')!;

    filter.value = 'hnsw';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(options()).toEqual([['drop HNSW rebuild job', false]]);

    // The older point picked second is the start all the same.
    picker()!.querySelector<HTMLElement>('[data-action="tree-compare-pick"]')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.listGets().at(-1)).toBe(`/v1/conversation/changes?pageKey=pk&from=${C2}&to=${C3}`);
    expect(picker()).toBeNull();

    act(() => menu('drop HNSW rebuild job').click());
    await rendered();
    act(() => fixture.tree().querySelector<HTMLElement>('.tree-menu [data-action="tree-compare"]')!.click());
    await rendered();
    expect(picker()).not.toBeNull();
    act(() => void picker()!.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    expect(picker()).toBeNull();
  });

  it("takes Escape in the Go to, ⋯ and a row's … menus, giving the focus back to the button that opened each, and Up and Down in the row's menu", async () => {
    await fixture.start();
    await fixture.openTab();

    const key = async (name: string) => {
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  await rendered();
};
    const opened = async (selector: string) => {
      const button = fixture.root.querySelector<HTMLElement>(selector)!;

      act(() => button.click());
      await rendered();
      button.focus();
      await rendered();
      return button;
    };

    for (const [selector, menu, row] of [
      ['[data-action="changes-menu"]', '.changes-bar .changes-menu:not(.changes-more-menu)', '.change-row'],
      ['[data-action="changes-more"]', '.changes-more-menu', '.menu-option'],
    ] as const) {
      const button = await opened(selector);

      expect(fixture.root.querySelector(menu)).not.toBeNull();
      expect(button.getAttribute('aria-expanded')).toBe('true');

      const rows = [...fixture.root.querySelector(menu)!.querySelectorAll<HTMLElement>(row)].filter((one) => !one.matches(':disabled'));

      await key('ArrowDown');
      expect(document.activeElement).toBe(rows[0]);
      await key('ArrowUp');
      expect(document.activeElement).toBe(rows[0]);
      await key('ArrowUp');
      expect(document.activeElement).toBe(rows[0]);
      await key('Escape');
      expect(fixture.root.querySelector(menu)).toBeNull();
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(button);
    }

    const more = await opened('.tree-item.commit [data-action="tree-menu"]');
    const items = [...fixture.tree().querySelectorAll<HTMLElement>('.tree-menu [role="menuitem"]')];

    expect(items.map((one) => one.textContent!.trim())).toEqual(['Changes since this', 'Compare with…']);
    await key('ArrowDown');
    expect(document.activeElement).toBe(items[0]);
    await key('ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    await key('ArrowDown');
    expect(document.activeElement).toBe(items[1]);
    await key('ArrowUp');
    expect(document.activeElement).toBe(items[0]);
    await key('Escape');
    expect(fixture.tree().querySelector('.tree-menu')).toBeNull();
    expect(document.activeElement).toBe(more);

    // The Compare picker, opened from a row's menu, gives the focus to Go to on Escape, and closes when the focus moves out of it.
    await opened('.tree-item.commit [data-action="tree-menu"]');
    act(() => fixture.tree().querySelector<HTMLElement>('.tree-menu [data-action="tree-compare"]')!.click());
    await rendered();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.focus());
    await rendered();
    expect(fixture.root.querySelector('.compare-menu')).toBeNull();
    expect(document.activeElement).toBe(fixture.root.querySelector('[data-action="changes-more"]'));

    await opened('.tree-item.commit [data-action="tree-menu"]');
    act(() => fixture.tree().querySelector<HTMLElement>('.tree-menu [data-action="tree-compare"]')!.click());
    await rendered();
    expect(document.activeElement).toBe(fixture.root.querySelector('.compare-menu input'));
    await key('Escape');
    expect(fixture.root.querySelector('.compare-menu')).toBeNull();
    expect(document.activeElement).toBe(fixture.root.querySelector('[data-action="changes-menu"]'));
  });

  it("closes a commit's … menu when a refresh puts another commit in its row", async () => {
    const C4 = sha('4');
    const newest = { sha: C4, parent: C3, subject: 'scan the pool once', authored: NOW - 600, committed: NOW - 600 };

    await fixture.start();
    await fixture.openTab();
    act(() => fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('[data-action="tree-menu"]')!.click());
    await rendered();
    expect(fixture.tree().querySelector('.tree-menu [data-action="tree-range"]')!.getAttribute('data-from')).toBe(C3);

    fixture.changesAnswers.push({ ...LIST, head: C4, commits: [newest, ...COMMITS] });
    fixture.stackAnswers.push({ ...STACK, head: C4, commitIds: [C4, C3, C2], infos: [{ ...newest, files: ['src/match/pool.ts'] }, ...(STACK.infos ?? [])] });
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-refresh"]')!.click());
    await rendered();
    await fixture.flush();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.rows().map(([label]) => label)).toContain('scan the pool once');
    // No menu stays open on a commit other than the one it was opened for.
    expect([...fixture.tree().querySelectorAll('.tree-menu [data-action="tree-range"]')].map((one) => one.getAttribute('data-from'))).not.toContain(C4);
  });

  it('updates a stale notice age on redraw without reading the stack again', async () => {
    let now = 1_000_000 + 6 * 60_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    fixture.stackAnswers.push({ ...STACK, notice: { text: 'Acme could not be read, so its stack is from', title: 'Acme is unavailable.', at: 1_000_000 } });
    await fixture.start();
    await fixture.openTab();

    const notice = () => fixture.tree().querySelector('[title="Acme is unavailable."]')!.textContent;
    expect(notice()).toBe('Acme could not be read, so its stack is from 6 min ago.');
    now += 10 * 60_000;
    fixture.root.querySelector<HTMLElement>('[data-action="tree-pin"]')!.click();
    await rendered();
    expect(notice()).toBe('Acme could not be read, so its stack is from 16 min ago.');
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/stack'))).toHaveLength(1);
  });

  it("says the linked worktree no longer exists when the server reads the session's folder instead", async () => {
    fixture.stackAnswers.push({ ...STACK, root: '/repo', worktreeGone: '/wt/jessy-201' });
    await fixture.start();
    await fixture.openTab();

    expect(fixture.tree().querySelector('.tree-worktree')!.textContent).toBe('repoworktree · /repo');
    expect(fixture.tree().querySelector('.tree-names .tree-note.error')!.textContent).toBe("The linked worktree /wt/jessy-201 no longer exists, so this shows the session's folder.");
  });

  it('draws provenance labels from the wire in order as text', async () => {
    fixture.stackAnswers.push({ ...STACK, links: [link({ labels: ['from Acme review', '<b>imported evidence</b>'] })] });
    await fixture.start();
    await fixture.openTab();

    expect(fixture.row('base').querySelector('.tree-sub')!.textContent).toBe('1 commit · behind 3 · from Acme review · <b>imported evidence</b>');
    expect(fixture.row('base').querySelector('b')).toBeNull();
  });

  it('shows nothing for no base, and says when the stack is incomplete and draws the wire notice', async () => {
    fixture.stackAnswers.push({ ...STACK, links: [], incomplete: false, pending: false, notice: null });
    await fixture.start();
    await fixture.openTab();
    // With no base, the tree says nothing of it: no branch name, no default branch, the commits straight under COMMITS.
    expect(fixture.tree().textContent).not.toContain('No stacked base');
    expect(fixture.tree().querySelectorAll('.tree-item.branch')).toHaveLength(0);
    expect(fixture.rows().slice(3).map(([label]) => label)).toEqual(['COMMITS', 'query the match pool by exact distance', 'drop HNSW rebuild job']);
    expect(Number(fixture.row('drop HNSW rebuild job').style.getPropertyValue('--depth'))).toBe(1);

    fixture.stackAnswers.push({ ...STACK, incomplete: true, notice: { text: 'Acme evidence is unavailable.', title: 'Sign in to Acme.', at: null } });
    fixture.root.querySelector<HTMLElement>('[data-action="changes-refresh"]')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.gets).toContain('/v1/conversation/stack?pageKey=pk&refresh=1');
    expect(fixture.tree().textContent).toContain('The stack is incomplete');
    expect(fixture.tree().textContent).toContain('Acme evidence is unavailable.');
    expect(fixture.tree().querySelector('[title="Sign in to Acme."]')?.textContent).toBe('Acme evidence is unavailable.');
  });

  it('unpins with the pin and Ctrl+B, kept on the device, and is a flyout under 720 px', async () => {
    await fixture.start();
    await fixture.openTab();

    const view = () => fixture.root.querySelector<HTMLElement>('.diff-view')!;

    fixture.tree().querySelector<HTMLElement>('[data-action="tree-pin"]')!.click();
    await rendered();
    expect(view().classList.contains('tree-pinned')).toBe(false);
    expect(localStorage.getItem('volant.changesTreePinned')).toBe('0');
    fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    await rendered();
    expect(view().classList.contains('tree-open')).toBe(true);

    view().dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
    await rendered();
    expect(view().classList.contains('tree-pinned')).toBe(true);
    expect(localStorage.getItem('volant.changesTreePinned')).toBe('1');
  });

  it('opens the unpinned tree on Ctrl+P and focuses its search box once the flyout shows', async () => {
    localStorage.setItem('volant.changesTreePinned', '0');
    await fixture.start();
    await fixture.openTab();

    const view = () => fixture.root.querySelector<HTMLElement>('.diff-view')!;
    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;
    // A browser focuses nothing a closed flyout hides, so the box must be shown when it takes the focus.
    let openAtFocus: boolean | null = null;

    expect(view().classList.contains('tree-open')).toBe(false);
    box.addEventListener('focus', () => (openAtFocus = view().classList.contains('tree-open')), { once: true });
    view().dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true, cancelable: true }));
    await rendered();
    expect(view().classList.contains('tree-open')).toBe(true);
    expect(document.activeElement).toBe(fixture.tree().querySelector('input[data-tree-search]'));
    expect(openAtFocus).toBe(true);
  });

  it('never pins on a phone, and Escape in the flyout gives the focus to the tree button', async () => {
    localStorage.setItem('volant.changesTreePinned', '1');
    // A phone in landscape: a wide window on a screen whose short side is a phone's.
    vi.spyOn(window.screen, 'width', 'get').mockReturnValue(1400);
    vi.spyOn(window.screen, 'height', 'get').mockReturnValue(400);

    try {
      await fixture.start();
      await fixture.openTab();
      expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-pinned')).toBe(false);
      expect(fixture.tree().querySelector('[data-action="tree-pin"]')).toBeNull();
      fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
      await rendered();

      const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

      box.focus();
      await rendered();
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await rendered();
      expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
      expect(document.activeElement).toBe(fixture.root.querySelector('.changes-bar .changes-tree-button'));
      expect(document.documentElement.classList.contains('phone')).toBe(true);
    } finally {
      document.documentElement.classList.remove('phone');
    }
  });

  it('is a flyout on a narrow tab, whatever the device chose', async () => {
    localStorage.setItem('volant.changesTreePinned', '1');
    await fixture.start(600);
    await fixture.openTab();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-pinned')).toBe(false);
    expect(fixture.tree().querySelector('[data-action="tree-pin"]')).toBeNull();
    fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    await rendered();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
    // A row chosen in the flyout closes it.
    fixture.row('pool.ts').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
  });

  it('moves between rows with Up and Down, and opens and closes one with Right and Left', async () => {
    await fixture.start();
    await fixture.openTab();

    const buttons = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-row')];
    const press = async (key: string) => {
      const result = document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

      await rendered();
      return result;
    };

    buttons()[0]!.focus();
    await rendered();
    await press('ArrowDown');
    expect(document.activeElement).toBe(buttons()[1]);
    await press('ArrowUp');
    expect(document.activeElement).toBe(buttons()[0]);
    await press('ArrowLeft');
    expect(fixture.rows().map(([label]) => label)).not.toContain('pool.ts');
    await press('ArrowRight');
    expect(fixture.rows().map(([label]) => label)).toContain('pool.ts');
  });

  it('keeps Ignore whitespace and the layout in the ⋯ menu, reading the diffs again for whitespace', async () => {
    await fixture.start();
    await fixture.openTab();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
    expect([...fixture.root.querySelectorAll('.changes-more-menu .menu-option-text')].map((one) => one.textContent)).toEqual(['Auto', 'Split', 'Stacked', 'Ignore whitespace', 'Hide viewed files', 'Collapse all', 'Expand all', 'Wrap long lines', 'Refresh', 'Show commit dates as committed']);

    fixture.root.querySelector<HTMLElement>('[data-action="changes-layout"][data-layout="stacked"]')!.click();
    await rendered();
    expect(localStorage.getItem('volant.diffLayoutChoice')).toBe('stacked');
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-whitespace"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.changes-more-menu')).toBeNull();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('[data-action="changes-whitespace"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('shows author dates by default with both commit dates in the tooltip', async () => {
    await fixture.start();
    await fixture.openTab();

    const at = (seconds: number) => fullTime(seconds * 1000);

    expect(fixture.rows().find(([label]) => label === 'query the match pool by exact distance')![1]).toBe('3 h ago');
    expect(fixture.row('query the match pool by exact distance').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C3}\nquery the match pool by exact distance\nAuthored ${at(NOW - 3 * 3600)} · Committed ${at(NOW - 3600)}`);
    // Dates that agree are named once.
    expect(fixture.row('drop HNSW rebuild job').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C2}\ndrop HNSW rebuild job\nAuthored ${at(NOW - 4 * 3600)}`);
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('[data-action="changes-commit-date"]')!.getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem('volant.commitDate')).toBeNull();
  });

  it('shows committer dates everywhere when chosen and keeps the choice on the device', async () => {
    await fixture.start();
    await fixture.openTab();

    const at = (seconds: number) => fullTime(seconds * 1000);
    const compareSub = (label: string) => [...fixture.root.querySelectorAll<HTMLElement>('.changes-bar .compare-menu [data-action="tree-compare-pick"]')].find((one) => one.querySelector('.menu-option-text')!.textContent === label)!.querySelector('.compare-sub')!.textContent;
    const openCompare = async () => {
      act(() => fixture.row('drop HNSW rebuild job').querySelector<HTMLElement>('[data-action="tree-menu"]')!.click());
      await rendered();
      act(() => fixture.tree().querySelector<HTMLElement>('.tree-menu [data-action="tree-compare"]')!.click());
      await rendered();
    };

    await openCompare();
    expect(compareSub('query the match pool by exact distance')).toBe('3333333 · 3 h ago');
    act(() => void fixture.root.querySelector<HTMLElement>('.changes-bar .compare-menu input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();

    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-commit-date"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.changes-more-menu')).toBeNull();
    expect(localStorage.getItem('volant.commitDate')).toBe('committed');
    expect(fixture.rows().find(([label]) => label === 'query the match pool by exact distance')![1]).toBe('1 h ago');
    expect(fixture.row('query the match pool by exact distance').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C3}\nquery the match pool by exact distance\nCommitted ${at(NOW - 3600)} · Authored ${at(NOW - 3 * 3600)}`);
    expect(fixture.row('drop HNSW rebuild job').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C2}\ndrop HNSW rebuild job\nCommitted ${at(NOW - 4 * 3600)}`);
    await openCompare();
    expect(compareSub('query the match pool by exact distance')).toBe('3333333 · 1 h ago');
    act(() => void fixture.root.querySelector<HTMLElement>('.changes-bar .compare-menu input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await rendered();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('[data-action="changes-commit-date"]')!.getAttribute('aria-pressed')).toBe('true');
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();

    // A stacked base's commit follows the choice too.
    fixture.row('200-match-table').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    expect(fixture.rows().find(([label]) => label === 'add match table')![1]).toBe('3 h ago');
    expect(fixture.row('add match table').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C1}\nadd match table\nCommitted ${at(NOW - 3 * 3600)} · Authored ${at(NOW - 5 * 3600)}`);

    // Unchecked, author dates again.
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-commit-date"]')!.click());
    await rendered();
    expect(localStorage.getItem('volant.commitDate')).toBe('authored');
    expect(fixture.rows().find(([label]) => label === 'query the match pool by exact distance')![1]).toBe('3 h ago');
    expect(fixture.rows().find(([label]) => label === 'add match table')![1]).toBe('5 h ago');
  });

  it('keeps the commit date choice until reload when storage refuses the write', () => {
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    try {
      setUseCommitterDate(true);
      expect(usesCommitterDate()).toBe(true);
      setUseCommitterDate(false);
      expect(usesCommitterDate()).toBe(false);
    } finally {
      write.mockRestore();
      setUseCommitterDate(false);
    }
  });

  it('starts the next page with committer dates when that choice is stored', async () => {
    localStorage.setItem('volant.commitDate', 'committed');
    await fixture.start();
    await fixture.openTab();
    expect(fixture.rows().find(([label]) => label === 'query the match pool by exact distance')![1]).toBe('1 h ago');
  });

  it('reads the diffs again ignoring whitespace, as a held diff of the other mode is not this one', async () => {
    await fixture.start();
    await fixture.openTab();
    await fixture.flush();

    const diffs = () => fixture.gets.filter((url) => url.startsWith('/v1/conversation/diff'));

    expect(diffs()).toEqual(['/v1/conversation/diff?pageKey=pk&path=src%2Fmatch%2Fpool.ts&sides=0']);
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-whitespace"]')!.click());
    await rendered();
    await fixture.flush();
    expect(diffs().at(-1)).toBe('/v1/conversation/diff?pageKey=pk&path=src%2Fmatch%2Fpool.ts&sides=0&ws=ignore');
  });

  it('quotes the lines selected in a diff into the message, with the path, lines, side and revision', async () => {
    await fixture.start();
    await fixture.openTab();
    await fixture.flush();
    expect(fixture.root.querySelector('[data-action="diff-quote"]')).toBeNull();

    fixture.viewer!.onSelect!('src/match/pool.ts', { start: 1, end: 2, side: 'additions' });
    await rendered();
    fixture.root.querySelector<HTMLElement>('[data-action="diff-quote"]')!.click();
    await rendered();
    expect(fixture.root.querySelector<HTMLTextAreaElement>('#composer textarea')!.value).toBe('`src/match/pool.ts:1-2` (new side, on disk):\n```\nconst a = 2;\nkeep();\n```\n');

    fixture.viewer!.onSelect!(null, null);
    await rendered();
    expect(fixture.root.querySelector('[data-action="diff-quote"]')).toBeNull();
    // A selection from removed lines into added ones is no one revision's text, so it offers no Quote.
    fixture.viewer!.onSelect!('src/match/pool.ts', { start: 1, end: 2, side: 'deletions', endSide: 'additions' });
    await rendered();
    expect(fixture.root.querySelector('[data-action="diff-quote"]')).toBeNull();
  });

  it('offers no Quote for lines selected in a view the tab drew before it showed again', async () => {
    await fixture.start();
    await fixture.openTab();
    await fixture.flush();
    fixture.viewer!.onSelect!('src/match/pool.ts', { start: 1, end: 2, side: 'additions' });
    await rendered();
    expect(fixture.root.querySelector('[data-action="diff-quote"]')).not.toBeNull();

    await fixture.openFilesTab();
    await fixture.openTab();
    expect(fixture.root.querySelector('.diff-view:not(.files-view)')).not.toBeNull();
    expect(fixture.root.querySelector('[data-action="diff-quote"]')).toBeNull();
  });

  it("lays the diffs out by their own width beside a pinned tree", async () => {
    await fixture.start();
    await fixture.openTab();

    const pane = fixture.root.querySelector<HTMLElement>('.diff-pane')!;
    const host = fixture.root.querySelector<HTMLElement>('.diff-view > .diff-host')!;

    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 1300 });
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 880 });
    act(() => fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click());
    await rendered();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-pinned')).toBe(true);
    expect(fixture.layouts.at(-1)).toBe('stacked');
  });

  it('indents each nested row past its parent, with a branch row’s chevron before its icon', async () => {
    await fixture.start();
    await fixture.openTab();
    fixture.row('200-match-table').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('add match table').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();

    const depth = (label: string) => Number(fixture.row(label).style.getPropertyValue('--depth'));

    expect(['COMMITS', '201-exact-scan', 'drop HNSW rebuild job'].map(depth)).toEqual([0, 1, 2]);
    expect(['200-match-table', 'add match table', '1.ts'].map(depth)).toEqual([1, 2, 3]);

    const branch = fixture.row('201-exact-scan').querySelector('.tree-row')!;

    expect([...branch.children].map((one) => one.className).slice(0, 2)).toEqual(['tree-twisty codicon codicon-chevron-down', 'codicon codicon-git-branch tree-branch-icon']);

    await fixture.openFilesTab();
    fixture.row('src').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    fixture.row('match').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    expect(['FILES', 'src', 'match', 'pool.ts'].map(depth)).toEqual([0, 1, 2, 3]);

    // A file's icon sits in the twisty's room, so its name starts where a sibling folder's does, not one icon further in.
    expect(fixture.row('README.md').firstElementChild!.matches('.tree-twisty')).toBe(true);
    expect(fixture.row('README.md').querySelector(':scope > .tree-twisty > .codicon, :scope > .tree-twisty > [class]')).not.toBeNull();
    expect(fixture.row('README.md').querySelector(':scope > .tree-row > .tree-label')!.previousElementSibling).toBeNull();
  });


  it('keeps the bar and its tree button in reach while a file shows, so one click opens the tree again', async () => {
    await fixture.start(900);
    await fixture.openTab();
    fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    await rendered();
    await fixture.openFilesTab();
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();

    const overlay = fixture.root.querySelector<HTMLElement>('.file-overlay')!;
    const bar = fixture.root.querySelector<HTMLElement>('.changes-bar')!;

    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
    expect(overlay.style.top).toBe(`${bar.offsetHeight}px`);
    expect(overlay.contains(bar)).toBe(false);
    bar.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    await rendered();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
  });

  it('filters commits by the paths they change too, opening a base to show its matching commit', async () => {
    await fixture.start();
    await fixture.openTab();

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = '0042_match';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(fixture.rows().map(([label]) => label)).toEqual(['CHANGES', 'COMMITS', '202-ui', '201-exact-scan', '200-match-table', 'add match table', 'main']);

    box.value = 'pool.ts';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    await rendered();
    expect(fixture.rows().map(([label]) => label)).toEqual(['CHANGES', 'pool.ts', 'COMMITS', '202-ui', '201-exact-scan', 'query the match pool by exact distance', '200-match-table', 'main']);
  });

  it('highlights the selected uncommitted file in the Changes tree and moves the highlight when another is chosen', async () => {
    await fixture.start();
    await fixture.openTab();

    const selectedFiles = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-item.file.selected')].map((one) => one.querySelector('.tree-label')!.textContent);
    const currentFiles = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-item.file > .tree-row[aria-current="true"]')].map((one) => one.querySelector('.tree-label')!.textContent);

    expect(selectedFiles()).toEqual([]);
    expect(currentFiles()).toEqual([]);

    fixture.row('pool.ts').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(selectedFiles()).toEqual(['pool.ts']);
    expect(currentFiles()).toEqual(['pool.ts']);

    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(selectedFiles()).toEqual(['README.md']);
    expect(currentFiles()).toEqual(['README.md']);
    expect(fixture.row('pool.ts').classList.contains('selected')).toBe(false);
    expect(fixture.row('pool.ts').querySelector('.tree-row')!.getAttribute('aria-current')).toBeNull();
  });

  it('marks only the selected child file aria-current when a file inside an expanded commit is chosen, and the commit row when its range is shown alone', async () => {
    await fixture.start();
    await fixture.openTab();

    const currentRows = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-row[aria-current="true"]')].map((one) => one.querySelector('.tree-label')!.textContent);

    // Expanding a commit and choosing one of its files marks only the file aria-current, while the commit stays highlighted for its range.
    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    fixture.row('3.ts').querySelector<HTMLElement>('.tree-row')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.row('query the match pool by exact distance').classList.contains('selected')).toBe(true);
    expect(fixture.row('3.ts').classList.contains('selected')).toBe(true);
    expect(currentRows()).toEqual(['3.ts']);

    // Showing the commit's whole diff clears the file selection so the commit row itself becomes aria-current.
    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.row('query the match pool by exact distance').classList.contains('selected')).toBe(true);
    expect(fixture.row('3.ts').classList.contains('selected')).toBe(false);
    expect(currentRows()).toEqual(['query the match pool by exact distance']);
  });

  it('goes back from a file to the diffs first, then from a range to every change, with the one back in the bar', async () => {
    await fixture.start();
    await fixture.openTab();
    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await rendered();
    await fixture.flush();
    await fixture.flush();
    // A file of the commit's old side is a revision, which the Changes tab shows over its diffs.
    fixture.viewer!.onLine!('src/match/pool.ts', 'old', 1);
    await rendered();
    await fixture.flush();

    const back = () => fixture.root.querySelector<HTMLElement>('.changes-bar [data-action="changes-back"]');

    expect(back()!.getAttribute('aria-label')).toBe('Back to the diffs');
    // Back starts the bar for a file and for a range alike, after only the tree's button while the tree is not pinned.
    const actions = () => [...fixture.root.querySelectorAll<HTMLElement>('.changes-bar [data-action]')].map((one) => one.dataset['action']);

    expect(actions()[0]).toBe('changes-back');
    fixture.tree().querySelector<HTMLElement>('[data-action="tree-pin"]')!.click();
    await rendered();
    expect(actions().slice(0, 2)).toEqual(['tree-flyout', 'changes-back']);
    back()!.click();
    await rendered();
    expect(actions().slice(0, 3)).toEqual(['tree-flyout', 'changes-back', 'changes-menu']);
    expect(fixture.root.querySelector('.file-overlay')).toBeNull();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('3333333 query the match pool by exact distance');
    expect(back()!.getAttribute('aria-label')).toBe('Back to every change since the base');
    back()!.click();
    await rendered();
    await fixture.flush();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('All changes');
    expect(back()).toBeNull();
  });
});
