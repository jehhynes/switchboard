// The end of a search's results (PRD R63), after the list while the search filters it (search.ts).
import { RANGES } from './search.js';
import type { ListSearch } from './search.js';

/** What found nothing, Searching… or the server's refusal, and how to search further back; nothing without a search. `empty`: whether the list shows no row. */
export function SearchEnd({ search, empty }: { search: ListSearch; empty: boolean }) {
  const shown = search.get();
  const filter = shown.filter.trim();

  if (!shown.open || filter === '') {
    return null;
  }

  const last = RANGES.length - 1;
  const none = empty && !shown.pending;
  const noneText = shown.range === last ? `No matches for “${filter}”.` : `No matches for “${filter}” in the ${RANGES[shown.range]!.toLowerCase()}.`;
  const note = shown.error ?? (shown.pending ? 'Searching…' : shown.more ? `Showing the newest ${shown.older.length} matches from before the last 2 weeks. Add words to narrow the search.` : null);
  const links = [
    shown.range < last ? (
      <button type="button" class="link" data-action="list-search-further" onClick={() => search.setRange(shown.range + 1)}>
        Search further back
      </button>
    ) : null,
    none && shown.range < last - 1 ? (
      <button type="button" class="link" data-action="list-search-all" onClick={() => search.setRange(last)}>
        All time
      </button>
    ) : null,
    none ? (
      <button type="button" class="link" data-action="list-search-clear" onClick={(event) => {
        search.clear();
        // The link goes with the search it clears; the box takes the focus for the next one.
        event.currentTarget.ownerDocument.querySelector<HTMLElement>('.search-box')?.focus();
      }}>
        Clear search
      </button>
    ) : null,
  ].filter((one) => one !== null);

  return (
    <div class="search-end" data-key="search-end" key="search-end">
      {none ? <p class="search-none">{noneText}</p> : null}
      {note === null ? null : (
        <p class="search-note" role="status">
          {note}
        </p>
      )}
      {links.length === 0 ? null : <div class="search-links">{links}</div>}
    </div>
  );
}
