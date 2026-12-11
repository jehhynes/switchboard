import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageGroup, PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import { Store } from '../../shell/store.js';
import { listSearch, SEARCH_DELAY_MS } from '../search.js';
import { listGroup, listRow } from '../../test/pageFixtures.js';

describe("the list's search", () => {
  const groups: PageGroup[] = [listGroup('progress', [listRow(1, { search: 'Fix the inbox · gh 1' }), listRow(2, { search: 'Quotes · gh 2' })]), listGroup('done', [listRow(3, { search: 'Old inbox fix · gh 3' })])];
  const shown = (search: ReturnType<typeof listSearch>) => search.filtered(groups).groups.map((group) => [group.key, group.rows.map((row) => row.workItemId)]);
  let page: AbortController;
  let asked: Array<Record<string, unknown>>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    page = new AbortController();
    asked = [];
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const search = () =>
    listSearch(
      new Store(),
      { get: () => ({ groups, header: null }), subscribe: () => () => {} },
      async (_name, body) => {
        asked.push(body);
        return { status: 200, body: { rows: [listRow(9, { search: 'Older inbox · gh 9' })], more: false } };
      },
      () => new Date(2026, 10, 21, 12).getTime(),
      page.signal,
    );

  it('filters the list from its slice, adds the Done rows the server found for a range past two weeks, and shows every row again once cleared', async () => {
    const one = search();

    one.setOpen(true);
    one.type('inbox');
    expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3]]]);
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    expect(shown(one)).toEqual([['progress', [1]], ['done', [3]]]);
    expect(asked).toEqual([]);
    one.setRange(1);
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1]], ['done', [3, 9]]]));
    expect(asked).toEqual([{ text: 'inbox', since: new Date(2026, 9, 21, 12).getTime() }]);
    one.clear();
    expect(one.get()).toMatchObject({ open: true, query: '', filter: '', range: 0, older: [] });
    expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3]]]);
  });

  it('asks again for the rows found further back once the repositories or the primary repository change, dropping an answer asked before', async () => {
    const header = (primaryRepo: string) => ({ notices: [], sources: [], repos: [{ name: 'acme/app', folder: 'D:/git/app' }], primaryRepo, schedules: [], autoStart: true, providers: [] }) as PageHeader;
    let listed = { groups, header: header('') };
    const listeners: Array<() => void> = [];
    const answers: Array<(rows: number) => void> = [];
    const one = listSearch(
      new Store(),
      { get: () => listed, subscribe: (listener) => (listeners.push(listener as () => void), () => {}) },
      (_name, body) => {
        asked.push(body);
        return new Promise((done) => answers.push((id) => done({ status: 200, body: { rows: [listRow(id, { search: `Older inbox · gh ${id}` })], more: false } })));
      },
      () => new Date(2026, 10, 21, 12).getTime(),
      page.signal,
    );
    const change = (next: typeof listed) => {
      listed = next;
      for (const listener of listeners) listener();
    };

    one.setOpen(true);
    one.type('inbox');
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    one.setRange(1);
    answers[0]!(9);
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1]], ['done', [3, 9]]]));

    // A list change that leaves the repositories as they were asks nothing.
    change({ groups: [...groups], header: header('') });
    expect(asked).toHaveLength(1);

    change({ groups, header: header('acme/app') });
    expect(asked).toHaveLength(2);
    change({ groups, header: header('') });
    expect(asked).toHaveLength(3);
    // The answer to the second ask comes last and is dropped; the third's shows.
    answers[2]!(11);
    await vi.waitFor(() => expect(shown(one)).toEqual([['progress', [1]], ['done', [3, 11]]]));
    answers[1]!(10);
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
    expect(shown(one)).toEqual([['progress', [1]], ['done', [3, 11]]]);
  });

  it('applies no text typed before the page closed', () => {
    const one = search();

    one.setOpen(true);
    one.type('inbox');
    page.abort();
    vi.advanceTimersByTime(SEARCH_DELAY_MS);
    expect(one.get().filter).toBe('');
    expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3]]]);
  });
});
