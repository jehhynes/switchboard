import { describe, expect, it, vi } from 'vitest';
import type { ArtifactView, ScopeView } from '@switchboard/protocol';
import { artifactReader } from '../artifactReader.js';
import { artifactUrl } from '../artifactFiles.js';
import { FileViews } from '../fileView.js';
import { markdownHandlers } from '../../test/pageFixtures.js';

const artifact = (path: string, updatedAt = 1_000, type: ArtifactView['type'] = 'markdown'): ArtifactView => ({ path, owner: 'chat', kind: 'plan', title: path, ext: path.slice(path.lastIndexOf('.') + 1), type, updatedAt });
const scope = (scopeGen: number): ScopeView => ({ kind: 'page', key: 'pk', folder: null, title: 'Work item', scopeGen, workItem: null, workItemId: 1, cwd: null, sessionId: null });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// The artifacts' reader built from its declared inputs alone: the page's key, scope and artifacts, a fetch, the file viewer and the tab's
// scroll places, no page around it.
describe("the artifacts' reader (artifactReader.ts)", () => {
  const build = (texts: Record<string, string>) => {
    const now = { scope: scope(3), artifacts: [artifact('chat/plan.md'), artifact('chat/other.md')], chosen: 'chat/plan.md' as string | null, key: 'pk' as string | null };
    const fetches: string[] = [];
    const draw = vi.fn();
    const drawDiagrams = vi.fn();
    const drawPane = vi.fn((pane: HTMLElement) => void pane.replaceChildren(Object.assign(document.createElement('ul'), { className: 'artifact-list' })));
    const reader = artifactReader({
      page: () => ({ key: now.key, scope: now.scope, artifacts: now.artifacts, artifactsDir: 'D:/w/.wip' }),
      fetch: (async (url: string) => {
        fetches.push(url);
        const text = texts[url];

        return text === undefined ? new Response('', { status: 404 }) : new Response(text, { status: 200 });
      }) as typeof fetch,
      views: new FileViews({ loadDiff: async () => null, takePane: () => {}, draw: () => {}, drawDiagrams, wrapped: () => false, toggleWrap: () => {}, quote: () => {}, now: () => 2_000, links: markdownHandlers() }),
      shownPath: (path) => path,
      drawPane,
      scrollPlaces: () => ({ '1 artifact:chat/plan.md': { id: null, offset: 0, pinned: false, top: 120 } }),
      now: () => 2_000,
      open: () => {},
      chosen: () => now.chosen,
      draw,
    });

    return { reader, now, fetches, draw, drawDiagrams, drawPane };
  };

  it('reads a Markdown artifact, draws it once read with its links to other artifacts opening in place, and draws the page again only for the artifact chosen', async () => {
    const { reader, fetches, draw, drawDiagrams } = build({ [artifactUrl('pk', 'chat/plan.md')]: '# Plan\n\n[other](other.md) [gone](gone.md)\n\n```mermaid\ngraph TD\n```' });
    const pane = document.body.appendChild(document.createElement('div'));

    reader.draw(pane, artifact('chat/plan.md'));
    expect(pane.querySelector('.artifact-doc')!.textContent).toBe('Loading…');
    await flush();
    expect(fetches).toEqual([artifactUrl('pk', 'chat/plan.md')]);
    expect(draw).toHaveBeenCalledTimes(1);

    reader.draw(pane, artifact('chat/plan.md'));
    expect(pane.querySelector('.artifact-doc h1')!.textContent).toBe('Plan');
    expect(pane.querySelector('a[data-action="artifact"]')!.getAttribute('data-path')).toBe('chat/other.md');
    expect(pane.querySelector('a[target="_blank"]')!.textContent).toBe('gone');
    // The diagrams are drawn once the document is, not on each draw after.
    expect(drawDiagrams).toHaveBeenCalledTimes(2);
    reader.draw(pane, artifact('chat/plan.md'));
    expect(drawDiagrams).toHaveBeenCalledTimes(2);
    expect(fetches).toHaveLength(1);
    pane.remove();
  });

  it('reads a new version again, drops an answer for an artifact no longer chosen, and comes back to the kept place of a document shown anew', async () => {
    const { reader, now, fetches, draw } = build({ [artifactUrl('pk', 'chat/plan.md')]: '# Plan', [artifactUrl('pk', 'chat/other.md')]: '# Other' });
    const pane = document.body.appendChild(document.createElement('div'));

    now.chosen = 'chat/plan.md';
    reader.draw(pane, artifact('chat/other.md'));
    await flush();
    expect(draw).not.toHaveBeenCalled();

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
    const { reader, now, drawPane } = build({});
    const pane = document.body.appendChild(document.createElement('div'));

    reader.draw(pane, artifact('chat/plan.md'));
    await flush();
    reader.draw(pane, artifact('chat/plan.md'));
    expect(pane.querySelector('.artifact-doc')!.textContent).toBe('This file could not be read.');
    expect(reader.code(artifact('chat/log.txt', 1_000, 'file'))).toBe(true);
    expect(reader.code(artifact('chat/plan.md'))).toBe(false);

    now.key = null;
    reader.draw(pane, artifact('chat/plan.md'));
    expect(drawPane).toHaveBeenCalledTimes(1);
    expect(pane.querySelector('.artifact-list')).not.toBeNull();
    pane.remove();
  });
});
