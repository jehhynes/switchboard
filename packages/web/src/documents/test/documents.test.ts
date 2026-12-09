import { beforeEach, describe, expect, it } from 'vitest';
import type { PageEvent } from '@switchboard/shared/routes/pageEvents';
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';
import type { ScopeView } from '@switchboard/shared/routes/selectionRoutes';
import { Store } from '../../shell/store.js';
import type { SavedTabs } from '../../tabs/tabCommands.js';
import { documents } from '../documents.js';
import type { DocumentPorts } from '../documents.js';
import type { Answer } from '../../connection/request.js';
import { deviceStorage } from '../../shell/deviceStorage.js';
import type { TabKind, TabView } from '../../tabs/tabs.js';
import { markdownHandlers, showKindPane } from '../../test/pageFixtures.js';
import { mount } from '../../shell/island.js';
import { pageMoments } from '../../shell/moments.js';

const SEEN = 'switchboard.artifactsSeen';
const artifact = (path: string, updatedAt: number): ArtifactView => ({ path, owner: 'chat', kind: 'note', title: path, ext: 'md', type: 'markdown', updatedAt });
const ok: Answer = { status: 200, body: { tabs: { tab: null, closed: [] } }, failure: null };
type Closed = { path: string; updatedAt: number };

/** A kind with nothing of its own, as the column's fallback. */
const stub = (id: string): TabKind => ({ id, tabs: () => [], shows: () => true, pane: { Pane: () => null }, open: () => false, route: () => ({ t: id }) });

// The documents built from their arguments alone: a store, a post, the work item and its artifacts, device storage and the tab choice they
// ask of, no page around them.
describe('the documents (documents.ts)', () => {
  beforeEach(() => localStorage.clear());

  const build = (options: { answer?: Answer } = {}) => {
    const page = new AbortController();
    const posts: Array<{ name: string; body: Record<string, unknown> }> = [];
    const chosen: string[] = [];
    const closedTabs: string[] = [];
    const history = stub('history');
    const now = {
      workItemId: 1 as number | null,
      artifacts: [artifact('chat/a.md', 1_000), artifact('chat/b.md', 2_000)],
      shown: history,
      /** Whether the phone's list covers the panes. */
      listing: false,
      column: history,
      saves: 0,
      draws: 0,
    };
    const reads: string[] = [];
    const moments = pageMoments();
    const store = new Store();
    const ports: DocumentPorts = {
      store,
      moments,
      post: async (name, body) => (posts.push({ name, body }), options.answer ?? ok),
      newOp: () => `op${posts.length + 1}`,
      storage: deviceStorage(() => localStorage),
      signal: page.signal,
      requests: { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>), fetch: async (url) => {
        const path = new URL(String(url), 'http://server').searchParams.get('path') ?? '';

        reads.push(path);
        // The server names the artifact a file is, by its real path.
        const named = now.artifacts.find((one) => `D:/w/${one.path}` === path);

        return new Response(JSON.stringify({ path, name: path.split('/').pop(), kind: 'text', contents: 'x', tooLarge: false, size: 1, entries: null, more: false, modified: null, ...(named === undefined ? {} : { artifact: named.path }) }), { status: 200 });
      } },
      now: () => 5_000,
      loadDiff: async () => null,
      pollMs: 60_000,
    };
    // The server's tabs for the work item, as the tab choice's slice holds them.
    const saved = store.own<'savedTabs', SavedTabs | null>('savedTabs', null);
    const clears = new Set<() => void>();
    // The tab choice, as far as the documents use it: the server's tabs for the work item, and the tabs chosen, shown and closed.
    const tabs = {
      shown: () => now.shown,
      showing: () => (now.listing ? null : now.shown),
      saved: saved.get,
      subscribeClear: (listener: () => void) => (clears.add(listener), () => void clears.delete(listener)),
      choose: (kind: TabKind) => void (chosen.push(kind.id), (now.shown = kind)),
      open: (kind: TabKind) => void (chosen.push(kind.id), (now.shown = kind)),
      sideFallback: () => history,
      replaceColumn: (from: TabKind, to: TabKind) => now.column === from && ((now.column = to), true),
      saveTab: () => void now.saves++,
      closeTab: (id: string) => void closedTabs.push(id),
    };
    const scope = (): ScopeView | null => (now.workItemId === null ? null : { kind: 'page', key: 'pk', folder: null, title: 'Work item', scopeGen: 1, workItem: null, workItemId: now.workItemId, cwd: null, sessionId: null });
    const shownSession = store.own<'session', { scope: ScopeView | null; session: null }>('session', { scope: scope(), session: null });
    const feature = documents(
      ports,
      {
        connection: { key: () => 'pk', subscribe: () => () => {} },
        session: { scope: () => shownSession.get().scope, session: () => null, subscribe: shownSession.subscribe },
        tabs,
        repository: { openFolder: () => {} },
        composer: { quote: () => {} },
      },
    );
    /** Shows another work item, or none. */
    const show = (workItemId: number | null): void => {
      now.workItemId = workItemId;
      shownSession.set({ scope: scope(), session: null });
    };

    // The documents' changes, after each of which the page draws.
    for (const slice of feature.changes) slice.subscribe(() => void now.draws++);
    // The work item's artifacts, from the stream.
    const artifacts = (list: ArtifactView[]): void => {
      now.artifacts = list;
      feature.apply({ type: 'hello', key: 'pk', artifacts: list } as PageEvent, false);
    };

    artifacts(now.artifacts);
    /** The artifact tabs the strip shows, by path, with the kind shown under it. */
    const tabsShown = (): TabView[] => [...feature.artifactsKind.tabs({ shown: now.shown.id, layout: 'wide', pick: () => {} })];

    /** The artifacts' tabs and More rows the strip draws, drawn into a host of their own. */
    const strip = (): HTMLElement => {
      const context = { shown: now.shown.id, layout: 'wide' as const, pick: () => {} };
      const host = document.createElement('div');

      mount(host, [...feature.artifactsKind.tabs(context).flatMap((one) => [one.tab(), one.row()]), ...(feature.artifactsKind.more?.(context) ?? []).map((one) => one.row())]);
      return host;
    };
    /** Presses an artifact's More row, as the operator's choice. */
    const pressArtifact = (path: string): void => strip().querySelector<HTMLElement>(`.menu-row[data-path="${path}"]`)!.click();

    /** A `hello` or a `tabs` event with the server's closed tabs for a work item: the tab choice's slice takes them, then the documents the event. */
    const server = (type: 'hello' | 'tabs', workItemId: number, closed: Closed[], opId?: string): void => {
      const event = (type === 'hello' ? { type, key: 'pk', artifacts: now.artifacts } : { type, workItemId, tabs: { tab: null, closed }, ...(opId === undefined ? {} : { opId }) }) as PageEvent;

      saved.set({ workItemId, tab: null, closed, ...(opId === undefined ? {} : { opId }) });
      feature.apply(event, false);
      moments.event.announce({ type, before: null, data: event, reconnected: false });
    };
    /** A choice of another tab or work item, which ends the artifact chosen. */
    const clear = (): void => clears.forEach((listener) => listener());

    /** The artifact chosen, as the work item's kept tabs keep it. */
    const shownArtifact = (): unknown => feature.tabs.keep()['artifact'];

    return { feature, moments, page, posts, chosen, closedTabs, now, reads, tabs: tabsShown, artifacts, server, shownArtifact, choose: pressArtifact, strip, show, clear, saved };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("closes an artifact's tab at its version for every device, and a `tabs` event older than the close does not open it again", async () => {
    const { feature, shownArtifact, posts, now, tabs, artifacts, server, choose } = build();

    server('hello', 1, []);
    choose('chat/a.md');
    expect(now.shown).toBe(feature.artifactsKind);
    expect(shownArtifact()).toBe('chat/a.md');
    expect(now.saves).toBe(1);

    feature.artifactsKind.close!(tabs().find((tab) => tab.subject === 'chat/a.md')!);
    expect(posts).toEqual([{ name: 'page-tabs', body: { workItemId: 1, close: { path: 'chat/a.md', updatedAt: 1_000 }, opId: 'op1' } }]);
    expect(shownArtifact()).toBeNull();
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md']);
    expect(feature.artifactsKind.more!({ shown: now.shown.id, layout: 'wide', pick: () => {} })).toHaveLength(1);

    // Another device's event sent before the close leaves it closed; the close's own echo is the server's word from then on.
    server('tabs', 1, []);
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md']);
    server('tabs', 1, [{ path: 'chat/a.md', updatedAt: 1_000 }], 'op1');
    server('tabs', 1, []);
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md', 'chat/a.md']);

    // A newer version opens it again; another work item's closed tabs close nothing here.
    server('tabs', 1, [{ path: 'chat/b.md', updatedAt: 2_000 }]);
    artifacts([artifact('chat/a.md', 1_000), artifact('chat/b.md', 3_000)]);
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md', 'chat/a.md']);
    server('hello', 2, [{ path: 'chat/a.md', updatedAt: 1_000 }]);
    expect(tabs()).toHaveLength(2);
  });

  it('opens a closed artifact again only when chosen, posting its reopen, and stops waiting for a refused reopen', async () => {
    const { feature, shownArtifact, posts, now, chosen, reads, tabs, server, choose } = build({ answer: { status: 409, body: { error: 'Not now.' }, failure: null } });

    // A restored file tab the server names as a closed artifact gives way to nothing, as no choice of the operator's.
    server('hello', 1, [{ path: 'chat/a.md', updatedAt: 1_000 }]);
    feature.tabs.restore({ artifact: null, files: [{ target: 'D:/w/chat/a.md', line: null }], file: 0 }, 1);
    await settle();
    expect(reads).toEqual(['D:/w/chat/a.md']);
    expect(feature.tabs.keep()['files']).toEqual([]);
    expect(chosen).not.toContain('artifacts');
    expect(shownArtifact()).toBeNull();
    expect(posts).toEqual([]);

    choose('chat/a.md');
    expect(chosen.at(-1)).toBe('artifacts');
    expect(posts).toEqual([{ name: 'page-tabs', body: { workItemId: 1, reopen: 'chat/a.md', opId: 'op1' } }]);
    expect(shownArtifact()).toBe('chat/a.md');
    expect(now.saves).toBe(1);

    // The server refused it: the reopen still shows until the server's next closed tabs, which stand, so the artifact shown gives way.
    await settle();
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md', 'chat/a.md']);
    server('tabs', 1, [{ path: 'chat/a.md', updatedAt: 1_000 }]);
    expect(shownArtifact()).toBeNull();
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md']);
  });

  it("counts a work item's artifacts as shown when this device first sees it, marks a later version unread until it shows, and reads another page's record", () => {
    const { feature, page, now, tabs, artifacts, choose, server } = build();
    const unread = () => tabs().filter((tab) => tab.unread).map((tab) => tab.subject);
    const tree = document.createElement('div');
    const host = document.createElement('div');

    server('hello', 1, []);
    expect(JSON.parse(localStorage.getItem(SEEN)!)).toEqual({ '1': { 'chat/a.md': 1_000, 'chat/b.md': 2_000 } });
    expect(unread()).toEqual([]);

    artifacts([artifact('chat/a.md', 4_000), artifact('chat/b.md', 2_000)]);
    expect(unread()).toEqual(['chat/a.md']);
    // Chosen under the phone's list, the artifact's pane shows nothing yet; once the list gives way, it shows.
    now.listing = true;
    choose('chat/a.md');
    showKindPane(tree, host, feature.artifactsKind.pane);
    expect(unread()).toEqual(['chat/a.md']);
    now.listing = false;
    showKindPane(tree, host, feature.artifactsKind.pane);
    expect(unread()).toEqual([]);
    expect(JSON.parse(localStorage.getItem(SEEN)!)).toEqual({ '1': { 'chat/a.md': 4_000, 'chat/b.md': 2_000 } });

    // Another of this device's pages showed a newer version, unread here until its record is read.
    artifacts([artifact('chat/a.md', 4_000), artifact('chat/b.md', 6_000)]);
    localStorage.setItem(SEEN, JSON.stringify({ '1': { 'chat/a.md': 4_000, 'chat/b.md': 6_000 } }));
    expect(unread()).toEqual(['chat/b.md']);
    const draws = now.draws;
    window.dispatchEvent(new StorageEvent('storage', { key: SEEN }));
    expect(unread()).toEqual([]);
    expect(now.draws).toBe(draws + 1);

    // The page gone, it reads no more.
    page.abort();
    window.dispatchEvent(new StorageEvent('storage', { key: SEEN }));
    expect(now.draws).toBe(draws + 1);
  });

  it("keeps the file tabs in their order with the one shown, restores them, and restores an artifact while it is there, until a `hello` says it is closed", async () => {
    const { feature, moments, shownArtifact, reads, saved, show, now } = build();

    feature.tabs.restore({ artifact: null, files: [{ target: 'D:/w/a.ts', line: 3 }, { target: 'D:/w/b.ts', line: null }], file: 0 }, 1);
    await settle();
    expect(reads).toEqual(['D:/w/a.ts', 'D:/w/b.ts']);
    expect(feature.fileKind.route()).toEqual({ t: 'file', with: { p: 'D:/w/a.ts', l: '3' } });
    expect(feature.tabs.keep()).toEqual({ artifact: null, files: [{ target: 'D:/w/a.ts', line: 3 }, { target: 'D:/w/b.ts', line: null }], file: 0 });

    const set = (artifact: string) => ({ artifact, files: [], file: null });

    const closedB = [{ path: 'chat/b.md', updatedAt: 2_000 }];

    feature.tabs.restore(set('chat/gone.md'), 1);
    expect(shownArtifact()).toBeNull();
    // The closed one gives way once the work item's `hello` has come, after the page put back its kept tabs.
    saved.set({ workItemId: 1, tab: null, closed: closedB });
    feature.apply({ type: 'hello', key: 'pk', artifacts: now.artifacts } as PageEvent, false);
    feature.tabs.restore(set('chat/b.md'), 1);
    expect(shownArtifact()).toBe('chat/b.md');
    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    expect(shownArtifact()).toBeNull();
    feature.tabs.restore(set('chat/a.md'), 1);
    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    expect(feature.tabs.keep()['artifact']).toBe('chat/a.md');

    // Another work item closes every file tab as it shows.
    show(2);
    expect(feature.tabs.keep()).toEqual({ artifact: 'chat/a.md', files: [], file: null });
    expect([{ artifact: null, files: [], file: null }, { artifact: 1, files: [], file: null }, { artifact: null, files: [{ target: 'x', line: 0 }], file: null }, { artifact: null, files: [], file: 0 }, { artifact: null }].map((one) => feature.tabs.valid(one))).toEqual([true, false, false, false, false]);
  });

  it('takes the page to the artifact a file link names when the file tab was chosen, before the page drew it', async () => {
    const { feature, shownArtifact, chosen, now } = build();

    // The page shows History; the link chooses the file tab, and the read answers before the page draws again.
    feature.openFile('D:/w/chat/b.md');
    await settle();
    expect(shownArtifact()).toBe('chat/b.md');
    expect(chosen).toEqual(['file', 'artifacts']);
    expect(now.saves).toBe(1);
  });

  it('takes the page to the artifact a file link names when the phone\'s list gave way to the file tab before the page drew', async () => {
    const { feature, shownArtifact, chosen, now } = build();

    // The last draw showed the phone's list; the operator opened the work item, and the read answers before the page draws again.
    now.listing = true;
    feature.openFile('D:/w/chat/b.md');
    now.listing = false;
    await settle();
    expect(chosen).toEqual(['file', 'artifacts']);
    expect(shownArtifact()).toBe('chat/b.md');
  });

  it("puts back a kept artifact this page's refused close left closed, once a `hello`'s tabs say it is open", async () => {
    const { feature, shownArtifact, tabs, server, saved, moments, now } = build({ answer: { status: 409, body: { error: 'Not now.' }, failure: null } });

    server('hello', 1, []);
    feature.artifactsKind.close!(tabs().find((tab) => tab.subject === 'chat/a.md')!);
    await settle();
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md']);

    // A reconnect's `hello` brings the server's whole state, with the artifact open; the page puts back its kept tabs before the event ends.
    saved.set({ workItemId: 1, tab: null, closed: [] });
    feature.apply({ type: 'hello', key: 'pk', artifacts: now.artifacts } as PageEvent, false);
    feature.tabs.restore({ artifact: 'chat/a.md', files: [], file: null }, 1);
    moments.event.announce({ type: 'hello', before: null, data: { type: 'hello' } as PageEvent, reconnected: false });
    expect(shownArtifact()).toBe('chat/a.md');
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md', 'chat/a.md']);
  });

  it("opens an artifact from its tab, and closes one by its tab's close mark without opening it", () => {
    const { shownArtifact, chosen, closedTabs, strip } = build();

    strip().querySelector<HTMLElement>('.artifact-tab[data-path="chat/b.md"]')!.click();
    expect(shownArtifact()).toBe('chat/b.md');
    expect(chosen).toEqual(['artifacts']);

    strip().querySelector<HTMLElement>('.artifact-tab[data-path="chat/a.md"] .tab-close')!.click();
    expect(closedTabs).toEqual(['artifact:chat/a.md']);
    expect(shownArtifact()).toBe('chat/b.md');
    expect(chosen).toEqual(['artifacts']);
  });
});
