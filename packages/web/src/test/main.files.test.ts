import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { html } from './html.js';
import { PAGE_ASSETS } from '@volant/web';
import { loadMermaid, startPage } from '../main.js';
import { closeTabKey } from '../tabs/closeTabShortcut.js';
import { rendered } from './rendered.js';
import { message, reply, session, scope, listRow, listGroup, artifact, resizeTo, FakeSource, serverAnswer } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    // The list rows' commands answer as the server's do.
    answers = { '/row-action': { status: 200, body: { done: true } }, '/pool-action': { status: 200, body: { done: true } }, '/row-command': { status: 200, body: { done: true } } };
    installed = false;
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  const start = (loadDiagrams: () => Promise<boolean> = async () => false, deps: Partial<Parameters<typeof startPage>[1]> = {}) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.includes(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => answer.text ?? '' } as unknown as Response;
    });
    const mermaid = vi.fn(loadDiagrams);
    const opened: string[] = [];
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed, ...deps });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };
  const click = async (selector: string) => {
  act(() => root.querySelector<HTMLElement>(selector)!.click());
  await rendered();
};
  /** The panel's text as read: a folded reply's fade is only a glimpse, hidden from screen readers. */
  const shownText = () => {
    const panel = root.querySelector('#panel')!.cloneNode(true) as Element;

    panel.querySelectorAll('.reply-fade-text').forEach((glimpse) => glimpse.remove());
    return panel.textContent;
  };
  const hello = async (source: FakeSource, patch: Record<string, unknown> = {}) =>
    {
  source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope, sessions: [session()], items: [message('m1', 1), reply('r1', 2, { unread: true, opening: '1. Port?\n   - A) 1\n   - B) 2', answers: 'm1' })], more: true, state: { id: 'st-r1', sessionId: 's', at: 5_000, headline: 'Working on it', body: '```mermaid\ngraph TD; A-->B;\n```', stale: null, unread: true }, artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/p.html', 'html', 'html')], unread: 1, voice: { enabled: true, here: false, error: null }, ...patch });
  await rendered();
};

  it("draws a Markdown artifact's links, redraws a new version in place, and opens it as drawn in a new window", async () => {
    const { page, source } = start();

    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan\n\n[page](p.html) [notes](plan/notes.txt) [up](../x.md) [web](https://example.com/a) [uri](file:///D:/w/src/a.ts#L3)\n\n| a | b |\n|---|---|\n| 1 | 2 |' };
    await hello(source);
    await click('#head .artifact-tab[data-path="chat/plan.md"]');
    await flush();
    await flush();

    const doc = root.querySelector<HTMLElement>('.artifact-doc')!;

    expect(root.querySelector('.artifact-head > .artifact-type.codicon-markdown')!.getAttribute('aria-label')).toBe('Markdown document');
    expect(root.querySelector('.artifact-badge')).toBeNull();
    expect(doc.querySelector('table td')!.textContent).toBe('1');
    // Another artifact opens in place; another file of the folder in a new tab; a target outside the folder stays text.
    expect(doc.querySelector('a[data-path="chat/p.html"]')!.getAttribute('data-action')).toBe('artifact');
    expect(doc.querySelector('a[href$="plan/notes.txt"]')!.getAttribute('target')).toBe('_blank');
    expect(doc.querySelector('a.path-link')!.textContent).toBe('up');
    // A file: URI names no artifact: it opens in a file tab.
    expect([...doc.querySelectorAll<HTMLElement>('a.path-link')].map((one) => one.dataset['target'])).toEqual(['../x.md', 'D:/w/src/a.ts#L3']);
    expect(doc.querySelector('a[href="https://example.com/a"]')!.getAttribute('target')).toBe('_blank');

    // A new version is fetched again and keeps the reader's place.
    doc.scrollTop = 40;
    const fetches = posts.filter((post) => post.url.includes('/artifact/')).length;

    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan v2\n\n![pic](plan/pic.png) [page](p.html)' };
    source.emit('artifact', { artifact: { ...artifact('chat/plan.md', 'markdown', 'md'), updatedAt: 2_000 } });
    await rendered();
    await flush();
    await flush();
    expect(posts.filter((post) => post.url.includes('/artifact/')).length).toBe(fetches + 1);
    expect(root.querySelector('.artifact-view')!.getAttribute('data-version')).toBe('2000');
    expect(root.querySelector('.artifact-doc h1')!.textContent).toBe('Plan v2');
    expect(root.querySelector<HTMLElement>('.artifact-doc')!.scrollTop).toBe(40);

    // The same version is not fetched again on a redraw.
    source.emit('unread', { workItemId: 1, count: 0 });
    await rendered();
    await flush();
    expect(posts.filter((post) => post.url.includes('/artifact/')).length).toBe(fetches + 1);

    // An answer that comes after a newer version replaced its own is dropped.
    let late: () => void = () => {};

    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan v3', wait: new Promise<void>((resolve) => (late = resolve)) };
    source.emit('artifact', { artifact: { ...artifact('chat/plan.md', 'markdown', 'md'), updatedAt: 3_000 } });
    await rendered();
    await flush();
    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan v2\n\n![pic](plan/pic.png) [page](p.html)' };
    source.emit('artifact', { artifact: { ...artifact('chat/plan.md', 'markdown', 'md'), updatedAt: 4_000 } });
    await rendered();
    await flush();
    await flush();
    late();
    await flush();
    await flush();
    expect(root.querySelector('.artifact-view')!.getAttribute('data-version')).toBe('4000');
    expect(root.querySelector('.artifact-doc h1')!.textContent).toBe('Plan v2');

    // Another selection's artifact of the same path and time is fetched for it, never shown from the last one's.
    const before = posts.filter((post) => post.url.includes('/artifact/')).length;

    source.emit('scope', { scope: { ...scope, scopeGen: scope.scopeGen + 1 } });
    await rendered();
    await flush();
    await flush();
    expect(posts.filter((post) => post.url.includes('/artifact/')).length).toBe(before + 1);

    // Open in new window: the drawn document, without copy buttons, as a page of its own.
    const bootPage = new DOMParser().parseFromString(PAGE_ASSETS['index.html']!.body, 'text/html');
    const stylesheets = [...bootPage.body.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
    const expectedStyles = ['codicon.css', 'theme.css', 'page.css'].map((name) => `${location.origin}/page/${PAGE_ASSETS[name]!.hashed}`);

    expect(stylesheets).toHaveLength(3);
    for (const sheet of stylesheets) {
      sheet.href = `${location.origin}/page/${sheet.getAttribute('href')}`;
      document.body.append(sheet);
    }
    // The console adds its own stylesheet to the head; an artifact window must not copy it.
    const xterm = document.createElement('link');

    xterm.rel = 'stylesheet';
    xterm.href = `${location.origin}/page/${PAGE_ASSETS['xterm.css']!.hashed}`;
    document.head.append(xterm);
    onTestFinished(() => [...stylesheets, xterm].forEach((sheet) => sheet.remove()));
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    let blob: Blob | null = null;

    Object.assign(URL, { createObjectURL: vi.fn((value: Blob) => ((blob = value), 'blob:x')), revokeObjectURL: vi.fn() });
    await click('[data-action="artifact-window"]');
    expect(opened).toHaveBeenCalledWith('blob:x', '_blank', 'noopener');

    const html = await blob!.text();

    expect(html).toContain('<h1 data-anchor="plan-v2" id="plan-v2">Plan v2</h1>');
    expect(html).toContain('class="artifact-window"');
    const openedPage = new DOMParser().parseFromString(html, 'text/html');

    expect([...openedPage.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((sheet) => sheet.href)).toEqual(expectedStyles);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).not.toContain('data-action="close-artifact"');
    // Its head: the type's icon, the title and when it changed as the full time, since the window is not redrawn.
    const windowHead = new DOMParser().parseFromString(html, 'text/html').querySelector('.artifact-head')!;
    const time = windowHead.querySelector('.artifact-age')!;

    expect([...windowHead.children].map((node) => node.className)).toEqual(['codicon codicon-markdown artifact-type', 'artifact-title', 'artifact-age']);
    expect(time.textContent).toBe(time.getAttribute('title'));
    expect(time.textContent).toMatch(/^\d{4}-\d{2}-\d{2} /);
    // Its pictures and links name the server in full, since a blob: document has no base for the page's paths.
    expect(html).toContain(`src="${location.origin}/v1/conversation/artifact/pk/chat/plan/pic.png"`);
    expect(html).toContain(`href="${location.origin}/v1/conversation/artifact/pk/chat/p.html"`);
    expect(html).not.toContain('data-action="artifact"');

    // A link to another artifact opens it in place.
    answers['/artifact/'] = { status: 200, body: {}, text: '[page](p.html)' };
    source.emit('artifact', { artifact: { ...artifact('chat/plan.md', 'markdown', 'md'), updatedAt: 3_000 } });
    await rendered();
    await flush();
    await flush();
    await click('.artifact-doc a[data-path="chat/p.html"]');
    expect(root.querySelector('iframe')!.getAttribute('src')).toBe('/v1/conversation/artifact/pk/chat/p.html?v=1500');
    page.close();
  });

  it('scrolls to the heading or footnote a #name link in a Markdown artifact names, by click or Enter, without changing the route, and links them in a new window', async () => {
    const { page, source } = start();

    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan\n\n[to notes](#notes) and a note[^1] [hidden](#hidden)\n\n## Notes\n\n<details>\n<summary>Out</summary>\n\n<details>\n<summary>In</summary>\n\n### Hidden\n\n</details>\n</details>\n\n[^1]: The note.' };
    await hello(source);
    await click('#head .artifact-tab[data-path="chat/plan.md"]');
    await flush();
    await flush();

    const doc = root.querySelector<HTMLElement>('.artifact-doc')!;
    const shown: string[] = [];

    expect(doc.classList.contains('md-doc')).toBe(true);
    Object.assign(HTMLElement.prototype, { scrollIntoView(this: HTMLElement) { shown.push(this.getAttribute('data-anchor') ?? ''); } });
    onTestFinished(() => {
      delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
    });

    const hash = location.hash;

    await click('.artifact-doc a.anchor-link[data-target="notes"]');
    await click('.artifact-doc sup.footnote-ref a');
    doc.querySelector<HTMLElement>('.footnote-backref')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await rendered();
    expect(shown).toEqual(['notes', '^fn1', '^fnref1']);
    // A place inside closed sections opens each of them first.
    expect([...doc.querySelectorAll('details')].map((one) => one.open)).toEqual([false, false]);
    await click('.artifact-doc a.anchor-link[data-target="hidden"]');
    expect([...doc.querySelectorAll('details')].map((one) => one.open)).toEqual([true, true]);
    expect(shown.at(-1)).toBe('hidden');
    expect(location.hash).toBe(hash);

    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    let blob: Blob | null = null;

    Object.assign(URL, { createObjectURL: vi.fn((value: Blob) => ((blob = value), 'blob:x')), revokeObjectURL: vi.fn() });
    await click('[data-action="artifact-window"]');
    expect(opened).toHaveBeenCalled();

    const html = await blob!.text();

    expect(html).toContain('<h2 data-anchor="notes" id="notes">Notes</h2>');
    expect(html).toMatch(/<a class="anchor-link" tabindex="0" role="link" data-target="notes" href="#notes">to notes<\/a>/);
    page.close();
  });

  it("draws a reply's pictures from the files its links open, through the local file route, and a note for one the server refuses", async () => {
    const { page, source } = start();
    const opening = 'Before and after:\n\n![Before](./.wip/shots/before.png) ![Outside](../elsewhere/out.png) ![Odd](mailto:odd@example.com)\n\nSee [the shot](./.wip/shots/before.png).';

    answers['/local-file?'] = { status: 200, body: { path: 'D:/w/.wip/shots/before.png', name: 'before.png', kind: 'image', contents: null, tooLarge: false, size: 7, entries: null, more: false, modified: 1_000 } };
    await hello(source, { items: [reply('r1', 1, { opening })] });

    const pictures = () => [...root.querySelectorAll<HTMLImageElement>('li.reply img[data-picture]')];
    const asked = (img: HTMLImageElement) => new URL(img.getAttribute('src')!, 'http://page');
    const [before, outside] = pictures();
    const shown = before!.getAttribute('src');

    expect(pictures().map((img) => img.alt)).toEqual(['Before', 'Outside']);
    expect(asked(before!).pathname).toBe('/v1/conversation/local-file-raw');
    expect(asked(before!).searchParams.get('pageKey')).toBe('pk');
    expect(asked(outside!).searchParams.get('path')).toBe('../elsewhere/out.png');
    // A scheme the route never reads shows its note at once; a picture the server refuses, once it fails to load.
    expect(root.querySelector('li.reply .picture.broken .picture-missing')!.textContent).toBe('Picture not shown: Odd');
    outside!.dispatchEvent(new Event('error'));
    before!.dispatchEvent(new Event('load'));
    await rendered();
    expect(outside!.parentElement!.classList.contains('broken')).toBe(true);
    expect(outside!.parentElement!.querySelector('.picture-missing')!.textContent).toBe('Picture not shown: Outside');
    expect(before!.parentElement!.classList.contains('broken')).toBe(false);

    // In another session's folder the same path is another file, at another address.
    await hello(source, { scope: { ...scope, cwd: 'D:/other', sessionId: 's2' }, sessions: [session({ id: 's2' })], items: [reply('r1', 1, { opening, sessionId: 's2' })] });
    expect(pictures()[0]!.getAttribute('src')).not.toBe(shown);
    expect(asked(pictures()[0]!).searchParams.get('path')).toBe('./.wip/shots/before.png');

    // The picture is read as the reply's link to the same path opens its file.
    await click('li.reply a.path-link');
    await flush();
    const read = posts.find((post) => post.url.startsWith('/v1/conversation/local-file?'))!;

    expect(new URL(shown!, 'http://page').searchParams.get('path')).toBe(new URL(read.url, 'http://page').searchParams.get('path'));
    page.close();
  });

  it("opens a reply's thumbnails in the lightbox over the page, by a press or a key, and its Open in tab reads the picture as the reply's link does", async () => {
    const { page, source } = start();
    const opening = 'Before and after:\n\n![Before](./.wip/shots/before.png)\n\n![After](./.wip/shots/after.png)';

    answers['/local-file?'] = { status: 200, body: { path: 'D:/w/.wip/shots/after.png', name: 'after.png', kind: 'image', contents: null, tooLarge: false, size: 7, entries: null, more: false, modified: 1_000 } };
    await hello(source, { items: [reply('r1', 1, { opening }), reply('r2', 2, { opening: 'Also ![Other](./other.png).' })] });

    const thumbnails = [...root.querySelectorAll<HTMLImageElement>('li.reply img[data-action="picture"]')];
    const lightbox = () => root.querySelector<HTMLElement>('#lightbox > .lightbox');

    // Both pictures in one row of thumbnails.
    expect([...root.querySelectorAll('li.reply p.pictures')].map((row) => row.querySelectorAll('img').length)).toEqual([2]);
    await click('li.reply img[alt="After"]');
    expect(lightbox()!.querySelector('.lightbox-count')!.textContent).toBe('2 of 2');
    expect(lightbox()!.querySelector('.lightbox-caption')!.textContent).toBe('After');
    // The page under it takes no focus or press; the toast stays live.
    expect(root.querySelector('main.main')!.closest('[inert]')).not.toBeNull();
    expect(root.querySelector('#toast')!.hasAttribute('inert')).toBe(false);
    act(() => void lightbox()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await rendered();
    expect(lightbox()).toBeNull();
    expect(root.querySelector('main.main')!.closest('[inert]')).toBeNull();

    // Enter and Space on a focused thumbnail open it, and closing gives it the focus back.
    for (const name of ['Enter', ' ']) {
      thumbnails[2]!.focus();
      act(() => void thumbnails[2]!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
      await rendered();
      expect(lightbox()!.classList.contains('single'), name).toBe(true);
      await click('#lightbox .lightbox-button.close');
      expect(lightbox()).toBeNull();
      expect(document.activeElement).toBe(thumbnails[2]);
    }

    // Open in tab reads the picture's file as a press on the reply's link to it would, in a file tab.
    await click('li.reply img[alt="After"]');
    await click('#lightbox .lightbox-button.open');
    await flush();
    expect(lightbox()).toBeNull();
    const read = posts.find((post) => post.url.startsWith('/v1/conversation/local-file?'))!;

    expect(new URL(read.url, 'http://page').searchParams.get('path')).toBe('./.wip/shots/after.png');
    expect(new URL(read.url, 'http://page').searchParams.get('path')).toBe(new URL(thumbnails[1]!.getAttribute('src')!, 'http://page').searchParams.get('path'));
    expect(root.querySelector('[data-action="local-tab"]')?.textContent).toContain('after.png');
    page.close();
  });

  it("runs Open in VS Code through the server and opens Open report's draft in a file tab from the menu's opens group, and shows a refusal", async () => {
    const { page, source } = start();
    const opens = [{ label: 'Open in VS Code', icon: 'vscode' }, { label: 'Open report', icon: 'symbol-file', file: 'D:/git/wt/1/reply.md' }];

    answers['/local-file?'] = { status: 200, body: { path: 'D:/git/wt/1/reply.md', name: 'reply.md', kind: 'markdown', contents: '# Reply', tooLarge: false, size: 7, entries: null, more: false, modified: 1_000 } };

    await hello(source, { groups: [listGroup('review', [listRow(1, { title: 'Fix it', opens, url: 'https://github.com/o/r/issues/1' })])] });
    await click('button.actions');
    // One group: what opens in VS Code, History, then the ticket.
    expect([...root.querySelectorAll('.actions-menu .menu-row')].map((row) => row.textContent)).toEqual(['Open in VS Code', 'Open report', 'History', 'Open ticket']);
    expect(root.querySelectorAll('.actions-menu .menu-separator')).toHaveLength(0);
    expect(root.querySelector('.actions-menu [data-action="row-command"] .codicon-vscode')).not.toBeNull();
    // Open report reads its draft through local-file into a file tab, never through VS Code.
    await click('.actions-menu [data-action="row-report"]');
    await flush();
    expect(posts.find((post) => post.url.endsWith('/row-command'))).toBeUndefined();
    expect(posts.some((post) => post.url.startsWith('/v1/conversation/local-file?') && post.url.endsWith(`path=${encodeURIComponent('D:/git/wt/1/reply.md')}`))).toBe(true);
    expect(root.querySelector('.actions-menu')).toBeNull();
    expect(root.querySelector('[data-action="local-tab"]')?.textContent).toContain('reply.md');

    answers['/row-command'] = { status: 409, body: { error: 'VS Code did not start: Code.exe was not found beside code on PATH.' } };
    await click('button.actions');
    await click('.actions-menu [data-action="row-command"]');
    await flush();
    await flush();
    expect(root.querySelector('.toast.warning .toast-text')!.textContent).toBe('VS Code did not start: Code.exe was not found beside code on PATH.');
    page.close();
  });

  it("opens each document in one tab whatever opened it: a link or Open report to an artifact's file in the artifact's tab, and a file by two spellings in one tab", async () => {
    window.innerWidth = 1440;
    const { page, source } = start();
    const draft = 'D:/w/.wip/artifacts/w1/chat/review.md';
    const read = (path: string, name: string, artifact?: string) => ({ status: 200, body: { path, name, kind: 'markdown', contents: '# Doc', tooLarge: false, size: 5, entries: null, more: false, modified: 1_000, ...(artifact === undefined ? {} : { artifact }) } });

    answers[`path=${encodeURIComponent(draft)}`] = read(draft, 'review.md', 'chat/review.md');
    answers[`path=${encodeURIComponent('.wip/artifacts/w1/chat/plan.md')}`] = read('D:/w/.wip/artifacts/w1/chat/plan.md', 'plan.md', 'chat/plan.md');
    answers['notes.md'] = read('D:/w/notes.md', 'notes.md');
    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan' };
    await hello(source, {
      groups: [listGroup('review', [listRow(1, { title: 'Fix it', opens: [{ label: 'Open report', icon: 'symbol-file', file: draft }] })])],
      items: [reply('r1', 2, { opening: 'See [plan](.wip/artifacts/w1/chat/plan.md), [notes](notes.md) and [the same notes](D:/w/notes.md).' })],
      artifacts: [artifact('chat/plan.md', 'markdown', 'md'), artifact('chat/review.md', 'markdown', 'md')],
    });

    const reads = () => posts.filter((post) => post.url.startsWith('/v1/conversation/local-file?')).length;
    const files = () => [...root.querySelectorAll('#detail .local-tab .tab-label')].map((label) => label.textContent);
    const shownArtifact = () => root.querySelector<HTMLElement>('#detail .artifact-tab.selected')?.dataset['path'];

    // A link to an artifact's file shows the artifact's tab once read, and no file tab; the link again reads it again, so the server checks it.
    await click('#panel a.path-link[data-target=".wip/artifacts/w1/chat/plan.md"]');
    await flush();
    expect(files()).toEqual([]);
    expect(shownArtifact()).toBe('chat/plan.md');
    await click('#detail [data-action="diff-tab"]');
    const read1 = reads();

    await click('#panel a.path-link[data-target=".wip/artifacts/w1/chat/plan.md"]');
    await flush();
    expect(reads()).toBe(read1 + 1);
    expect(shownArtifact()).toBe('chat/plan.md');

    // Two spellings of one file give one tab, the first.
    await click('#panel a.path-link[data-target="notes.md"]');
    await flush();
    await click('#panel a.path-link[data-target="D:/w/notes.md"]');
    await flush();
    expect(files()).toEqual(['notes.md']);
    expect(root.querySelector('#detail .local-tab.selected .tab-label')?.textContent).toBe('notes.md');

    // Open report on a draft that is an artifact selects that artifact.
    await click('button.actions');
    await click('.actions-menu [data-action="row-report"]');
    await flush();
    expect(shownArtifact()).toBe('chat/review.md');
    expect(files()).toEqual(['notes.md']);
    page.close();
  });

it("opens an artifact's file link by a fresh read each time: a link retargeted since opens the file, and a refused read says why", async () => {
    window.innerWidth = 1440;
    const { page, source } = start();
    const plan = '.wip/artifacts/w1/chat/plan.md';
    const link = `#panel a.path-link[data-target="${plan}"]`;
    const read = (path: string, artifact?: string) => ({ status: 200, body: { path, name: 'plan.md', kind: 'markdown', contents: '# Doc', tooLarge: false, size: 5, entries: null, more: false, modified: 1_000, ...(artifact === undefined ? {} : { artifact }) } });
    const shown = () => root.querySelector('#detail .side-switch > .selected[data-id]')?.getAttribute('data-id');
    const settle = async () => {
      await flush();
      await flush();
    };

    answers['local-file'] = read(`D:/w/${plan}`, 'chat/plan.md');
    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan' };
    await hello(source, { items: [reply('r1', 2, { opening: `See [plan](${plan}).` })] });
    await click(link);
    await settle();
    expect(shown()).toBe('artifact:chat/plan.md');
    await click('#detail [data-action="diff-tab"]');

    // The link now resolves to a file outside the artifact folder: it opens that file, not the artifact it named before.
    answers['local-file'] = read('D:/elsewhere/plan.md');
    await click(link);
    await settle();
    expect(shown()).toBe('file:D:/elsewhere/plan.md');
    await click('#detail .local-tab.selected [data-action="local-close"]');
    await click('#detail [data-action="diff-tab"]');

    // A read the server refuses now, as on a paired device, says why and opens no artifact.
    answers['local-file'] = { status: 403, body: { error: 'This device can only open files in the work item’s folders.' } };
    await click(link);
    await settle();
    expect(shown()).toBe(`file:${plan}`);
    expect(root.querySelector('#detail .file-viewer .empty')?.textContent).toBe('This device can only open files in the work item’s folders.');
    page.close();
  });

  it('leaves the tab the operator moved to when a file read answers late as an artifact, and keeps the artifact for the column of a narrow page', async () => {
    window.innerWidth = 1440;
    const plan = '.wip/artifacts/w1/chat/plan.md';
    const artifactRead = { status: 200, body: { path: `D:/w/${plan}`, name: 'plan.md', kind: 'markdown', contents: '# Plan', tooLarge: false, size: 6, entries: null, more: false, modified: 1_000, artifact: 'chat/plan.md' } };
    const kept = () => posts.filter((post) => post.url.endsWith('/page-tabs')).length;
    let release = (): void => {};

    answers['local-file'] = { ...artifactRead, wait: new Promise((resolve) => (release = resolve)) };
    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan' };

    const { page, source } = start();

    await hello(source, { items: [reply('r1', 2, { opening: `See [plan](${plan}).` })] });
    await click(`#panel a.path-link[data-target="${plan}"]`);
    await flush();
    await click('#detail [data-action="diff-tab"]');

    const before = kept();

    release();
    await flush();
    await flush();
    expect(root.querySelector('#detail [data-action="diff-tab"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('#detail .local-tab')).toBeNull();
    expect(root.querySelector('#detail .artifact-tab[data-path="chat/plan.md"]')).not.toBeNull();
    expect(kept()).toBe(before);
    page.close();

    // A file tab restored on a narrow page waits for the column while Chat shows; read as an artifact, the artifact waits there instead.
    window.innerWidth = 1000;
    localStorage.setItem('volant.tabs', JSON.stringify({ w1: { side: 'file', tab: 'conversation', parts: { documents: { artifact: null, files: [{ target: plan, line: null }], file: 0 }, repository: { changes: false, changesFile: null, filesTab: false, filesFile: null } } } }));
    answers['local-file'] = artifactRead;

    const keptBefore = kept();
    const narrow = start();

    await hello(narrow.source);
    await flush();
    await flush();
    expect(root.querySelector('#head [data-tab="conversation"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.classList.contains('off-conversation')).toBe(false);
    expect(root.querySelector('#head .local-tab')).toBeNull();
    resizeTo(1920);
    await rendered();
    expect(root.querySelector('#detail .artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/plan.md');
    expect(kept()).toBe(keptBefore);
    narrow.page.close();
  });

  it('reads a file tab whose read is still on its way across a reconnect again once that read answers, loading or loaded, and never shows the earlier answer', async () => {
    window.innerWidth = 1440;
    history.replaceState(null, '', '#w=1');
    const { page, source } = start();
    const items = [reply('r1', 2, { opening: 'See [notes](notes.md).' })];
    const reads = () => posts.filter((post) => post.url.startsWith('/v1/conversation/local-file?')).length;
    const text = () => root.querySelector('#detail .detail-body .file-viewer .artifact-doc')?.textContent?.trim();
    let release = (): void => {};

    answers['local-file'] = { status: 403, body: { error: 'Not this page.' }, wait: new Promise((resolve) => (release = resolve)) };
    await hello(source, { items });
    await click('#panel a.path-link');
    await flush();
    expect(reads()).toBe(1);

    answers['local-file'] = { status: 200, body: { path: 'D:/w/notes.md', name: 'notes.md', kind: 'markdown', contents: '# Fresh', tooLarge: false, size: 7, entries: null, more: false, modified: 1_000 } };
    source.emit('hello', { key: 'pk9', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await hello(source, { key: 'pk9', scope: { ...scope, scopeGen: 6 }, items });
    await flush();
    await flush();
    // A tab is read once at a time, so the new stream's read waits for the earlier one.
    expect(reads()).toBe(1);

    release();
    await flush();
    await flush();
    await flush();
    expect(reads()).toBe(2);
    expect(text()).toBe('Fresh');
    expect(root.querySelector('#detail .file-viewer .empty')).toBeNull();

    // A loaded tab read again as a turn ends, its read still on its way at a reconnect, is read again then, and the earlier answer never shows.
    answers['local-file'] = { status: 200, body: { path: 'D:/w/notes.md', name: 'notes.md', kind: 'markdown', contents: '# Stale', tooLarge: false, size: 7, entries: null, more: false, modified: 1_000 }, wait: new Promise((resolve) => (release = resolve)) };
    source.emit('session', { session: session({ state: 'running' }) });
    await rendered();
    source.emit('session', { session: session({ state: 'idle' }) });
    await rendered();
    await flush();
    expect(reads()).toBe(3);
    answers['local-file'] = { status: 200, body: { path: 'D:/w/notes.md', name: 'notes.md', kind: 'markdown', contents: '# Current', tooLarge: false, size: 9, entries: null, more: false, modified: 1_000 } };
    source.emit('hello', { key: 'pk10', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' })])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await hello(source, { key: 'pk10', scope: { ...scope, scopeGen: 7 }, items });
    await flush();
    expect(reads()).toBe(3);
    expect(text()).toBe('Fresh');

    release();
    await flush();
    await flush();
    await flush();
    expect(reads()).toBe(4);
    expect(text()).toBe('Current');
    page.close();
  });

  it('closes the tab shown to its neighbour in the strip, the one before it else after it, keeps the selection when another tab closes, and keeps no choice for the tab shown next', async () => {
    window.innerWidth = 1440;
    const { page, source } = start();

    answers['/local-file?'] = { status: 404, body: { error: 'Not found.' } };
    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan' };
    await hello(source, { items: [reply('r1', 2, { opening: 'See [a](src/a.ts) and [b](src/b.ts).' })] });

    const shown = () => root.querySelector('#detail .side-switch > .selected[data-id]')?.getAttribute('data-id');
    const kept = () => posts.filter((post) => post.url.endsWith('/page-tabs')).map((post) => post.body);

    await click('#detail .artifact-tab[data-path="chat/p.html"] .tab-open');
    await click('#panel a.path-link[data-target="src/a.ts"]');
    await click('#panel a.path-link[data-target="src/b.ts"]');
    await flush();
    await click('#detail .local-tab [data-action="local-tab"]');
    expect([...root.querySelectorAll('#detail .side-switch > [data-id]')].map((tab) => tab.getAttribute('data-id'))).toEqual(['changes', 'files', 'artifact:chat/p.html', 'artifact:chat/plan.md', 'file:src/a.ts', 'file:src/b.ts', 'console']);
    expect(shown()).toBe('file:src/a.ts');

    // Closing a tab not shown changes nothing else, a file's or an artifact's.
    const before = kept().length;

    await click('#detail .local-tab:not(.selected) [data-action="local-close"]');
    expect(shown()).toBe('file:src/a.ts');
    await click('#detail .artifact-tab[data-path="chat/plan.md"] .tab-close');
    expect(shown()).toBe('file:src/a.ts');
    expect(kept().slice(before)).toEqual([expect.objectContaining({ close: { path: 'chat/plan.md', updatedAt: 1_500 } })]);

    // Closing the tab shown shows the one before it, an artifact here, then with no document left Changes; neither is kept as a choice.
    await click('#detail .local-tab.selected [data-action="local-close"]');
    expect(shown()).toBe('artifact:chat/p.html');
    expect(kept().slice(before)).toHaveLength(1);
    await click('#detail .artifact-tab.selected .tab-close');
    expect(shown()).toBe('changes');
    expect(kept().slice(before)).toEqual([expect.objectContaining({ close: { path: 'chat/plan.md', updatedAt: 1_500 } }), expect.objectContaining({ close: { path: 'chat/p.html', updatedAt: 1_500 } })]);
    page.close();
  });

  it('closes the selected tab with a close mark on Ctrl+W in the installed app, and never its window', async () => {
    window.innerWidth = 1440;
    installed = true;
    const { page, source } = start();

    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan' };
    await hello(source);

    const shown = () => root.querySelector('#detail .side-switch > .selected[data-id]')?.getAttribute('data-id');
    const press = async (init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true, ...init });

      act(() => void document.body.dispatchEvent(event));
      await rendered();
      return event.defaultPrevented;
    };

    await click('#detail .artifact-tab[data-path="chat/p.html"] .tab-open');
    expect(shown()).toBe('artifact:chat/p.html');
    // Ctrl+Shift+W is not the key; Ctrl+W closes the tab shown, for its neighbour.
    expect(await press({ shiftKey: true })).toBe(false);
    expect(shown()).toBe('artifact:chat/p.html');
    expect(await press()).toBe(true);
    expect(root.querySelector('#detail .artifact-tab[data-path="chat/p.html"]')).toBeNull();
    expect(shown()).toBe('artifact:chat/plan.md');

    // Over a dialog, and on a tab with no close mark, it closes nothing, nor the window.
    const dialog = document.createElement('div');

    dialog.setAttribute('aria-modal', 'true');
    root.append(dialog);
    expect(await press()).toBe(true);
    expect(shown()).toBe('artifact:chat/plan.md');
    dialog.remove();
    await click('#detail [data-action="diff-tab"]');
    expect(await press()).toBe(true);
    expect(shown()).toBe('changes');

    // A key a part stops, as the console typing, is its own, but the window still stays.
    await click('#detail .artifact-tab[data-path="chat/plan.md"] .tab-open');
    const taken = (event: Event) => event.stopPropagation();

    document.body.addEventListener('keydown', taken, { once: true });
    expect(await press()).toBe(true);
    expect(shown()).toBe('artifact:chat/plan.md');

    // Task Manager and Settings cover the work item's tabs, so it closes none of them.
    const closes = () => posts.filter((post) => post.url.endsWith('/page-tabs') && 'close' in post.body).length;
    const before = closes();

    await click('.icon-strip [data-action="icon-strip-task-manager"]');
    expect(await press()).toBe(true);
    await click('.icon-strip [data-action="icon-strip-work"]');
    expect(shown()).toBe('artifact:chat/plan.md');
    await click('.icon-strip [data-action="icon-strip-settings"]');
    await flush();
    expect(await press()).toBe(true);
    expect(closes()).toBe(before);
    page.close();
  });

  it('leaves Ctrl+W to a browser tab, which closes it', async () => {
    window.innerWidth = 1440;
    const { page, source } = start();
    const event = new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, bubbles: true, cancelable: true });

    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan' };
    await hello(source);
    await click('#detail .artifact-tab[data-path="chat/plan.md"] .tab-open');
    act(() => void document.body.dispatchEvent(event));
    await rendered();
    expect(event.defaultPrevented).toBe(false);
    expect(root.querySelector('#detail .artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/plan.md');
    page.close();
  });

  it('reads Ctrl+W, Cmd+W on macOS, and the W key of a layout without Latin letters as the key that closes a tab', () => {
    const key = (init: KeyboardEventInit) => new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ...init });

    expect(closeTabKey(key({ ctrlKey: true }), false)).toBe(true);
    expect(closeTabKey(key({ key: 'W', ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(closeTabKey(key({ ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(closeTabKey(key({ metaKey: true }), false)).toBe(false);
    expect(closeTabKey(key({ metaKey: true }), true)).toBe(true);
    expect(closeTabKey(key({ ctrlKey: true }), true)).toBe(false);
    expect(closeTabKey(key({ key: 'ц', ctrlKey: true }), false)).toBe(true);
    // Dvorak's comma sits on the W key's place, and the browser reads it as a comma.
    expect(closeTabKey(key({ key: ',', ctrlKey: true }), false)).toBe(false);
  });

  it('shows the conversation in place of an artifact another device closes on a narrow page, and Status on a wide one, keeping no choice', async () => {
    window.innerWidth = 1000;
    const { page, source } = start();
    const kept = () => posts.filter((post) => post.url.endsWith('/page-tabs')).length;

    await hello(source);
    await click('#head .artifact-tab[data-path="chat/plan.md"] .tab-open');
    expect(root.querySelector('#head .artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/plan.md');

    const before = kept();

    source.emit('tabs', { workItemId: 1, tabs: { tab: null, closed: [{ path: 'chat/plan.md', updatedAt: 1_500 }] } });
    await rendered();
    expect(root.querySelector('#head .artifact-tab[data-path="chat/plan.md"]')).toBeNull();
    expect(root.querySelector('#head [data-tab="conversation"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.classList.contains('off-conversation')).toBe(false);
    // On a wider page the column shows Changes, as it would have.
    resizeTo(1920);
    await rendered();
    expect(root.querySelector('#detail [data-action="diff-tab"]')?.getAttribute('aria-selected')).toBe('true');
    expect(kept()).toBe(before);
    page.close();
  });

  it('reads the file tab shown again when chosen, after a turn and on a reconnect, keeping its place and its view through a failed read, and a newer read wins', async () => {
    window.innerWidth = 1440;
    // The page asks for its work item, so it shows it again on a new stream.
    history.replaceState(null, '', '#w=1');
    const { page, source } = start();
    const read = (contents: string, wait?: Promise<void>) => ({ status: 200, body: { path: 'D:/w/notes.md', name: 'notes.md', kind: 'markdown', contents, tooLarge: false, size: 7, entries: null, more: false, modified: 1_000 }, ...(wait === undefined ? {} : { wait }) });
    const items = [reply('r1', 2, { opening: 'See [notes](notes.md).' })];
    const doc = () => root.querySelector<HTMLElement>('#detail .detail-body .file-viewer .artifact-doc');
    const text = () => doc()?.textContent?.trim();
    const reads = () => posts.filter((post) => post.url.startsWith('/v1/conversation/local-file?')).length;
    const settle = async () => {
      await flush();
      await flush();
    };
    let release = (): void => {};

    answers['local-file'] = read('# One');
    await hello(source, { items });
    await click('#panel a.path-link');
    await settle();
    expect(text()).toBe('One');
    doc()!.scrollTop = 200;
    doc()!.dispatchEvent(new Event('scroll'));
    await rendered();

    // A turn that ends reads it again, showing what it read until the answer comes, then the new text where the reader was.
    answers['local-file'] = read('# Two', new Promise((resolve) => (release = resolve)));
    source.emit('session', { session: session({ state: 'running' }) });
    await rendered();
    expect(reads()).toBe(1);
    source.emit('session', { session: session({ state: 'idle' }) });
    await rendered();
    await settle();
    expect(reads()).toBe(2);
    expect(text()).toBe('One');
    release();
    await settle();
    expect(text()).toBe('Two');
    expect(doc()!.scrollTop).toBe(200);

    // Chosen again, it reads again; a failed read keeps what it shows.
    answers['local-file'] = { status: 500, body: { error: 'The disk is busy.' } };
    await click('#detail [data-action="diff-tab"]');
    await click('#detail [data-action="local-tab"]');
    await settle();
    expect(reads()).toBe(3);
    expect(text()).toBe('Two');

    // A reconnect tries it again once the new stream shows the work item.
    answers['local-file'] = read('# Three');
    source.emit('hello', { key: 'pk9', groups: [listGroup('progress', [listRow(1, { title: 'Fix it' }), listRow(2, { title: 'Side' })])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(reads()).toBe(3);
    await hello(source, { key: 'pk9', scope: { ...scope, scopeGen: 6 }, items });
    await settle();
    expect(reads()).toBe(4);
    expect(text()).toBe('Three');

    // Chosen again while a read is on its way, the tab is read again once that read answers, and the earlier answer is dropped.
    answers['local-file'] = read('# Old', new Promise((resolve) => (release = resolve)));
    await click('#detail [data-action="local-tab"]');
    answers['local-file'] = read('# New');
    await click('#detail [data-action="local-tab"]');
    await settle();
    expect(reads()).toBe(5);
    release();
    await settle();
    expect(reads()).toBe(6);
    expect(text()).toBe('New');
    page.close();
  });

  it('drops a file read for a work item the page has left, and gives a restored file tab to its artifact without keeping a choice or opening a closed one', async () => {
    window.innerWidth = 1440;
    const plan = '.wip/artifacts/w1/chat/plan.md';
    const tabs = (target: string) => ({ side: 'file', tab: 'conversation', parts: { documents: { artifact: null, files: [{ target, line: null }], file: 0 }, repository: { changes: false, changesFile: null, filesTab: false, filesFile: null } } });

    localStorage.setItem('volant.tabs', JSON.stringify({ w1: tabs(plan) }));
    answers['local-file'] = { status: 200, body: { path: `D:/w/${plan}`, name: 'plan.md', kind: 'markdown', contents: '# Plan', tooLarge: false, size: 6, entries: null, more: false, modified: 1_000, artifact: 'chat/plan.md' } };
    answers['/artifact/'] = { status: 200, body: {}, text: '# Plan' };

    const { page, source } = start();
    const kept = () => posts.filter((post) => post.url.endsWith('/page-tabs')).map((post) => post.body);

    await hello(source);
    await flush();
    await flush();
    expect(root.querySelector('#detail .artifact-tab.selected')?.getAttribute('data-path')).toBe('chat/plan.md');
    expect(root.querySelector('#detail .local-tab')).toBeNull();
    expect(kept()).toEqual([]);
    page.close();

    // Closed on every device, it stays closed: Changes shows.
    localStorage.setItem('volant.tabs', JSON.stringify({ w1: tabs(plan) }));
    const again = start();

    await hello(again.source, { tabs: { tab: null, closed: [{ path: 'chat/plan.md', updatedAt: 1_500 }] } });
    await flush();
    await flush();
    expect(root.querySelector('#detail .artifact-tab[data-path="chat/plan.md"]')).toBeNull();
    expect(root.querySelector('#detail [data-action="diff-tab"]')?.getAttribute('aria-selected')).toBe('true');
    expect(kept()).toEqual([]);

    // A read that answers after the page has left its work item is dropped, there and on the work item's return.
    let release = (): void => {};

    answers['local-file'] = { status: 200, body: { path: 'D:/w/notes.md', name: 'notes.md', kind: 'markdown', contents: '# Late', tooLarge: false, size: 6, entries: null, more: false, modified: 1_000 }, wait: new Promise((resolve) => (release = resolve)) };
    again.source.emit('reply', { reply: reply('r2', 3, { opening: 'See [notes](notes.md).' }) });
    await rendered();
    await click('#panel a.path-link[data-target="notes.md"]');
    await click('[data-work-item="2"]');
    await hello(again.source, { scope: { ...scope, workItemId: 2, scopeGen: 4 } });
    answers['local-file'] = { status: 200, body: { path: 'D:/w/notes.md', name: 'notes.md', kind: 'markdown', contents: '# Now', tooLarge: false, size: 5, entries: null, more: false, modified: 1_000 } };
    await click('[data-work-item="1"]');
    await hello(again.source, { scope: { ...scope, scopeGen: 5 }, items: [reply('r2', 3, { opening: 'See [notes](notes.md).' })] });
    await flush();
    await flush();
    release();
    await flush();
    await flush();
    expect(root.querySelector('#detail .file-viewer .artifact-doc')?.textContent?.trim()).toBe('Now');
    again.page.close();
  });

  it('ends its listeners when it closes, so a page started again on the same root handles each click once', async () => {
    window.innerWidth = 1440;
    const first = start();

    await hello(first.source);
    first.page.close();

    const second = start();

    await hello(second.source);
    posts = [];
    await click('#detail [data-side="console"]');
    expect(posts.filter((post) => post.url.endsWith('/page-tabs')).map((post) => post.body)).toEqual([expect.objectContaining({ tab: 'console' })]);
    second.page.close();
  });

  it('says it is the installed app as it opens its stream', async () => {
    installed = true;

    const { page, source } = start();

    expect(source.url).toBe('/v1/conversation/events?page=1&installed=1');
    page.close();

    installed = false;

    const again = start();

    expect(again.source.url).toBe('/v1/conversation/events?page=1');
    again.page.close();
  });

});
