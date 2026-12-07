import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount, unmount } from '../../shell/island.js';
import { diagrams, DiagramsContext } from '../diagrams.js';
import { renderMarkdown } from '../markdown.js';
import { MarkdownBody, MarkdownLinksContext } from '../markdownLinks.js';
import { markdownHandlers } from '../../test/pageFixtures.js';
import { trusted } from '../trusted.js';
import { fakeMermaid } from './fakeMermaid.js';

/** Waits for the load and the runs a draw started, each of which takes a moment. */
const flush = async (): Promise<void> => {
  for (let one = 0; one < 4; one++) await new Promise((resolve) => setTimeout(resolve, 0));
};

/** The operating system's light scheme as `matchMedia` gives it, whose change the test announces. */
function scheme() {
  const listeners: Array<{ run: () => void; signal: AbortSignal | undefined }> = [];
  const query = { matches: false, addEventListener: (_type: string, run: () => void, options?: { signal?: AbortSignal }) => listeners.push({ run, signal: options?.signal }) };

  vi.stubGlobal('matchMedia', () => query);
  return {
    change: (light: boolean) => {
      query.matches = light;
      listeners.filter((one) => one.signal?.aborted !== true).forEach((one) => one.run());
    },
  };
}

/** Markdown output drawn in a `MarkdownBody` with the page's diagrams, as a pane draws it. */
function draw(host: HTMLElement, text: string, drawing: ReturnType<typeof diagrams> | null) {
  mount(
    host,
    <DiagramsContext.Provider value={drawing}>
      <MarkdownLinksContext.Provider value={markdownHandlers()}>
        <MarkdownBody class="body">{trusted(renderMarkdown(text))}</MarkdownBody>
      </MarkdownLinksContext.Provider>
    </DiagramsContext.Provider>,
  );
}

describe('Mermaid diagrams in Markdown output (diagrams.ts)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('draws the diagrams of Markdown output after its draw, loading Mermaid once, and a draw that adds none draws none again', async () => {
    const mermaid = fakeMermaid();
    const load = vi.fn(async () => true);
    const host = document.body.appendChild(document.createElement('div'));
    const page = diagrams(load, document.body, new AbortController().signal);

    draw(host, '```mermaid\ngraph TD; A-->B;\n```', page);
    await flush();
    expect(mermaid.runs).toEqual([['graph TD; A-->B;\n']]);
    expect(host.querySelector('pre.mermaid svg')).not.toBeNull();

    draw(host, '```mermaid\ngraph TD; A-->B;\n```', page);
    await flush();
    expect(mermaid.runs).toHaveLength(1);

    draw(host, '```mermaid\ngraph TD; A-->B;\n```\n\n```mermaid\ngraph LR; C-->D;\n```', page);
    await flush();
    expect(mermaid.runs.at(-1)).toEqual(['graph LR; C-->D;\n']);
    expect(load).toHaveBeenCalledTimes(1);
    unmount(host);
  });

  it("draws the diagrams of several outputs drawn together in one run, and a later output's after the run before it ends", async () => {
    const mermaid = fakeMermaid();
    const hosts = [0, 1, 2].map(() => document.body.appendChild(document.createElement('div')));
    const page = diagrams(async () => true, document.body, new AbortController().signal);

    draw(hosts[0]!, '```mermaid\ngraph TD; A-->B;\n```', page);
    draw(hosts[1]!, '```mermaid\ngraph TD; C-->D;\n```', page);
    await new Promise((resolve) => setTimeout(resolve, 0));
    // While that run draws, another output's diagram waits for it.
    draw(hosts[2]!, '```mermaid\ngraph TD; E-->F;\n```', page);
    await flush();
    expect(mermaid.runs).toEqual([['graph TD; A-->B;\n', 'graph TD; C-->D;\n'], ['graph TD; E-->F;\n']]);
    expect(mermaid.most.at).toBe(1);
    expect(hosts.every((host) => host.querySelector('pre.mermaid svg') !== null)).toBe(true);
    hosts.forEach((host) => unmount(host));
  });

  it('loads no Mermaid for output without a diagram, and draws none without the page diagrams or once Mermaid failed to load', async () => {
    const mermaid = fakeMermaid();
    const load = vi.fn(async () => false);
    const host = document.body.appendChild(document.createElement('div'));
    const page = diagrams(load, document.body, new AbortController().signal);

    draw(host, '# Plan', page);
    await flush();
    expect(load).not.toHaveBeenCalled();

    draw(host, '```mermaid\ngraph TD; A-->B;\n```', null);
    await flush();
    expect(load).not.toHaveBeenCalled();
    expect(mermaid.runs).toEqual([]);

    draw(host, '```mermaid\ngraph TD; A-->B;\n```\n\nmore', page);
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(mermaid.runs).toEqual([]);
    unmount(host);
  });

  it("draws the diagrams shown again from their sources in the new scheme's theme, until the page ends", async () => {
    const { change } = scheme();
    const mermaid = fakeMermaid();
    const host = document.body.appendChild(document.createElement('div'));
    const ended = new AbortController();
    const page = diagrams(async () => true, document.body, ended.signal);

    draw(host, '```mermaid\ngraph TD; A-->B;\n```', page);
    await flush();
    change(true);
    await flush();
    expect(mermaid.initialize).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'default', securityLevel: 'strict' }));
    expect(mermaid.runs).toEqual([['graph TD; A-->B;\n'], ['graph TD; A-->B;\n']]);

    ended.abort();
    change(false);
    await flush();
    expect(mermaid.runs).toHaveLength(2);
    unmount(host);
  });
});
