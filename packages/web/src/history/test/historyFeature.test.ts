import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { HistoryEntry, HistoryView, PageRow, ScopeView } from '@switchboard/protocol';
import { historyFeature } from '../historyFeature.js';
import type { Answer } from '../../connection/request.js';
import { mount } from '../../shell/island.js';
import { parseRoute } from '../../shell/route.js';
import { pageMoments } from '../../shell/moments.js';
import { Store } from '../../shell/store.js';
import { opened as openedSlice } from '../../tabs/tabs.js';
import { markdownHandlers } from '../../test/pageFixtures.js';
import { h } from 'preact';
import type { ComponentChild } from 'preact';
import { MarkdownLinksContext } from '../../markdown/markdownLinks.js';

const row: PageRow = { workItemId: 1, ticketId: null, title: 'Inbox badge', priority: null, time: null, ticket: 'gh 77', sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: { ticketId: 77, key: 'gh 77' } };
/** An open History reads the server again every 30 seconds (architecture.md § Web page, History). */
const REFRESH_MS = 30_000;
const entry = (key: string, at: number): HistoryEntry => ({ key, at, category: 'session', icon: 'pulse', text: `State ${key}`, lines: [], detail: null, shortId: null, links: [], tone: null, refused: null, stateChange: true, stateId: null, body: null, stage: false });
/** A ticket's History whose work item's group holds a run of seven state changes, more than a run shows before it collapses. */
const runView: HistoryView = {
  key: 'gh 77',
  title: 'Inbox badge',
  url: '',
  repo: null,
  status: 'Running',
  tone: null,
  playbook: null,
  facts: [],
  links: [],
  sections: [{ key: 'w1', workItemId: 1, title: 'dev:build', status: 'Running', tone: null, facts: [], prompt: null, entries: Array.from({ length: 7 }, (_, index) => entry(`s${index}`, index * 60_000)) }],
};
const scope: ScopeView = { kind: 'page', key: 'pk', folder: 'D:/w', title: 'Item 1', scopeGen: 1, workItem: null, workItemId: 1, cwd: 'D:/w', sessionId: 's1' };

// The History feature built from its declared inputs alone: a store, a post, hosts and the page's callbacks, no page around it.
describe('the History feature (historyFeature.ts)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const build = (answer: (name: string) => Answer) => {
    const store = new Store();
    const opened = openedSlice(store);
    const page = new AbortController();
    const posts: Array<{ name: string; body: Record<string, unknown> }> = [];
    // In the page, as a pane host is.
    const pane = document.body.appendChild(document.createElement('div'));

    onTestFinished(() => pane.remove());
    const noop = (): void => {};
    const moments = pageMoments();
    const feature = historyFeature(
      store,
      async (name, body) => (posts.push({ name, body }), answer(name)),
      page.signal,
      document.createElement('div'),
      { row: () => row, scope: () => scope, state: () => null, icons: () => ({}), now: () => 0, local: () => true, scrollPlaces: () => ({}), opened, moments },
      { choose: noop, show: noop, closeTab: noop, openLink: noop, openFile: noop, openFolder: noop, openSession: noop, drawDiagrams: noop, links: markdownHandlers() },
    );
    let shownTab: string | null = null;
    /** A draw that shows the tab `tab`, or none, with the History pane drawn as the page draws it. */
    const follow = (tab: string | null): void => {
      shownTab = tab;
      moments.shown.announce({ tab, turnEnded: false });
      mount(pane, h(MarkdownLinksContext.Provider, { value: markdownHandlers() }, feature.kind.pane.draw(pane) as ComponentChild));
    };

    // The page draws again on each change of History's reads and the operator's settings.
    for (const slice of feature.changes) slice.subscribe(() => follow(shownTab));

    return { feature, follow, opened, page, posts, pane };
  };

  it("reads its ticket's History by its route while it shows, never while hidden, and not after the page ends", async () => {
    vi.useFakeTimers();
    const { follow, page, posts } = build(() => ({ status: 409, body: { error: 'Unknown ticket 77.' }, failure: 'refused' }));
    const reads = () => posts.map((one) => `${one.name} ${String(one.body['ticketId'])}`);

    follow(null);
    await vi.advanceTimersByTimeAsync(2 * REFRESH_MS);
    expect(reads()).toEqual([]);

    follow('history');
    await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
    expect(reads()).toEqual(['page-history 77']);
    await vi.advanceTimersByTimeAsync(1);
    expect(reads()).toEqual(['page-history 77', 'page-history 77']);

    follow(null);
    await vi.advanceTimersByTimeAsync(2 * REFRESH_MS);
    expect(reads()).toHaveLength(2);

    follow('history');
    expect(reads()).toHaveLength(3);
    page.abort();
    await vi.advanceTimersByTimeAsync(2 * REFRESH_MS);
    expect(reads()).toHaveLength(3);
  });

  it("shows the server's refusal of the read where the History draws", async () => {
    const { follow, pane } = build(() => ({ status: 409, body: { error: 'Unknown ticket 77.' }, failure: 'refused' }));

    follow('history');
    await vi.waitFor(() => expect(pane.querySelector('.hist-error')?.textContent).toBe('Unknown ticket 77.'));
  });

  it('opens for the work item an address names, and closes when another work item opens', () => {
    const { feature, opened } = build(() => ({ status: 409, body: {}, failure: 'refused' }));

    expect(feature.kind.shows()).toBe(false);
    expect(feature.kind.open(parseRoute('#w=1&t=history'))).toBe(true);
    expect(feature.kind.shows()).toBe(true);

    opened.open(2);
    expect(feature.kind.shows()).toBe(false);
  });

  it("keeps `history: true` in the work item's kept tabs while open, opens or closes from what was kept, and refuses a value not a flag", () => {
    const { feature } = build(() => ({ status: 409, body: {}, failure: 'refused' }));

    expect(feature.tabs.keep()).toEqual({});
    feature.tabs.restore({ history: true }, 1);
    expect(feature.kind.shows()).toBe(true);
    expect(feature.tabs.keep()).toEqual({ history: true });
    feature.tabs.restore({}, 1);
    expect(feature.kind.shows()).toBe(false);
    expect([true, false, 'yes', 1, undefined].map((history) => feature.tabs.valid({ history }))).toEqual([true, true, false, false, true]);
  });

  it('keeps a run the operator opened when drawn anew until Collapse all, and shows the chips on Filters', async () => {
    const { follow, pane } = build(() => ({ status: 200, body: { view: runView, categories: [{ key: 'session', label: 'Sessions', icon: 'terminal' }] }, failure: null }));

    follow('history');
    await vi.waitFor(() => expect(pane.querySelector('details[data-run]')).not.toBeNull());
    const run = pane.querySelector<HTMLDetailsElement>('details[data-run]')!;

    run.open = true;
    run.dispatchEvent(new Event('toggle'));
    // Drawn anew, as when the tab shows again, it is still open.
    mount(pane, null);
    follow('history');
    expect(pane.querySelector<HTMLDetailsElement>('details[data-run]')?.open).toBe(true);
    pane.querySelector<HTMLElement>('[aria-label="Collapse all"]')!.click();
    // The toggle the run's drawing queued, which comes after Collapse all took it away, does not open it again.
    await new Promise((resolve) => setTimeout(resolve, 0));
    pane.querySelector<HTMLElement>('.hist-group-toggle')!.click();
    expect(pane.querySelector<HTMLDetailsElement>('details[data-run]')?.open).toBe(false);

    expect(pane.querySelector('.hist-tools')?.classList.contains('chips-open')).toBe(false);
    pane.querySelector<HTMLElement>('.hist-chips-toggle')!.click();
    expect(pane.querySelector('.hist-tools')?.classList.contains('chips-open')).toBe(true);
    expect(pane.querySelector('.hist-chips-toggle')?.getAttribute('aria-expanded')).toBe('true');
  });
});
