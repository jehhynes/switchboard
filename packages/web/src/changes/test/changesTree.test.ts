import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { patchLines, quoteText, treePinned } from '../changes.js';
import type { ChangesList } from '../changes.js';
import { folderEntries, ignoredSet, isIgnored, newTree } from '../../files/repositoryModel.js';
import { linkInfo } from '../changesTree.js';
import type { DiffModule } from '../../diff/types.js';
import { startPage } from '../../main.js';
import type { StackData, StackLink } from '@switchboard/protocol';
import { fullTime } from '@switchboard/conversation/messageMeta';
import { setUseCommitterDate, usesCommitterDate } from '../commitDate.js';
import { drawAtOnce } from '../../test/drawAtOnce.js';
import { hubAnswer } from '../../test/pageFixtures.js';

import { FakeSource, sha, BASE, C1, C2, C3, FORK, NOW, COMMITS, LIST, UNCOMMITTED, link, STACK, session, scope, repositoryFixtures } from '../../files/test/repositoryFixtures.js';
describe('tree helpers', () => {

  it("says a base's commits, behind count, pull request and why it is not measured", () => {
    expect(linkInfo(link({ pr: { number: 200, state: 'merged', url: '' }, upstreamMissing: true }))).toBe('1 commit · behind 3 · #200 merged · upstream missing · from local history');
    expect(linkInfo(link({ relation: 'above', lacks: 2, labels: [], notInClone: true }))).toBe("lacks 2 of this branch's commits · not in this clone");
  });

  it('pins the tree from 1,100 px, never under 720 px, and as the device chose between', () => {
    expect(treePinned(1200, null)).toBe(true);
    expect(treePinned(900, null)).toBe(false);
    expect(treePinned(900, '1')).toBe(true);
    expect(treePinned(1400, '0')).toBe(false);
    expect(treePinned(600, '1')).toBe(false);
    // A phone in landscape is wider than the flyout's limit, yet never pins.
    expect(treePinned(1200, '1', true)).toBe(false);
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
    fixture.start();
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
    expect(fixture.gets).toContain('/v1/conversation/stack?window=pk');
    expect(fixture.gets).toContain('/v1/conversation/tree?window=pk');
    expect(fixture.listGets()).toContain('/v1/conversation/changes?window=pk&from=HEAD&to=worktree');
  });

  it('opens a base to its commits and a commit to its files, without changing what the diffs compare', async () => {
    fixture.start();
    await fixture.openTab();

    const before = fixture.listGets().length;

    fixture.row('200-match-table').querySelector<HTMLElement>('.tree-row')!.click();
    expect(fixture.rows().map(([label]) => label)).toContain('add match table');

    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('.tree-row')!.click();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.listGets().slice(before)).toEqual([`/v1/conversation/changes?window=pk&from=${C2}&to=${C3}`]);
    expect(fixture.rows().map(([label]) => label)).toContain('3.ts');
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('All changes');
  });

  it('sets what the diffs compare from a hash, a base’s diff since, FILES’ diff and main’s, keeping the tree', async () => {
    fixture.start();
    await fixture.openTab();

    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.listGets().at(-1)).toBe(`/v1/conversation/changes?window=pk&from=${C2}&to=${C3}`);
    expect(fixture.row('201-exact-scan')).toBeDefined();

    fixture.row('200-match-table').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.listGets().at(-1)).toBe(`/v1/conversation/changes?window=pk&from=${C1}&to=worktree`);

    fixture.row('CHANGES').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await fixture.flush();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('Uncommitted');

    fixture.row('main').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await fixture.flush();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('All changes');
  });

  it('ticks an uncommitted file viewed from the tree for the uncommitted range, and the list to disk follows', async () => {
    fixture.start();
    await fixture.openTab();
    expect(fixture.root.querySelector('.changes-tab .unread-dot')).not.toBeNull();
    fixture.row('pool.ts').querySelector<HTMLInputElement>('[data-action="tree-viewed"]')!.click();
    await fixture.flush();
    expect(fixture.posts).toEqual([expect.objectContaining({ path: 'src/match/pool.ts', hash: 'h-pool', viewed: true, from: 'HEAD', to: 'worktree' })]);
    expect(fixture.row('pool.ts').classList.contains('viewed')).toBe(true);
    expect(fixture.root.querySelector('.changes-tab .unread-dot')).toBeNull();
  });

  it("ticks a file from the tree as its diff's tick does while the diffs show the uncommitted changes, collapsing it, and keeps the last choice", async () => {
    fixture.start();
    await fixture.openTab();
    fixture.row('CHANGES').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await fixture.flush();
    await fixture.flush();
    fixture.collapses.length = 0;

    const tick = () => fixture.row('pool.ts').querySelector<HTMLInputElement>('[data-action="tree-viewed"]')!.click();

    tick();
    tick();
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

  it("lists only an open commit's matching files when the commit is found by a path, and all of them when found by its subject", async () => {
    fixture.start();
    await fixture.openTab();
    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('.tree-row')!.click();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.rows().map(([label]) => label)).toEqual(expect.arrayContaining(['3.ts', 'pool.ts']));

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;
    const commitFiles = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-row[data-action="tree-file-diff"] .tree-label')].map((one) => one.textContent);

    box.value = 'pool.ts';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(commitFiles()).toEqual(['pool.ts']);

    box.value = 'exact distance';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(commitFiles()).toEqual(['3.ts', 'pool.ts']);
  });

  it("compares a point with one chosen in the picker under the bar, in either order, and Escape closes the picker", async () => {
    fixture.start();
    await fixture.openTab();

    const menu = (label: string) => fixture.row(label).querySelector<HTMLElement>('[data-action="tree-menu"]')!;
    const picker = () => fixture.root.querySelector<HTMLElement>('.changes-bar .compare-menu');
    const options = () => [...picker()!.querySelectorAll<HTMLButtonElement>('[data-action="tree-compare-pick"]')].map((one) => [one.querySelector('.scope-text')!.textContent, one.disabled]);

    // From the newer commit: the picker lists every other commit and base, newest first, and the default branch; a base's commit that is its
    // fork point shows once, by the base's name.
    menu('query the match pool by exact distance').click();
    fixture.tree().querySelector<HTMLElement>('.tree-menu [data-action="tree-compare"]')!.click();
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
    expect(options()).toEqual([['drop HNSW rebuild job', false]]);

    // The older point picked second is the start all the same.
    picker()!.querySelector<HTMLElement>('[data-action="tree-compare-pick"]')!.click();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.listGets().at(-1)).toBe(`/v1/conversation/changes?window=pk&from=${C2}&to=${C3}`);
    expect(picker()).toBeNull();

    menu('drop HNSW rebuild job').click();
    fixture.tree().querySelector<HTMLElement>('.tree-menu [data-action="tree-compare"]')!.click();
    expect(picker()).not.toBeNull();
    picker()!.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(picker()).toBeNull();
  });

  it('updates a stale notice age on redraw without reading the stack again', async () => {
    let now = 1_000_000 + 6 * 60_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    fixture.stackAnswers.push({ ...STACK, notice: { text: 'Acme could not be read, so its stack is from', title: 'Acme is unavailable.', at: 1_000_000 } });
    fixture.start();
    await fixture.openTab();

    const notice = () => fixture.tree().querySelector('[title="Acme is unavailable."]')!.textContent;
    expect(notice()).toBe('Acme could not be read, so its stack is from 6 min ago.');
    now += 10 * 60_000;
    fixture.root.querySelector<HTMLElement>('[data-action="tree-pin"]')!.click();
    expect(notice()).toBe('Acme could not be read, so its stack is from 16 min ago.');
    expect(fixture.gets.filter((url) => url.startsWith('/v1/conversation/stack'))).toHaveLength(1);
  });

  it('draws provenance labels from the wire in order as text', async () => {
    fixture.stackAnswers.push({ ...STACK, links: [link({ labels: ['from Acme review', '<b>imported evidence</b>'] })] });
    fixture.start();
    await fixture.openTab();

    expect(fixture.row('base').querySelector('.tree-sub')!.textContent).toBe('1 commit · behind 3 · from Acme review · <b>imported evidence</b>');
    expect(fixture.row('base').querySelector('b')).toBeNull();
  });

  it('shows nothing for no base, and says when the stack is incomplete and draws the wire notice', async () => {
    fixture.stackAnswers.push({ ...STACK, links: [], incomplete: false, pending: false, notice: null });
    fixture.start();
    await fixture.openTab();
    // With no base, the tree says nothing of it: no branch name, no default branch, the commits straight under COMMITS.
    expect(fixture.tree().textContent).not.toContain('No stacked base');
    expect(fixture.tree().querySelectorAll('.tree-item.branch')).toHaveLength(0);
    expect(fixture.rows().slice(3).map(([label]) => label)).toEqual(['COMMITS', 'query the match pool by exact distance', 'drop HNSW rebuild job']);
    expect(Number(fixture.row('drop HNSW rebuild job').style.getPropertyValue('--depth'))).toBe(1);

    fixture.stackAnswers.push({ ...STACK, incomplete: true, notice: { text: 'Acme evidence is unavailable.', title: 'Sign in to Acme.', at: null } });
    fixture.root.querySelector<HTMLElement>('[data-action="changes-refresh"]')!.click();
    await fixture.flush();
    await fixture.flush();
    expect(fixture.gets).toContain('/v1/conversation/stack?window=pk&refresh=1');
    expect(fixture.tree().textContent).toContain('The stack is incomplete');
    expect(fixture.tree().textContent).toContain('Acme evidence is unavailable.');
    expect(fixture.tree().querySelector('[title="Sign in to Acme."]')?.textContent).toBe('Acme evidence is unavailable.');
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

  it('unpins with the pin and Ctrl+B, kept on the device, and is a flyout under 720 px', async () => {
    fixture.start();
    await fixture.openTab();

    const view = () => fixture.root.querySelector<HTMLElement>('.diff-view')!;

    fixture.tree().querySelector<HTMLElement>('[data-action="tree-pin"]')!.click();
    expect(view().classList.contains('tree-pinned')).toBe(false);
    expect(localStorage.getItem('switchboard.changesTreePinned')).toBe('0');
    fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    expect(view().classList.contains('tree-open')).toBe(true);

    view().dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true }));
    expect(view().classList.contains('tree-pinned')).toBe(true);
    expect(localStorage.getItem('switchboard.changesTreePinned')).toBe('1');
  });

  it('never pins on a phone, and Escape in the flyout gives the focus to the tree button', async () => {
    localStorage.setItem('switchboard.changesTreePinned', '1');
    // A phone in landscape: a wide window on a screen whose short side is a phone's.
    vi.spyOn(window.screen, 'width', 'get').mockReturnValue(1400);
    vi.spyOn(window.screen, 'height', 'get').mockReturnValue(400);

    try {
      fixture.start();
      await fixture.openTab();
      expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-pinned')).toBe(false);
      expect(fixture.tree().querySelector('[data-action="tree-pin"]')).toBeNull();
      fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();

      const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

      box.focus();
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
      expect(document.activeElement).toBe(fixture.root.querySelector('.changes-bar .changes-tree-button'));
      expect(document.documentElement.classList.contains('phone')).toBe(true);
    } finally {
      document.documentElement.classList.remove('phone');
    }
  });

  it('is a flyout on a narrow tab, whatever the device chose', async () => {
    localStorage.setItem('switchboard.changesTreePinned', '1');
    fixture.start(600);
    await fixture.openTab();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-pinned')).toBe(false);
    expect(fixture.tree().querySelector('[data-action="tree-pin"]')).toBeNull();
    fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
    // A row chosen in the flyout closes it.
    fixture.row('pool.ts').querySelector<HTMLElement>('.tree-row')!.click();
    await fixture.flush();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
  });

  it('moves between rows with Up and Down, and opens and closes one with Right and Left', async () => {
    fixture.start();
    await fixture.openTab();

    const buttons = () => [...fixture.tree().querySelectorAll<HTMLElement>('.tree-row')];
    const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

    buttons()[0]!.focus();
    press('ArrowDown');
    expect(document.activeElement).toBe(buttons()[1]);
    press('ArrowUp');
    expect(document.activeElement).toBe(buttons()[0]);
    press('ArrowLeft');
    expect(fixture.rows().map(([label]) => label)).not.toContain('pool.ts');
    press('ArrowRight');
    expect(fixture.rows().map(([label]) => label)).toContain('pool.ts');
  });

  it('keeps Ignore whitespace and the layout in the ⋯ menu, reading the diffs again for whitespace', async () => {
    fixture.start();
    await fixture.openTab();
    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();
    expect([...fixture.root.querySelectorAll('.changes-more-menu .scope-text')].map((one) => one.textContent)).toEqual(['Auto', 'Split', 'Stacked', 'Ignore whitespace', 'Hide viewed files', 'Collapse all', 'Expand all', 'Wrap long lines', 'Refresh', 'Show commit dates as committed']);

    fixture.root.querySelector<HTMLElement>('[data-action="changes-layout"][data-layout="stacked"]')!.click();
    expect(localStorage.getItem('switchboard.diffLayoutChoice')).toBe('stacked');
    fixture.root.querySelector<HTMLElement>('[data-action="changes-whitespace"]')!.click();
    expect(fixture.root.querySelector('.changes-more-menu')).toBeNull();
    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();
    expect(fixture.root.querySelector('[data-action="changes-whitespace"]')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('CommitDates_Default_ShowAuthorDatesWithBothDatesInTheTooltip', async () => {
    fixture.start();
    await fixture.openTab();

    const at = (seconds: number) => fullTime(seconds * 1000);

    expect(fixture.rows().find(([label]) => label === 'query the match pool by exact distance')![1]).toBe('3 h ago');
    expect(fixture.row('query the match pool by exact distance').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C3}\nquery the match pool by exact distance\nAuthored ${at(NOW - 3 * 3600)} · Committed ${at(NOW - 3600)}`);
    // Dates that agree are named once.
    expect(fixture.row('drop HNSW rebuild job').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C2}\ndrop HNSW rebuild job\nAuthored ${at(NOW - 4 * 3600)}`);
    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();
    expect(fixture.root.querySelector('[data-action="changes-commit-date"]')!.getAttribute('aria-pressed')).toBe('false');
    expect(localStorage.getItem('switchboard.commitDate')).toBeNull();
  });

  it('CommitDatesToggle_Checked_ShowsCommitterDatesEverywhereAndKeepsTheChoiceOnTheDevice', async () => {
    fixture.start();
    await fixture.openTab();

    const at = (seconds: number) => fullTime(seconds * 1000);
    const compareSub = (label: string) => [...fixture.root.querySelectorAll<HTMLElement>('.changes-bar .compare-menu [data-action="tree-compare-pick"]')].find((one) => one.querySelector('.scope-text')!.textContent === label)!.querySelector('.compare-sub')!.textContent;
    const openCompare = () => {
      fixture.row('drop HNSW rebuild job').querySelector<HTMLElement>('[data-action="tree-menu"]')!.click();
      fixture.tree().querySelector<HTMLElement>('.tree-menu [data-action="tree-compare"]')!.click();
    };

    openCompare();
    expect(compareSub('query the match pool by exact distance')).toBe('3333333 · 3 h ago');
    fixture.root.querySelector<HTMLElement>('.changes-bar .compare-menu input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();
    fixture.root.querySelector<HTMLElement>('[data-action="changes-commit-date"]')!.click();
    expect(fixture.root.querySelector('.changes-more-menu')).toBeNull();
    expect(localStorage.getItem('switchboard.commitDate')).toBe('committed');
    expect(fixture.rows().find(([label]) => label === 'query the match pool by exact distance')![1]).toBe('1 h ago');
    expect(fixture.row('query the match pool by exact distance').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C3}\nquery the match pool by exact distance\nCommitted ${at(NOW - 3600)} · Authored ${at(NOW - 3 * 3600)}`);
    expect(fixture.row('drop HNSW rebuild job').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C2}\ndrop HNSW rebuild job\nCommitted ${at(NOW - 4 * 3600)}`);
    openCompare();
    expect(compareSub('query the match pool by exact distance')).toBe('3333333 · 1 h ago');
    fixture.root.querySelector<HTMLElement>('.changes-bar .compare-menu input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();
    expect(fixture.root.querySelector('[data-action="changes-commit-date"]')!.getAttribute('aria-pressed')).toBe('true');
    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();

    // A stacked base's commit follows the choice too.
    fixture.row('200-match-table').querySelector<HTMLElement>('.tree-row')!.click();
    expect(fixture.rows().find(([label]) => label === 'add match table')![1]).toBe('3 h ago');
    expect(fixture.row('add match table').querySelector('.tree-row')!.getAttribute('title')).toBe(`${C1}\nadd match table\nCommitted ${at(NOW - 3 * 3600)} · Authored ${at(NOW - 5 * 3600)}`);

    // Unchecked, author dates again.
    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();
    fixture.root.querySelector<HTMLElement>('[data-action="changes-commit-date"]')!.click();
    expect(localStorage.getItem('switchboard.commitDate')).toBe('authored');
    expect(fixture.rows().find(([label]) => label === 'query the match pool by exact distance')![1]).toBe('3 h ago');
    expect(fixture.rows().find(([label]) => label === 'add match table')![1]).toBe('5 h ago');
  });

  it('CommitDatesToggle_StorageRefusesTheWrite_KeepsTheChoiceUntilReload', () => {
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

  it('CommitDatesToggle_StoredChoice_StartsTheNextPageWithCommitterDates', async () => {
    localStorage.setItem('switchboard.commitDate', 'committed');
    fixture.start();
    await fixture.openTab();
    expect(fixture.rows().find(([label]) => label === 'query the match pool by exact distance')![1]).toBe('1 h ago');
  });

  it('reads the diffs again ignoring whitespace, as a held diff of the other mode is not this one', async () => {
    fixture.start();
    await fixture.openTab();
    await fixture.flush();

    const diffs = () => fixture.gets.filter((url) => url.startsWith('/v1/conversation/diff'));

    expect(diffs()).toEqual(['/v1/conversation/diff?window=pk&path=src%2Fmatch%2Fpool.ts&sides=0']);
    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();
    fixture.root.querySelector<HTMLElement>('[data-action="changes-whitespace"]')!.click();
    await fixture.flush();
    expect(diffs().at(-1)).toBe('/v1/conversation/diff?window=pk&path=src%2Fmatch%2Fpool.ts&sides=0&ws=ignore');
  });

  it('quotes the lines selected in a diff into the message, with the path, lines, side and revision', async () => {
    fixture.start();
    await fixture.openTab();
    await fixture.flush();
    expect(fixture.root.querySelector('[data-action="diff-quote"]')).toBeNull();

    fixture.viewer!.onSelect!('src/match/pool.ts', { start: 1, end: 2, side: 'additions' });
    fixture.root.querySelector<HTMLElement>('[data-action="diff-quote"]')!.click();
    expect(fixture.root.querySelector<HTMLTextAreaElement>('#composer textarea')!.value).toBe('`src/match/pool.ts:1-2` (new side, on disk):\n```\nconst a = 2;\nkeep();\n```\n');

    fixture.viewer!.onSelect!(null, null);
    expect(fixture.root.querySelector('[data-action="diff-quote"]')).toBeNull();
    // A selection from removed lines into added ones is no one revision's text, so it offers no Quote.
    fixture.viewer!.onSelect!('src/match/pool.ts', { start: 1, end: 2, side: 'deletions', endSide: 'additions' });
    expect(fixture.root.querySelector('[data-action="diff-quote"]')).toBeNull();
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

  it("lays the diffs out by their own width beside a pinned tree", async () => {
    fixture.start();
    await fixture.openTab();

    const pane = fixture.root.querySelector<HTMLElement>('.diff-pane')!;
    const host = fixture.root.querySelector<HTMLElement>('.diff-view > .diff-host')!;

    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 1300 });
    Object.defineProperty(host, 'clientWidth', { configurable: true, value: 880 });
    fixture.root.querySelector<HTMLElement>('[data-action="changes-more"]')!.click();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-pinned')).toBe(true);
    expect(fixture.layouts.at(-1)).toBe('stacked');
  });

  it('indents each nested row past its parent, with a branch row’s chevron before its icon', async () => {
    fixture.start();
    await fixture.openTab();
    fixture.row('200-match-table').querySelector<HTMLElement>('.tree-row')!.click();
    fixture.row('add match table').querySelector<HTMLElement>('.tree-row')!.click();
    await fixture.flush();
    await fixture.flush();

    const depth = (label: string) => Number(fixture.row(label).style.getPropertyValue('--depth'));

    expect(['COMMITS', '201-exact-scan', 'drop HNSW rebuild job'].map(depth)).toEqual([0, 1, 2]);
    expect(['200-match-table', 'add match table', '1.ts'].map(depth)).toEqual([1, 2, 3]);

    const branch = fixture.row('201-exact-scan').querySelector('.tree-row')!;

    expect([...branch.children].map((one) => one.className).slice(0, 2)).toEqual(['tree-twisty codicon codicon-chevron-down', 'codicon codicon-git-branch tree-branch-icon']);

    await fixture.openFilesTab();
    fixture.row('src').querySelector<HTMLElement>('.tree-row')!.click();
    fixture.row('match').querySelector<HTMLElement>('.tree-row')!.click();
    expect(['FILES', 'src', 'match', 'pool.ts'].map(depth)).toEqual([0, 1, 2, 3]);

    // A file's icon sits in the twisty's room, so its name starts where a sibling folder's does, not one icon further in.
    expect(fixture.row('README.md').firstElementChild!.matches('.tree-twisty')).toBe(true);
    expect(fixture.row('README.md').querySelector(':scope > .tree-twisty > .codicon, :scope > .tree-twisty > [class]')).not.toBeNull();
    expect(fixture.row('README.md').querySelector(':scope > .tree-row > .tree-label')!.previousElementSibling).toBeNull();
  });


  it('keeps the bar and its tree button in reach while a file shows, so one click opens the tree again', async () => {
    fixture.start(900);
    await fixture.openTab();
    fixture.root.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    await fixture.openFilesTab();
    fixture.row('README.md').querySelector<HTMLElement>('.tree-row')!.click();
    await fixture.flush();
    await fixture.flush();

    const overlay = fixture.root.querySelector<HTMLElement>('.file-overlay')!;
    const bar = fixture.root.querySelector<HTMLElement>('.changes-bar')!;

    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(false);
    expect(overlay.style.top).toBe(`${bar.offsetHeight}px`);
    expect(overlay.contains(bar)).toBe(false);
    bar.querySelector<HTMLElement>('[data-action="tree-flyout"]')!.click();
    expect(fixture.root.querySelector('.diff-view')!.classList.contains('tree-open')).toBe(true);
  });

  it('filters commits by the paths they change too, opening a base to show its matching commit', async () => {
    fixture.start();
    await fixture.openTab();

    const box = fixture.tree().querySelector<HTMLInputElement>('input[data-tree-search]')!;

    box.value = '0042_match';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(fixture.rows().map(([label]) => label)).toEqual(['CHANGES', 'COMMITS', '202-ui', '201-exact-scan', '200-match-table', 'add match table', 'main']);

    box.value = 'pool.ts';
    box.dispatchEvent(new Event('input', { bubbles: true }));
    expect(fixture.rows().map(([label]) => label)).toEqual(['CHANGES', 'pool.ts', 'COMMITS', '202-ui', '201-exact-scan', 'query the match pool by exact distance', '200-match-table', 'main']);
  });

  it('goes back from a file to the diffs first, then from a range to every change, with the one back in the bar', async () => {
    fixture.start();
    await fixture.openTab();
    fixture.row('query the match pool by exact distance').querySelector<HTMLElement>('[data-action="tree-range"]')!.click();
    await fixture.flush();
    await fixture.flush();
    // A file of the commit's old side is a revision, which the Changes tab shows over its diffs.
    fixture.viewer!.onLine!('src/match/pool.ts', 'old', 1);
    await fixture.flush();

    const back = () => fixture.root.querySelector<HTMLElement>('.changes-bar [data-action="changes-back"]');

    expect(back()!.getAttribute('aria-label')).toBe('Back to the diffs');
    // Back starts the bar for a file and for a range alike, after only the tree's button while the tree is not pinned.
    const actions = () => [...fixture.root.querySelectorAll<HTMLElement>('.changes-bar [data-action]')].map((one) => one.dataset['action']);

    expect(actions()[0]).toBe('changes-back');
    fixture.tree().querySelector<HTMLElement>('[data-action="tree-pin"]')!.click();
    expect(actions().slice(0, 2)).toEqual(['tree-flyout', 'changes-back']);
    back()!.click();
    expect(actions().slice(0, 3)).toEqual(['tree-flyout', 'changes-back', 'changes-menu']);
    expect(fixture.root.querySelector('.file-overlay')).toBeNull();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('3333333 query the match pool by exact distance');
    expect(back()!.getAttribute('aria-label')).toBe('Back to every change since the base');
    back()!.click();
    await fixture.flush();
    expect(fixture.root.querySelector('.changes-range-label')!.textContent).toBe('All changes');
    expect(back()).toBeNull();
  });
});
