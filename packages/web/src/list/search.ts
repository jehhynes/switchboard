// The list's search: the `search` slice, which holds the box, the filter it applied, the searched range and the Done rows the server
// found before the Done list, and the commands that change it. Only this module writes the slice; the list reads it through `filtered`.
import type { PageGroup, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import { DONE_SEARCH } from '@volant/shared/routes/listHeaderRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Store } from '../shell/store.js';
import type { ListSlice } from './listSlice.js';

/** The search box searches once it holds this many characters. */
export const SEARCH_MINIMUM = 3;
/** And this long after the last key. */
export const SEARCH_DELAY_MS = 250;
/** The searched ranges, as the range menu names them; the first is the Done list's two weeks, which the page has, the others ask the server. */
export const RANGES = ['Last 2 weeks', 'Last month', 'Last 3 months', 'All time'] as const;

/** A key without `gh`, `PR` or `#`, in lower case, so `#107` and `PR #107` name the row whose key is `gh 107`. */
export function bareKey(key: string): string {
  let bare = key.trim().toLowerCase();

  for (const prefix of ['gh ', 'pr ']) {
    if (bare.startsWith(prefix)) {
      bare = bare.slice(prefix.length).trimStart();
    }
  }

  return bare.replace(/^#+/, '');
}

/** Whether the text is a number, or a shown row's ticket key or link key, older Done rows the server found included, which the search takes at once rather than after the delay. */
export function isKey(text: string, groups: readonly PageGroup[]): boolean {
  const bare = bareKey(text);

  return (bare !== '' && /^[0-9]+$/.test(bare)) || groups.some((group) => group.rows.some((row) => bareKey(row.ticket) === bare || row.links.some((link) => bareKey(link.label) === bare)));
}

/** Whether a row's search text holds every word of the filter, ignoring case. */
export function matches(search: string, filter: string): boolean {
  const text = search.toLocaleLowerCase();

  return filter.toLocaleLowerCase().split(/\s+/).filter((word) => word !== '').every((word) => text.includes(word));
}

/** The epoch milliseconds a range searches from: a month or three months back, or 0 for all time. */
export function rangeSince(range: number, now: number): number {
  if (range >= RANGES.length - 1) {
    return 0;
  }

  // As .NET's AddMonths: a day the target month lacks becomes its last day, so March 31 less a month is February 28, not March 3.
  const since = new Date(now);
  const day = since.getDate();

  since.setDate(1);
  since.setMonth(since.getMonth() - (range === 1 ? 1 : 3));
  since.setDate(Math.min(day, new Date(since.getFullYear(), since.getMonth() + 1, 0).getDate()));
  return since.getTime();
}

/**
 * The list a search shows: Done's rows, then those the server found before them, and in every group only the rows that match, groups with
 * none left out. Without a search, the list as it is.
 */
export function filterGroups(groups: readonly PageGroup[], filter: string, older: readonly PageRow[]): PageGroup[] {
  if (filter.trim() === '') {
    return [...groups];
  }

  return groups.flatMap((group) => {
    const listed = new Set(group.rows.map((row) => row.workItemId));
    const all = group.key === 'done' ? [...group.rows, ...older.filter((row) => !listed.has(row.workItemId))] : group.rows;
    const rows = all.filter((row) => matches(row.search, filter));

    return rows.length === 0 ? [] : [{ ...group, rows }];
  });
}

/** The search's state: the box, what it applied, its range, and the rows the server found before the Done list. */
export interface Search {
  readonly open: boolean;
  /** The box's text. */
  readonly query: string;
  /** The text the list is filtered by; empty for none. */
  readonly filter: string;
  /** An index of `RANGES`. */
  readonly range: number;
  readonly older: readonly PageRow[];
  readonly more: boolean;
  readonly pending: boolean;
  readonly error: string | null;
}

export const NO_SEARCH: Search = { open: false, query: '', filter: '', range: 0, older: [], more: false, pending: false, error: null };

/**
 * Adds the search slice to the store; `list` gives the rows whose keys the box takes at once, read as it is typed in; `post` asks the server for
 * older Done rows, and `signal` ends the search's timer with the page.
 */
export function listSearch(store: Store, list: Pick<ListSlice, 'get' | 'subscribe'>, post: Post, now: () => number, signal: AbortSignal) {
  const slice = store.own<'search', Search>('search', NO_SEARCH);
  const update = (change: Partial<Search>): void => slice.set({ ...slice.get(), ...change });
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Each search asked of the server, so a newer search or range drops an older answer.
  let run = 0;
  const cancelTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  signal.addEventListener('abort', cancelTimer);

  // The rows found further back name repositories as the settings did when found, so a change of `repos` or `primaryRepo` asks again, and the
  // answer to an earlier ask is dropped.
  const repoSettings = (): string => {
    const header = list.get().header;

    return header === null ? '' : JSON.stringify([header.repos, header.primaryRepo]);
  };
  let named = repoSettings();
  const unsubscribe = list.subscribe(() => {
    const current = repoSettings();

    if (current === named) {
      return;
    }

    const before = named;

    named = current;

    if (before !== '' && slice.get().older.length > 0) {
      void searchOlder();
    }
  });

  signal.addEventListener('abort', unsubscribe);

  /** Asks the server for the Done rows before the Done list, when the range reaches past it. */
  const searchOlder = async (): Promise<void> => {
    const { filter, range } = slice.get();

    if (filter.trim() === '' || range === 0) {
      return;
    }

    const asked = ++run;

    update({ pending: true });

    const answer = await call(post, DONE_SEARCH, { text: filter.trim(), since: rangeSince(range, now()) });

    if (asked !== run) {
      return;
    }

    update({
      pending: false,
      error: 'failed' in answer ? `Volant Code could not search further back: ${String(answer.failed.body['error'] ?? 'no answer')}` : null,
      older: 'failed' in answer ? [] : answer.value.rows,
      more: 'value' in answer && answer.value.more,
    });
  };
  /** Sets the filter, and the range when given, dropping the rows found for the one before, and asks the server again. */
  const apply = (change: { filter?: string; range?: number }): void => {
    run++;
    update({ ...change, pending: false, error: null, more: false, older: [] });
    void searchOlder();
  };
  const applyFilter = (text: string): void => {
    if (slice.get().filter !== text) apply({ filter: text });
  };
  /** Empties the box and the filter and sets the range back to the first, so every row shows. */
  const clear = (): void => {
    cancelTimer();
    update({ query: '' });

    if (slice.get().range !== 0) {
      apply({ filter: '', range: 0 });
    } else {
      applyFilter('');
    }
  };

  return {
    get: (): Search => slice.get(),
    subscribe: slice.subscribe,
    /** The list to draw: filtered while a search applies, with the rows the server found before the Done list. */
    filtered: (groups: readonly PageGroup[]): { groups: PageGroup[]; filtering: boolean } => {
      const { filter, older } = slice.get();

      return { groups: filterGroups(groups, filter, older), filtering: filter.trim() !== '' };
    },
    /** Shows or hides the box; hiding it clears the search and its range. */
    setOpen: (open: boolean): void => {
      update({ open });

      if (!open) clear();
    },
    /**
     * The box's text: searched `SEARCH_DELAY_MS` after the last key from `SEARCH_MINIMUM` characters, at once for a key of a row of the list or
     * of the rows found; shorter text shows every row.
     */
    type: (query: string): void => {
      const { groups } = list.get();

      update({ query });
      cancelTimer();

      const text = query.trim();

      if (text === '') {
        applyFilter('');
      } else if (isKey(text, [...groups, { key: 'older', title: '', glyph: '', empty: null, rows: [...slice.get().older] }])) {
        applyFilter(bareKey(text));
      } else if (text.length < SEARCH_MINIMUM) {
        applyFilter('');
      } else {
        timer = setTimeout(() => {
          timer = null;
          applyFilter(query);
        }, SEARCH_DELAY_MS);
      }
    },
    /** Empties the box and the filter and sets the range back. */
    clear,
    /** Searches the range at `range` of `RANGES`, kept within them. */
    setRange: (range: number): void => {
      const next = Math.max(0, Math.min(RANGES.length - 1, range));

      if (next !== slice.get().range) apply({ range: next });
    },
  };
}

export type ListSearch = ReturnType<typeof listSearch>;
