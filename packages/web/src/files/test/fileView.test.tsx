// The file viewer (fileView.tsx): one head and one body for every file the page shows, in a file tab, an artifact's tab or the Changes tab.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileHead, FileViewer, FileViews } from '../fileView.js';
import type { FileSpec, FileViewPorts } from '../fileView.js';
import { Store } from '../../shell/store.js';
import type { DiffModule, FileMountOptions, LineRange } from '../../diff/types.js';
import { mount } from '../../shell/island.js';
import { renderMarkdown } from '../../markdown/markdown.js';
import { stylesheet } from '../../test/css.js';
import { scope, showPane } from '../../test/pageFixtures.js';

const here = dirname(fileURLToPath(import.meta.url));

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** A diff viewer whose file view writes its text, and keeps the options it was mounted with. */
function fakeModule() {
  const mounted: Array<{ contents: string; options: FileMountOptions }> = [];
  const module = {
    mountFile: (host: HTMLElement, data: { contents: string | null }, _version: string, options: FileMountOptions) => {
      mounted.push({ contents: data.contents ?? '', options });
      host.textContent = data.contents;
      return { set: () => {}, update: () => {}, dispose: () => {} };
    },
  } as unknown as DiffModule;

  return { module, mounted };
}

/** A viewer in a store of its own, for a session whose working folder is `D:/w`; `changes` counts its choices' changes, after each of which the page draws. */
function viewer() {
  const { module, mounted } = fakeModule();
  const ports: FileViewPorts = { loadDiff: async () => module, now: () => 10 * 60_000 };
  const composer = { quote: vi.fn() };
  const views = new FileViews(new Store(), ports, composer, { scope: () => ({ ...scope, cwd: 'D:/w' }) });
  const changes = vi.fn();

  const tree = document.createElement('div');
  /** Shows a file in a pane host as a file tab or an artifact's tab does: another file is another viewer. */
  const draw = (pane: HTMLElement, file: FileSpec): void => showPane(tree, pane, <FileViewer key={file.id} views={views} spec={file} />);

  views.subscribe(changes);
  return { views, draw, deps: { ...ports, ...composer, draw: changes }, mounted };
}

const spec = (patch: Partial<FileSpec> = {}): FileSpec => ({ id: 'file:D:/w/docs/plan.md', version: 'v1', kind: 'markdown', title: 'plan.md', path: 'D:/w/docs/plan.md', shown: 'docs/plan.md', line: null, changed: 60_000, contents: '# Plan', markdown: renderMarkdown('# Plan'), note: null, open: 'window', ...patch });

describe('the file viewer', () => {
  afterEach(() => vi.restoreAllMocks());

  it('names each file kind\'s type, title, path and time in its header', () => {
    const host = document.createElement('div');
    const named = (kind: Parameters<typeof FileHead>[0]['kind']) => {
      mount(host, <FileHead kind={kind} title="t" path="p" line={null} />);
      return host.querySelector('.artifact-type')!.getAttribute('aria-label');
    };

    expect([named('markdown'), named('code'), named('image'), named('pdf'), named('html'), named('svg'), named('audio'), named('video'), named('none'), named(null)]).toEqual(['Markdown document', 'Text or data', 'Picture', 'PDF', 'HTML page', 'Picture', 'Recording', 'Video', 'Other file', 'File']);

    mount(host, <FileHead kind="code" title="a.ts" path="src/a.ts" pathTitle="D:/w/src/a.ts" line={12} at=" at HEAD" changed={0} now={5 * 60_000} />);
    expect(host.querySelector('.artifact-title')!.textContent).toBe('a.ts');
    expect(host.querySelector('.file-path bdi')!.textContent).toBe('src/a.ts');
    expect(host.querySelector('.file-path .diff-at')!.textContent).toBe(':12 at HEAD');
    expect(host.querySelector('.file-name')!.getAttribute('title')).toBe('D:/w/src/a.ts:12');
    expect(host.querySelector('.artifact-age')!.textContent).toBe('5 min ago');
    // Copy path copies the full path; with no other tools there is nothing else.
    expect([...host.querySelectorAll<HTMLElement>('.file-tools [data-action]')].map((one) => [one.dataset['action'], one.dataset['path'] ?? null])).toEqual([['viewer-copy-path', 'D:/w/src/a.ts']]);
  });

  it('shows file tools only where they apply and in one order', () => {
    const host = document.createElement('div');

    mount(host, <FileHead kind="markdown" title="a.md" path="a.md" line={null} quote={{ action: 'q' }} extra={<button data-action="extra" />} source={{ on: true, action: 's' }} wrap={{ on: true, action: 'w' }} open="window" />);
    expect([...host.querySelectorAll<HTMLElement>('.file-tools [data-action]')].map((one) => one.dataset['action'])).toEqual(['q', 'extra', 's', 'w', 'viewer-copy-path', 'artifact-window']);
    expect(host.querySelector('[data-action="s"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(host.querySelector('[data-action="artifact-window"]')!.getAttribute('data-title')).toBe('a.md');

    mount(host, <FileHead kind="image" title="a.png" path="a.png" line={null} copy={false} open={{ href: '/raw/a.png' }} />);
    expect(host.querySelector('[data-action="viewer-copy-path"]')).toBeNull();
    expect(host.querySelector('a[title="Open in new window"]')!.getAttribute('href')).toBe('/raw/a.png');
    expect(host.querySelector('a[title="Open in new window"]')!.getAttribute('target')).toBe('_blank');
  });

  it('toggles Markdown between its preview and its source in the code view', async () => {
    const pane = document.body.appendChild(document.createElement('div'));
    const { views, draw, deps, mounted } = viewer();

    draw(pane, spec());
    expect(pane.querySelector('.file-viewer .file-body[data-mode="markdown"] .artifact-doc h1')!.textContent).toBe('Plan');

    pane.querySelector<HTMLElement>('[data-action="viewer-source"]')!.click();
    expect(views.code('file:D:/w/docs/plan.md', 'markdown')).toBe(true);
    expect(deps.draw).toHaveBeenCalledTimes(1);
    draw(pane, spec());
    await flush();
    expect(pane.querySelector('.file-body')!.getAttribute('data-mode')).toBe('code');
    expect(mounted.at(-1)!.contents).toBe('# Plan');
    expect(pane.querySelector('[data-action="viewer-wrap"]')).not.toBeNull();
    expect(pane.querySelector('[data-action="viewer-source"]')!.getAttribute('aria-pressed')).toBe('true');
    // Open in new window opens the preview as drawn, so the source offers none.
    expect(pane.querySelector('[data-action="artifact-window"]')).toBeNull();

    pane.querySelector<HTMLElement>('[data-action="viewer-source"]')!.click();
    draw(pane, spec());
    expect(pane.querySelector('.file-body[data-mode="markdown"] h1')!.textContent).toBe('Plan');
    expect(pane.querySelector('[data-action="viewer-wrap"]')).toBeNull();
  });

  it('keeps the scroller for a new version of a preview', () => {
    const pane = document.body.appendChild(document.createElement('div'));
    const { views, draw } = viewer();

    draw(pane, spec());
    const doc = pane.querySelector('.artifact-doc');

    draw(pane, spec({ version: 'v2', markdown: renderMarkdown('# Plan 2') }));
    expect(pane.querySelector('.artifact-doc')).toBe(doc);
    expect(doc!.querySelector('h1')!.textContent).toBe('Plan 2');
    // Another file draws a new view.
    draw(pane, spec({ id: 'file:D:/w/other.md' }));
    expect(pane.querySelector('.artifact-doc')).not.toBe(doc);
  });

  it('offers Quote with the selected lines\' text in a file view', async () => {
    const pane = document.body.appendChild(document.createElement('div'));
    const { views, draw, deps, mounted } = viewer();
    const code = spec({ id: 'file:D:/w/a.ts', kind: 'code', title: 'a.ts', path: 'D:/w/a.ts', shown: 'a.ts', contents: 'one\ntwo\nthree\nfour', markdown: undefined, open: null });

    draw(pane, code);
    await flush();
    await flush();
    expect(pane.querySelector('[data-action="viewer-quote"]')).toBeNull();
    mounted.at(-1)!.options.onSelect!({ start: 2, end: 3 } as LineRange);
    expect(deps.draw).toHaveBeenCalledTimes(1);
    draw(pane, code);
    pane.querySelector<HTMLElement>('[data-action="viewer-quote"]')!.click();
    expect(deps.quote).toHaveBeenCalledWith('`a.ts:2-3`:\n```\ntwo\nthree\n```\n');

    // A new version drawn in place is quoted as it is now, not as it was when the lines were selected.
    draw(pane, { ...code, version: 'v2', contents: 'one\nTWO\nTHREE\nfour' });
    pane.querySelector<HTMLElement>('[data-action="viewer-quote"]')!.click();
    expect(deps.quote).toHaveBeenLastCalledWith('`a.ts:2-3`:\n```\nTWO\nTHREE\n```\n');

    // The selection belongs to its view: another file shown offers no Quote.
    draw(pane, spec());
    expect(pane.querySelector('[data-action="viewer-quote"]')).toBeNull();
  });

  it('draws recordings, videos, pages and notes in the page\'s file viewer', () => {
    const pane = document.body.appendChild(document.createElement('div'));
    const { views, draw } = viewer();

    draw(pane, spec({ id: 'a', kind: 'audio', rawUrl: '/raw/a.mp3', contents: null }));
    expect(pane.querySelector('audio.media')!.getAttribute('src')).toBe('/raw/a.mp3');
    draw(pane, spec({ id: 'v', kind: 'video', rawUrl: '/raw/v.mp4', contents: null }));
    expect(pane.querySelector('video.media')!.getAttribute('src')).toBe('/raw/v.mp4');
    draw(pane, spec({ id: 'h', kind: 'html', rawUrl: '/art/p.html', contents: null }));
    expect(pane.querySelector('iframe')!.getAttribute('sandbox')).toBe('allow-scripts');
    draw(pane, spec({ id: 'n', note: 'Binary file not shown.' }));
    expect(pane.querySelector('.file-body .empty')!.textContent).toBe('Binary file not shown.');
    expect(pane.querySelector('[data-action="viewer-source"]')).toBeNull();
  });

  it('copies the full path from the file viewer', async () => {
    const writeText = vi.fn(async () => {});

    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const pane = document.body.appendChild(document.createElement('div'));
    const { views, draw } = viewer();

    draw(pane, spec());
    pane.querySelector<HTMLElement>('[data-action="viewer-copy-path"] .codicon')!.click();
    expect(writeText).toHaveBeenCalledWith('D:/w/docs/plan.md');
  });

  it('constrains code and Markdown file views to full-width flex scroll containers with edge-aligned scrollbars', async () => {
    const pane = document.body.appendChild(document.createElement('div'));
    const { draw } = viewer();
    const json = spec({ id: 'file:D:/w/data.json', kind: 'code', title: 'data.json', path: 'D:/w/data.json', shown: 'data.json', contents: '{\n  "a": 1\n}', markdown: undefined, open: null });

    draw(pane, json);
    await flush();
    expect(pane.querySelector('.artifact-view.file-viewer > .file-body[data-mode="code"] > .diff-view.local-code > .diff-host.file-view')).not.toBeNull();

    const filesCss = stylesheet(readFileSync(join(here, '../files.css'), 'utf8'));
    const changesCss = stylesheet(readFileSync(join(here, '../../changes/changes.css'), 'utf8'));

    // Code file tabs sit inside .diff-pane, which must be a flex column so .artifact-view shrinks and .diff-host scrolls.
    expect(changesCss).toMatch(/\.diff-pane \{[^}]*display: flex; flex-direction: column;[^}]*overflow: hidden !important;/);
    expect(changesCss).toMatch(/\.diff-host \{[^}]*flex: 1; min-height: 0; overflow: auto;/);
    expect(filesCss).toMatch(/\.artifact-view \{[^}]*flex: 1; min-height: 0; display: flex; flex-direction: column;/);
    expect(filesCss).toMatch(/\.file-viewer > \.file-body \{[^}]*flex: 1; min-height: 0; display: flex; flex-direction: column;[^}]*overflow: hidden;/);
    expect(filesCss).toMatch(/\.file-body > \.diff-view\.local-code \{[^}]*flex: 1; height: auto; min-height: 0;/);

    // Markdown preview scrolls in a full-width .artifact-doc (no max-width on the scroller) so its scrollbar sits at the pane edge.
    const docRule = filesCss.match(/\.artifact-doc \{[^}]*\}/)?.[0] ?? '';

    expect(docRule).toContain('flex: 1; min-height: 0; overflow-y: auto;');
    expect(docRule).toContain('width: 100%;');
    expect(docRule).not.toContain('max-width:');
    expect(docRule).not.toContain('margin: 0 auto');
    expect(filesCss).toContain(':where(html:not(.phone)) .detail .artifact-doc { --vc-doc-width: 100%; }');

    // Non-code file tabs keep the header pinned and scroll media and notes inside .file-body rather than .scroll.framed.
    expect(filesCss).toMatch(/\.scroll\.framed \{[^}]*overflow: hidden;/);
    expect(filesCss).toMatch(/\.file-viewer > \.file-body:is\(\[data-mode="image"\], \[data-mode="audio"\], \[data-mode="video"\], \[data-mode="note"\]\) \{[^}]*overflow-y: auto;/);
  });
});
