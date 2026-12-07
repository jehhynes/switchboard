import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArtifactView, ScopeView } from '@switchboard/protocol';
import { artifactReader } from '../artifactReader.js';
import { artifactUrl } from '../artifactFiles.js';
import { FileViews } from '../fileView.js';
import { diagrams } from '../../markdown/diagrams.js';
import { fakeMermaid } from '../../markdown/test/fakeMermaid.js';
import { markdownHandlers } from '../../test/pageFixtures.js';
import { deviceStorage } from '../../shell/deviceStorage.js';
import { mount } from '../../shell/island.js';
import { SCROLL_KEY } from '../../shell/route.js';
import { Store } from '../../shell/store.js';

const artifact = (path: string, updatedAt = 1_000, type: ArtifactView['type'] = 'markdown'): ArtifactView => ({ path, owner: 'chat', kind: 'plan', title: path, ext: path.slice(path.lastIndexOf('.') + 1), type, updatedAt });
const scope = (scopeGen: number): ScopeView => ({ kind: 'page', key: 'pk', folder: null, title: 'Work item', scopeGen, workItem: null, workItemId: 1, cwd: null, sessionId: null });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// The artifacts' reader built from its arguments alone: a store, the page's key, scope and artifacts, a fetch, the file viewer and the tab's
// storage, no page around it.
describe("the artifacts' reader (artifactReader.ts)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const build = (texts: Record<string, string>) => {
    const now = { scope: scope(3), artifacts: [artifact('chat/plan.md'), artifact('chat/other.md')], key: 'pk' as string | null };
    const fetches: string[] = [];
    const mermaid = fakeMermaid();
    const store = new Store();
    // This tab's storage, with the place it kept for the plan.
    const tab = new Map([[SCROLL_KEY, JSON.stringify({ '1 artifact:chat/plan.md': { id: null, offset: 0, pinned: false, top: 120 } })]]);
    const storage = deviceStorage(() => ({ getItem: (key: string) => tab.get(key) ?? null, setItem: (key: string, value: string) => void tab.set(key, value) }) as unknown as Storage);
    const reader = artifactReader(
      store,
      (async (url: string) => {
        fetches.push(url);
        const text = texts[url];

        return text === undefined ? new Response('', { status: 404 }) : new Response(text, { status: 200 });
      }) as typeof fetch,
      storage,
      () => 2_000,
      new FileViews(store, { loadDiff: async () => null, takePane: () => {}, diagrams: diagrams(async () => true, document.body, new AbortController().signal), now: () => 2_000, links: markdownHandlers() }, { quote: () => {} }, { scope: () => now.scope }),
      { list: () => now.artifacts, dir: () => 'D:/w/.wip' },
      { key: () => now.key },
      { scope: () => now.scope },
      () => {},
    );
    // The documents' changes, after each of which the page draws.
    const draw = vi.fn();

    reader.subscribe(draw);
    return { reader, now, fetches, draw, mermaid };
  };

  it('reads a Markdown artifact, and once read has the page draw it with its links to other artifacts opening in place', async () => {
    const { reader, fetches, draw, mermaid } = build({ [artifactUrl('pk', 'chat/plan.md')]: '# Plan\n\n[other](other.md) [gone](gone.md)\n\n```mermaid\ngraph TD\n```' });
    const pane = document.body.appendChild(document.createElement('div'));

    reader.draw(pane, artifact('chat/plan.md'));
    expect(pane.querySelector('.artifact-doc')!.textContent).toBe('Loading…');
    draw.mockClear();
    await flush();
    expect(fetches).toEqual([artifactUrl('pk', 'chat/plan.md')]);
    expect(draw).toHaveBeenCalledTimes(1);

    reader.draw(pane, artifact('chat/plan.md'));
    expect(pane.querySelector('.artifact-doc h1')!.textContent).toBe('Plan');
    expect(pane.querySelector('a[data-action="artifact"]')!.getAttribute('data-path')).toBe('chat/other.md');
    expect(pane.querySelector('a[target="_blank"]')!.textContent).toBe('gone');
    // The diagrams are drawn once the document is, not on each draw after.
    await flush();
    expect(mermaid.runs).toEqual([['graph TD\n']]);
    reader.draw(pane, artifact('chat/plan.md'));
    await flush();
    expect(mermaid.runs).toHaveLength(1);
    expect(fetches).toHaveLength(1);
    pane.remove();
  });

  it('reads a new version again, and comes back to the kept place of a document shown anew', async () => {
    const { reader, fetches } = build({ [artifactUrl('pk', 'chat/plan.md')]: '# Plan', [artifactUrl('pk', 'chat/other.md')]: '# Other' });
    const pane = document.body.appendChild(document.createElement('div'));

    reader.draw(pane, artifact('chat/other.md'));
    await flush();

    reader.draw(pane, artifact('chat/plan.md'));
    await flush();
    reader.draw(pane, artifact('chat/plan.md'));
    // A document shown anew comes back to where this tab kept it (`scrollPlaces`); jsdom keeps the scroll top it is given.
    expect(pane.querySelector<HTMLElement>('.artifact-doc')!.scrollTop).toBe(120);
    expect(reader.keep({}, 1, pane)).toEqual({ '1 artifact:chat/plan.md': { id: null, offset: 0, pinned: false, top: 120 } });

    reader.draw(pane, artifact('chat/plan.md', 2_000));
    expect(fetches.filter((url) => url === artifactUrl('pk', 'chat/plan.md'))).toHaveLength(2);
    pane.remove();
  });

  it('says a document could not be read, shows text artifacts as code, and lists the artifacts before the page has a key', async () => {
    const { reader, now } = build({});
    const pane = document.body.appendChild(document.createElement('div'));

    reader.draw(pane, artifact('chat/plan.md'));
    await flush();
    reader.draw(pane, artifact('chat/plan.md'));
    expect(pane.querySelector('.artifact-doc')!.textContent).toBe('This file could not be read.');
    expect(reader.code(artifact('chat/log.txt', 1_000, 'file'))).toBe(true);
    expect(reader.code(artifact('chat/plan.md'))).toBe(false);

    now.key = null;
    mount(pane, reader.draw(pane, artifact('chat/plan.md')) ?? null);
    expect([...pane.querySelectorAll('.artifact-list .artifact-title')].map((one) => one.textContent)).toEqual(['chat/plan.md', 'chat/other.md']);
    pane.remove();
  });
});
