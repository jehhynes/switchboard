import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PageGroup } from '@switchboard/shared/routes/listHeaderRoutes';
import { Store } from '../../shell/store.js';
import { listSearch, SEARCH_DELAY_MS } from '../search.js';
import { listGroup, listRow } from '../../test/pageFixtures.js';

describe("the list's search (PRD R63)", () => {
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
      { get: () => ({ groups, header: null }) },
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
    one.clearAll();
    expect(one.get()).toMatchObject({ open: true, query: '', filter: '', range: 0, older: [] });
    expect(shown(one)).toEqual([['progress', [1, 2]], ['done', [3]]]);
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
