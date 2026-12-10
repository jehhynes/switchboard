import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h } from 'preact';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { artifactReader } from '../artifactReader.js';
import { artifactUrl } from '../artifactFiles.js';
import { FileViews } from '../fileView.js';
import { diagrams } from '../../markdown/diagrams.js';
import { fakeMermaid } from '../../markdown/test/fakeMermaid.js';
import { showPane } from '../../test/pageFixtures.js';
import { mount } from '../../shell/island.js';
import { SCROLL_KEY } from '../../shell/route.js';
import { Store } from '../../shell/store.js';

const artifact = (path: string, updatedAt = 1_000, type: ArtifactView['type'] = 'markdown'): ArtifactView => ({ path, owner: 'chat', kind: 'plan', title: path, ext: path.slice(path.lastIndexOf('.') + 1), type, updatedAt });
const scope = (scopeGen: number): ScopeView => ({ kind: 'page', key: 'pk', folder: null, title: 'Work item', scopeGen, workItem: null, workItemId: 1, cwd: null, sessionId: null });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const places = (): Record<string, unknown> => JSON.parse(sessionStorage.getItem(SCROLL_KEY) ?? '{}');

// The artifacts' reader built from its arguments alone: a store, the page's key, scope and artifacts, a fetch and the file viewer, its pane
// shown in a pane host as the page shows it.
describe("the artifacts' reader (artifactReader.ts)", () => {
  beforeEach(() => sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ '1 artifact:chat/plan.md': { id: null, offset: 0, pinned: false, top: 120 } })));
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  const build = (texts: Record<string, string>) => {
    const now = { scope: scope(3), artifacts: [artifact('chat/plan.md'), artifact('chat/other.md')], key: 'pk' as string | null };
    const fetches: string[] = [];
    const mermaid = fakeMermaid();
    const store = new Store();
    const reader = artifactReader(
      store,
      (async (url: string) => {
        fetches.push(url);
        const text = texts[url];

        return text === undefined ? new Response('', { status: 404 }) : new Response(text, { status: 200 });
      }) as typeof fetch,
      () => 2_000,
      new FileViews(store, { loadDiff: async () => null, now: () => 2_000 }, { quote: () => {} }, { scope: () => now.scope }),
      { list: () => now.artifacts, dir: () => 'D:/w/.wip' },
      { key: () => now.key },
      { scope: () => now.scope },
      () => {},
    );
    // The documents' changes, after each of which the page draws.
    const changed = vi.fn();
    const host = document.body.appendChild(document.createElement('div'));
    const tree = document.createElement('div');
    const page = diagrams(async () => true, document.body, new AbortController().signal);
    /** Shows the artifact chosen, or none, in the pane host. */
    const show = (chosen: ArtifactView | undefined): void => showPane(tree, host, h(reader.Pane, { chosen, workItemId: 1 }), { diagrams: page });

    reader.subscribe(changed);
    return { reader, now, fetches, changed, mermaid, host, tree, show };
  };

  it('reads a Markdown artifact, and once read has the page draw it with its links to other artifacts opening in place', async () => {
    const { fetches, changed, mermaid, host, tree, show } = build({ [artifactUrl('pk', 'chat/plan.md')]: '# Plan\n\n[other](other.md) [gone](gone.md)\n\n```mermaid\ngraph TD\n```' });

    show(artifact('chat/plan.md'));
    expect(host.querySelector('.artifact-doc')!.textContent).toBe('Loading…');
    changed.mockClear();
    await flush();
    expect(fetches).toEqual([artifactUrl('pk', 'chat/plan.md')]);
    expect(changed).toHaveBeenCalledTimes(1);

    show(artifact('chat/plan.md'));
    expect(host.querySelector('.artifact-doc h1')!.textContent).toBe('Plan');
    expect(host.querySelector('a[data-action="artifact"]')!.getAttribute('data-path')).toBe('chat/other.md');
    expect(host.querySelector('a[target="_blank"]')!.textContent).toBe('gone');
    // The diagrams are drawn once the document is, not on each draw after.
    await flush();
    expect(mermaid.runs).toEqual([['graph TD\n']]);
    show(artifact('chat/plan.md'));
    await flush();
    expect(mermaid.runs).toHaveLength(1);
    expect(fetches).toHaveLength(1);
    mount(tree, null);
    host.remove();
  });

  it("reads a new version again, keeping the reader's place, and comes back to the kept place of a document shown anew", async () => {
    const { fetches, host, tree, show } = build({ [artifactUrl('pk', 'chat/plan.md')]: '# Plan', [artifactUrl('pk', 'chat/other.md')]: '# Other' });

    show(artifact('chat/other.md'));
    await flush();
    show(artifact('chat/other.md'));

    show(artifact('chat/plan.md'));
    await flush();
    show(artifact('chat/plan.md'));
    // A document shown anew comes back to where this tab kept it; jsdom keeps the scroll top it is given.
    expect(host.querySelector<HTMLElement>('.artifact-doc')!.scrollTop).toBe(120);

    // The reader scrolls; a new version is read while the old one's place is kept, and shows there once read.
    host.querySelector<HTMLElement>('.artifact-doc')!.scrollTop = 300;
    show(artifact('chat/plan.md', 2_000));
    expect(fetches.filter((url) => url === artifactUrl('pk', 'chat/plan.md'))).toHaveLength(2);
    // Loading… is shorter, so the browser brings the document to its top meanwhile.
    host.querySelector<HTMLElement>('.artifact-doc')!.scrollTop = 0;
    host.querySelector<HTMLElement>('.artifact-doc')!.dispatchEvent(new Event('scroll'));
    await flush();
    show(artifact('chat/plan.md', 2_000));
    expect(host.querySelector<HTMLElement>('.artifact-doc')!.scrollTop).toBe(300);

    // The place is kept for a reload as the artifact gives its pane up.
    show(artifact('chat/other.md'));
    expect(places()['1 artifact:chat/plan.md']).toEqual({ id: null, offset: 0, pinned: false, top: 300 });
    mount(tree, null);
    host.remove();
  });

  it('keeps the Markdown scroll place across switching to Source and back', async () => {
    const { host, tree, show } = build({ [artifactUrl('pk', 'chat/plan.md')]: '# Plan\n\nBody' });

    show(artifact('chat/plan.md'));
    await flush();
    show(artifact('chat/plan.md'));
    const doc = host.querySelector<HTMLElement>('.artifact-doc')!;

    doc.scrollTop = 260;
    doc.dispatchEvent(new Event('scroll'));

    // Switching to Source disables Markdown scroll tracking instead of recording .file-body's 0 scrollTop.
    host.querySelector<HTMLElement>('[data-action="viewer-source"]')!.click();
    await flush();
    expect(host.querySelector('.file-body')!.getAttribute('data-mode')).toBe('code');
    expect(places()['1 artifact:chat/plan.md']).toEqual({ id: null, offset: 0, pinned: false, top: 260 });

    // Switching back to preview restores the Markdown scroll position.
    host.querySelector<HTMLElement>('[data-action="viewer-source"]')!.click();
    await flush();
    expect(host.querySelector<HTMLElement>('.artifact-doc')!.scrollTop).toBe(260);
    mount(tree, null);
    host.remove();
  });

  it('says a document could not be read, shows text artifacts as code, and lists the artifacts before the page has a key', async () => {
    const { reader, now, host, tree, show } = build({});

    show(artifact('chat/plan.md'));
    await flush();
    show(artifact('chat/plan.md'));
    expect(host.querySelector('.artifact-doc')!.textContent).toBe('This file could not be read.');
    expect(reader.code(artifact('chat/log.txt', 1_000, 'file'))).toBe(true);
    expect(reader.code(artifact('chat/plan.md'))).toBe(false);

    now.key = null;
    show(artifact('chat/plan.md'));
    expect([...host.querySelectorAll('.artifact-list .artifact-title')].map((one) => one.textContent)).toEqual(['chat/plan.md', 'chat/other.md']);
    mount(tree, null);
    host.remove();
  });
});
