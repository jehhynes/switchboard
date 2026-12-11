import { Store } from '../../db/store.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DoneSearch, monthBand, SEARCH_LIMIT, searchWords } from '../doneSearch.js';
import { doneSince } from '../rows.js';
import { BUILT_IN_PROVIDERS, DEFAULT_SETTINGS } from '../../test/providers.js';
import { buildSnapshot } from '../snapshot.js';
import type { SnapshotInputs } from '../snapshot.js';
import { PROVIDERS } from '../../test/helpers.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { migrated } from '../../test/migrated.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

const T0 = new Date(2026, 10, 20, 12).getTime();
const DAY = 86_400_000;
let store: Store;

beforeEach(() => {
  store = migrated.open();
});

afterEach(() => {
  store.close();
});

const inputs = (now = T0): SnapshotInputs => ({
  settings: DEFAULT_SETTINGS,
  keyLabels: BUILT_IN_KEY_LABELS,
  playbooks: [],
  settingsError: null,
  playbookErrors: [],
  enabled: [],
  sources: [],
  held: [],
  holder: null,
  guarded: [],
  resuming: [],
  nodeError: null,
  hookErrors: { claude: null, codex: null },
  sourceErrors: {},
  kinds: {},
  providers: PROVIDERS,
  now,
  configDir: 'C:/cfg',
});

/** A GitHub ticket with one work item, done at `doneAt` or open when null. */
function ticket(key: string, title: string, doneAt: number | null, extra: { snoozed?: boolean; playbook?: string } = {}): number {
  const made = store.work.insertTicket({ source: 'github', sourceKey: key, ref: `#${key}`, sourceId: null, title, url: `https://github.com/o/r/issues/${key}`, assigned: false, pool: false, snoozed: extra.snoozed ?? false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' } as never);
  const item = store.work.insertWorkItem({ ticketId: made.id, playbook: extra.playbook ?? 'dev:develop', status: doneAt === null ? 'unstarted' : 'done', createdAt: (doneAt ?? T0) - DAY } as never);

  if (doneAt !== null) {
    store.work.updateWorkItem(item.id, { doneAt, doneReason: 'operator' });
  }

  return made.id;
}

describe('searchWords and monthBand', () => {
  it('splits on any whitespace in lower case, and names a month', () => {
    expect(searchWords('  Quote  EXPIRY\tmail ')).toEqual(['quote', 'expiry', 'mail']);
    expect(searchWords('   ')).toEqual([]);
    expect(monthBand(new Date(2026, 9, 31, 23).getTime())).toBe('October 2026');
  });
});

describe('DoneSearch', () => {
  it('finds only Done rows before the Done list and from the time asked, newest first, in month bands', () => {
    const start = doneSince(T0);

    ticket('101', 'Quote expiry email', start + DAY);
    ticket('102', 'Quote expiry banner', start - DAY);
    ticket('103', 'Quote expiry rounding', start - 60 * DAY);
    ticket('104', 'Quote expiry open', null);
    ticket('105', 'Quote expiry snoozed', start - 2 * DAY, { snoozed: true });
    const snapshot = buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS);
    const search = new DoneSearch(BUILT_IN_PROVIDERS, LINK_KINDS, WORK_ACTIONS);

    const all = search.search(store, snapshot, inputs(), 'quote EXPIRY', 0, 'C:/w');

    expect(all.rows.map((row) => row.title)).toEqual(['Quote expiry banner', 'Quote expiry rounding']);
    expect(all.rows.map((row) => row.band)).toEqual([monthBand(start - DAY), monthBand(start - 60 * DAY)]);
    expect(all.rows[0]).toMatchObject({ workItemId: expect.any(Number) as number, ticket: 'gh 102', search: expect.stringContaining('Done') });
    expect(all.more).toBe(false);
    expect(search.search(store, snapshot, inputs(), 'quote', start - 30 * DAY, 'C:/w').rows.map((row) => row.title)).toEqual(['Quote expiry banner']);
    expect(search.search(store, snapshot, inputs(), 'quote', start, 'C:/w').rows).toEqual([]);
    expect(search.search(store, snapshot, inputs(), '  ', 0, 'C:/w').rows).toEqual([]);
  });

  it('matches every word in the key, linked pull requests, playbook and branch', () => {
    const old = doneSince(T0) - DAY;
    const id = ticket('18941', 'Inbox badge', old, { playbook: 'dev:review-pr' });

    store.work.addLink({ ticketId: id, label: 'PR', target: 'https://github.com/o/r/pull/19002', reportedAt: old, mentioned: false });
    store.work.linkWorktree({ ticketId: id, path: 'D:/wt/18941', branch: '18941-inbox-badge', linkedBy: 'report' } as never);
    ticket('200', 'Other work', old);
    const snapshot = buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS);
    const titles = (text: string) => new DoneSearch(BUILT_IN_PROVIDERS, LINK_KINDS, WORK_ACTIONS).search(store, snapshot, inputs(), text, 0, 'C:/w').rows.map((row) => row.title);

    expect(titles('gh 18941')).toEqual(['Inbox badge']);
    expect(titles('pr #19002')).toEqual(['Inbox badge']);
    expect(titles('review-pr inbox-badge')).toEqual(['Inbox badge']);
    expect(titles('inbox other')).toEqual([]);
  });

  it("finds an older Done work item by its name and by its ticket's title, and lists it by its name", () => {
    const old = doneSince(T0) - DAY;
    const id = ticket('300', 'Badge counts archived threads', old);

    store.work.updateWorkItem(store.work.workItemsForTicket(id)[0]!.id, { name: 'Inbox badge' });
    const snapshot = buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS);
    const found = (text: string) => new DoneSearch(BUILT_IN_PROVIDERS, LINK_KINDS, WORK_ACTIONS).search(store, snapshot, inputs(), text, 0, 'C:/w').rows.map((row) => [row.title, row.sourceTitle]);

    expect(found('inbox badge')).toEqual([['Inbox badge', 'Badge counts archived threads']]);
    expect(found('archived threads')).toEqual([['Inbox badge', 'Badge counts archived threads']]);
  });

  it('answers at most SEARCH_LIMIT rows and says there are more', () => {
    for (let index = 0; index <= SEARCH_LIMIT; index++) {
      ticket(String(1000 + index), `Bulk ${index}`, doneSince(T0) - DAY - index);
    }

    const found = new DoneSearch(BUILT_IN_PROVIDERS, LINK_KINDS, WORK_ACTIONS).search(store, buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS), inputs(), 'bulk', 0, 'C:/w');

    expect(found.rows).toHaveLength(SEARCH_LIMIT);
    expect(found.rows[0]!.title).toBe('Bulk 0');
    expect(found.more).toBe(true);
  });

  it('reads the range again for a new snapshot, and not for the same one', () => {
    const old = doneSince(T0) - DAY;

    ticket('1', 'Alpha work', old);
    const search = new DoneSearch(BUILT_IN_PROVIDERS, LINK_KINDS, WORK_ACTIONS);
    const first = buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS);

    expect(search.search(store, first, inputs(), 'work', 0, 'C:/w').rows).toHaveLength(1);
    ticket('2', 'Beta work', old - 1);
    // The same snapshot keeps the texts it read; the store's change builds a new snapshot, which reads them again.
    expect(search.search(store, first, inputs(), 'work', 0, 'C:/w').rows.map((row) => row.title)).toEqual(['Alpha work']);
    expect(search.search(store, buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS), inputs(), 'work', 0, 'C:/w').rows.map((row) => row.title)).toEqual(['Alpha work', 'Beta work']);
  });
});
