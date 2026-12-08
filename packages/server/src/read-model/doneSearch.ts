/**
 * The list's search of work done before its Done list (PRD R63): the page filters the rows it has, and asks the server only when the operator widens
 * the searched range past them.
 */
import type { Link, Ticket } from '@switchboard/domain/model';
import type { ProviderDeclarations } from '@switchboard/domain/contract/provider';
import type { Store } from '@switchboard/core/db/store';
import type { LinkKinds } from '@switchboard/domain/links/linkKinds';
import type { WorkActions } from '../work-item-actions/workActions.js';
import { pageRow, searchText } from './readModel.js';
import type { PageRow } from './readModel.js';
import { doneSince } from './rows.js';
import { workItemViews } from './snapshot.js';
import type { Snapshot, SnapshotInputs, WorkItemView } from './snapshot.js';

/** The most rows one search answers; the page says there are more. */
export const SEARCH_LIMIT = 100;

export interface DoneSearchResult {
  /** The matching Done rows, newest first, each in a band named by its month, such as `October 2026`. */
  rows: PageRow[];
  /** Whether more rows matched than `SEARCH_LIMIT`. */
  more: boolean;
}

/** The words of a search, in lower case; a row matches when its search text holds every one. */
export function searchWords(text: string): string[] {
  return text.toLocaleLowerCase().split(/\s+/).filter((word) => word !== '');
}

/** An older Done row's band: its month, such as `October 2026`. */
export function monthBand(doneAt: number): string {
  return new Date(doneAt).toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

/**
 * Searches Done rows from a time up to the start of the snapshot's Done list. The search texts of a range are read once per snapshot, because
 * each change to the store builds a new one, so the searches as the operator types filter them in memory; only matches get a whole view.
 */
export class DoneSearch {
  #texts: { snapshot: Snapshot; since: number; until: number; entries: Array<{ id: number; text: string }> } | null = null;

  /** `providers` show each found work item's sessions, `linkKinds` name its links, and its rows offer those of `actions` that apply. */
  constructor(
    private readonly providers: ProviderDeclarations,
    private readonly linkKinds: LinkKinds,
    private readonly actions: WorkActions,
  ) {}

  search(store: Store, snapshot: Snapshot, inputs: SnapshotInputs, text: string, since: number, windows: string): DoneSearchResult {
    const words = searchWords(text);
    const until = doneSince(inputs.now);

    if (words.length === 0 || since >= until) {
      return { rows: [], more: false };
    }

    const matched: number[] = [];

    for (const entry of this.#entries(store, snapshot, since, until)) {
      if (words.every((word) => entry.text.includes(word))) {
        matched.push(entry.id);

        if (matched.length > SEARCH_LIMIT) {
          break;
        }
      }
    }

    const { views } = workItemViews(store, inputs, this.providers, store.work.workItemsAmong(matched.slice(0, SEARCH_LIMIT)));
    const order = new Map(matched.map((id, index) => [id, index]));

    return {
      rows: views.sort((a, b) => order.get(a.id)! - order.get(b.id)!).map((item) => pageRow(snapshot, item, 'done', inputs.now, windows, monthBand(item.doneAt ?? item.createdAt), this.linkKinds, this.actions)),
      more: matched.length > SEARCH_LIMIT,
    };
  }

  #entries(store: Store, snapshot: Snapshot, since: number, until: number): Array<{ id: number; text: string }> {
    const kept = this.#texts;

    if (kept !== null && kept.snapshot === snapshot && kept.since === since && kept.until === until) {
      return kept.entries;
    }

    const entries = store.work.doneSearchEntries(since, until).map((entry) => {
      const shown = {
        status: 'done' as const,
        playbook: entry.playbook,
        taskPrompt: entry.prompted ? '' : null,
        interactive: entry.interactive,
        moved: entry.ticket.adhocKey !== null && entry.first,
        ticket: entry.ticket as Ticket,
        links: entry.links.map((target) => ({ target }) as Link),
        worktree: entry.branch === null ? null : ({ branch: entry.branch } as WorkItemView['worktree']),
      };

      return { id: entry.id, text: searchText(shown, 'done', snapshot, this.linkKinds).toLocaleLowerCase() };
    });

    this.#texts = { snapshot, since, until, entries };

    return entries;
  }
}
