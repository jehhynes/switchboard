import { beforeEach, describe, expect, it } from 'vitest';
import type { ArtifactView } from '@switchboard/protocol';
import { documents } from '../documents.js';
import type { DocumentsInputs } from '../documents.js';
import type { Answer } from '../../connection/request.js';
import { FileViews } from '../../files/fileView.js';
import { deviceStorage } from '../../shell/deviceStorage.js';
import type { TabKind, TabView } from '../../tabs/tabs.js';

const SEEN = 'switchboard.artifactsSeen';
const artifact = (path: string, updatedAt: number): ArtifactView => ({ path, owner: 'chat', kind: 'note', title: path, ext: 'md', type: 'markdown', updatedAt });
const ok: Answer = { status: 200, body: { tabs: { tab: null, closed: [] } }, failure: null };

/** A kind with nothing of its own, as the column's fallback. */
const stub = (id: string): TabKind => ({ id, tabs: () => [], shows: () => true, pane: { draw: () => {} }, open: () => false, route: () => ({ t: id }) });

// The documents built from their declared inputs alone: a post, the work item and its artifacts, device storage and the tab choices they ask
// for, no page around them.
describe('the documents (documents.ts)', () => {
  beforeEach(() => localStorage.clear());

  const build = (options: { answer?: Answer } = {}) => {
    const page = new AbortController();
    const posts: Array<{ name: string; body: Record<string, unknown> }> = [];
    const chosen: string[] = [];
    const closedTabs: string[] = [];
    const history = stub('history');
    const now = { workItemId: 1 as number | null, artifacts: [artifact('chat/a.md', 1_000), artifact('chat/b.md', 2_000)], shown: history, column: history, saves: 0, draws: 0 };
    const reads: string[] = [];
    const inputs: DocumentsInputs = {
      post: async (name, body) => (posts.push({ name, body }), options.answer ?? ok),
      newOp: () => `op${posts.length + 1}`,
      storage: deviceStorage(() => localStorage),
      signal: page.signal,
      requests: { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>), fetch: async (url) => {
        const path = new URL(String(url), 'http://hub').searchParams.get('path') ?? '';

        reads.push(path);
        // The server names the artifact a file is, by its real path.
        const named = now.artifacts.find((one) => `D:/w/${one.path}` === path);

        return new Response(JSON.stringify({ path, name: path.split('/').pop(), kind: 'text', contents: 'x', tooLarge: false, size: 1, entries: null, more: false, modified: null, ...(named === undefined ? {} : { artifact: named.path }) }), { status: 200 });
      } },
      key: () => 'pk',
      scope: () => 'pk 1',
      workItemId: () => now.workItemId,
      artifacts: () => now.artifacts,
      now: () => 5_000,
      views: new FileViews({ loadDiff: async () => null, takePane: () => {}, draw: () => {}, drawDiagrams: () => {}, wrapped: () => false, toggleWrap: () => {}, quote: () => {}, now: () => 5_000 }),
      shownPath: (path) => path,
      visible: () => true,
      shown: () => now.shown,
      fallback: () => history,
      choose: (kind) => void (chosen.push(kind.id), (now.shown = kind)),
      show: (kind) => void (chosen.push(kind.id), (now.shown = kind)),
      replaceColumn: (from, to) => now.column === from && ((now.column = to), true),
      saveTab: () => void now.saves++,
      closeMore: () => {},
      closeTab: (id) => void closedTabs.push(id),
      openFolder: () => {},
      draw: () => void now.draws++,
      artifactPane: { draw: () => {}, keep: (places) => places, code: () => false },
      filePane: { place: () => {}, leave: () => {} },
    };
    const feature = documents(inputs);
    /** The artifact tabs the strip shows, by path, with the kind shown under it. */
    const tabs = (): TabView[] => [...feature.artifactsKind.tabs({ shown: now.shown.id, layout: 'wide' })];

    /** Presses an artifact's row, as the operator's choice. */
    const pressArtifact = (path: string): boolean => {
      const button = document.createElement('button');

      button.dataset['action'] = 'artifact';
      button.dataset['path'] = path;
      return feature.click(button, new MouseEvent('click', { button: 0 }));
    };

    return { feature, page, posts, chosen, closedTabs, now, reads, tabs, choose: pressArtifact };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("closes an artifact's tab at its version for every device, and a `tabs` event older than the close does not open it again", async () => {
    const { feature, posts, now, tabs, choose } = build();

    feature.helloClosed(1, []);
    choose('chat/a.md');
    expect(now.shown).toBe(feature.artifactsKind);
    expect(feature.artifact()).toBe('chat/a.md');
    expect(now.saves).toBe(1);

    feature.artifactsKind.close!(tabs().find((tab) => tab.subject === 'chat/a.md')!);
    expect(posts).toEqual([{ name: 'page-tabs', body: { workItemId: 1, close: { path: 'chat/a.md', updatedAt: 1_000 }, opId: 'op1' } }]);
    expect(feature.artifact()).toBeNull();
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md']);
    expect(feature.artifactsKind.more!({ shown: now.shown.id, layout: 'wide' })).toHaveLength(1);

    // Another device's event sent before the close leaves it closed; the close's own echo is the server's word from then on.
    feature.tabsClosed(1, [], 'theirs');
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md']);
    feature.tabsClosed(1, [{ path: 'chat/a.md', updatedAt: 1_000 }], 'op1');
    feature.tabsClosed(1, [], 'later');
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md', 'chat/a.md']);

    // A newer version opens it again; another work item's closed tabs close nothing here.
    feature.tabsClosed(1, [{ path: 'chat/b.md', updatedAt: 2_000 }], 'other');
    now.artifacts = [artifact('chat/a.md', 1_000), artifact('chat/b.md', 3_000)];
    expect(tabs().map((tab) => tab.subject)).toEqual(['chat/b.md', 'chat/a.md']);
    feature.helloClosed(2, [{ path: 'chat/a.md', updatedAt: 1_000 }]);
    expect(tabs()).toHaveLength(2);
  });

  it('opens a closed artifact again only when chosen, posting its reopen, and stops waiting for a refused reopen', async () => {
    const { feature, posts, now, chosen, reads, choose } = build({ answer: { status: 409, body: { error: 'Not now.' }, failure: null } });

    // A restored file tab the server names as a closed artifact gives way to nothing, as no choice of the operator's.
    feature.helloClosed(1, [{ path: 'chat/a.md', updatedAt: 1_000 }]);
    feature.followWorkItem('item:1');
    feature.restoreFiles({ files: [{ target: 'D:/w/chat/a.md', line: null }], file: 0 });
    await settle();
    expect(reads).toEqual(['D:/w/chat/a.md']);
    expect(feature.kept().files).toEqual([]);
    expect(chosen).not.toContain('artifacts');
    expect(feature.artifact()).toBeNull();
    expect(posts).toEqual([]);

    choose('chat/a.md');
    expect(chosen.at(-1)).toBe('artifacts');
    expect(posts).toEqual([{ name: 'page-tabs', body: { workItemId: 1, reopen: 'chat/a.md', opId: 'op1' } }]);
    expect(feature.closedShown()).toBe(false);
    expect(now.saves).toBe(1);

    // The server refused it, so the next event's closed tabs stand: the artifact shown is closed again.
    await settle();
    feature.tabsClosed(1, [{ path: 'chat/a.md', updatedAt: 1_000 }], 'theirs');
    expect(feature.closedShown()).toBe(true);
  });

  it("counts a work item's artifacts as shown when this device first sees it, marks a later version unread until it shows, and reads another page's record", () => {
    const { feature, page, now, tabs, choose } = build();
    const unread = () => tabs().filter((tab) => tab.unread).map((tab) => tab.subject);

    feature.helloSeen();
    expect(JSON.parse(localStorage.getItem(SEEN)!)).toEqual({ '1': { 'chat/a.md': 1_000, 'chat/b.md': 2_000 } });
    expect(unread()).toEqual([]);

    now.artifacts = [artifact('chat/a.md', 4_000), artifact('chat/b.md', 2_000)];
    expect(unread()).toEqual(['chat/a.md']);
    choose('chat/a.md');
    feature.follow('history');
    expect(unread()).toEqual(['chat/a.md']);
    feature.follow('artifacts');
    expect(unread()).toEqual([]);
    expect(JSON.parse(localStorage.getItem(SEEN)!)).toEqual({ '1': { 'chat/a.md': 4_000, 'chat/b.md': 2_000 } });

    // Another of this device's pages showed a newer version, unread here until its record is read.
    now.artifacts = [artifact('chat/a.md', 4_000), artifact('chat/b.md', 6_000)];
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

  it('keeps the file tabs in their order with the one shown, restores them, and restores an artifact only while it is there and not closed', async () => {
    const { feature, reads } = build();

    feature.followWorkItem('item:1');
    feature.restoreFiles({ files: [{ target: 'D:/w/a.ts', line: 3 }, { target: 'D:/w/b.ts', line: null }], file: 0 });
    await settle();
    expect(reads).toEqual(['D:/w/a.ts', 'D:/w/b.ts']);
    expect(feature.file()?.target).toBe('D:/w/a.ts');
    expect(feature.kept()).toEqual({ artifact: null, files: [{ target: 'D:/w/a.ts', line: 3 }, { target: 'D:/w/b.ts', line: null }], file: 0 });

    feature.helloClosed(1, [{ path: 'chat/b.md', updatedAt: 2_000 }]);
    feature.restoreArtifact('chat/gone.md');
    expect(feature.artifact()).toBeNull();
    feature.restoreArtifact('chat/b.md');
    expect(feature.artifact()).toBeNull();
    feature.restoreArtifact('chat/a.md');
    expect(feature.kept().artifact).toBe('chat/a.md');

    // Another work item closes every file tab.
    feature.followWorkItem('item:2');
    expect(feature.kept()).toEqual({ artifact: 'chat/a.md', files: [], file: null });
  });

  it("opens an artifact from its link unless asked for a new tab, and closes one by its tab's close mark", () => {
    const { feature, chosen, closedTabs } = build();
    const element = (markup: string): HTMLElement => {
      const host = document.createElement('div');

      host.innerHTML = markup;
      return host.firstElementChild as HTMLElement;
    };
    const link = element('<a href="/a" data-action="artifact" data-path="chat/b.md">b</a>');
    const press = (modifiers: MouseEventInit = {}) => new MouseEvent('click', { cancelable: true, button: 0, ...modifiers });

    const newTab = press({ ctrlKey: true });
    expect(feature.click(link, newTab)).toBe(true);
    expect(newTab.defaultPrevented).toBe(false);
    expect(feature.artifact()).toBeNull();

    const inPlace = press();
    expect(feature.click(link, inPlace)).toBe(true);
    expect(inPlace.defaultPrevented).toBe(true);
    expect(feature.artifact()).toBe('chat/b.md');
    expect(chosen).toEqual(['artifacts']);

    expect(feature.click(element('<button data-action="close-artifact" data-path="chat/a.md"></button>'), press())).toBe(true);
    expect(closedTabs).toEqual(['artifact:chat/a.md']);
    expect(feature.click(element('<button data-action="resume"></button>'), press())).toBe(false);
  });
});
