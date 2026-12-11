import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { html } from './html.js';
import { loadMermaid, startPage } from '../main.js';
import { rendered } from './rendered.js';
import { showToast } from '../shell/toast.js';
import { message, reply, session, scope, listRow, listGroup, artifact, FakeSource, serverAnswer } from './pageFixtures.js';
import { LINK_KINDS } from './linkKinds.js';

describe('the page in use', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;
  let answers: Record<string, { status: number; body: unknown; text?: string; wait?: Promise<void> }>;
  let installed: boolean;

  beforeEach(() => {
    posts = [];
    answers = {};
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

  const start = (loadDiagrams: () => Promise<boolean> = async () => false) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.includes(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => answer.text ?? '' } as unknown as Response;
    });
    const mermaid = vi.fn(loadDiagrams);
    const opened: string[] = [];
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, loadMermaid: mermaid, openUrl: (url) => opened.push(url), standalone: () => installed });

    return { page, source: FakeSource.last!, mermaid, opened };
  };
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  const click = async (selector: string) => {
    root.querySelector<HTMLElement>(selector)!.click();
    await rendered();
  };
  /** Opens or closes a menu, whose component draws it, and runs the microtasks after that draw: the page paints only after them. */
  const toggleMenu = async (selector: string) => {
    await act(() => click(selector));
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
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

  it('shows the embedded browser in its host, and keeps it showing under a menu, toast or modal, sending the layers over it and the backdrop darkening', async () => {
    const postMessage = vi.fn();
    const parentWindow = { postMessage } as unknown as Window;
    vi.spyOn(window, 'parent', 'get').mockReturnValue(parentWindow);
    onTestFinished(() => { vi.restoreAllMocks(); });
    window.innerWidth = 1920;
    const boxes: Record<string, { left: number; top: number; right: number; bottom: number }> = {
      'iframe-slot': { left: 1000, top: 120, right: 1900, bottom: 1000 },
      'tab-menu': { left: 1400, top: 100, right: 1880, bottom: 500 },
      'test-backdrop': { left: 0, top: 0, right: 1920, bottom: 1080 },
      'test-dialog': { left: 700, top: 300, right: 1300, bottom: 700 },
    };
    // Size observers that report only when the test says so, so the toast's host can say its toast grew.
    const sized: Array<{ report: () => void; watched: Element[] }> = [];
    vi.stubGlobal('ResizeObserver', class {
      readonly watched: Element[] = [];
      constructor(report: () => void) { sized.push({ report, watched: this.watched }); }
      observe(element: Element): void { this.watched.push(element); }
      unobserve(): void {}
      disconnect(): void {}
    });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const box = Object.entries(boxes).find(([name]) => this.classList.contains(name))?.[1] ?? { left: 0, top: 0, right: 0, bottom: 0 };
      return { ...box, x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top, toJSON: () => box } as DOMRect;
    });
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000,
      toExtension: async () => ({ ok: true }),
    });
    const source = FakeSource.last!;
    await hello(source, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] });
    for (let index = 0; index < 8; index++) {
      source.emit('artifact', { artifact: { path: `chat/a${index}.md`, owner: 'chat', kind: 'note', title: `Note ${index}`, ext: 'md', type: 'markdown', updatedAt: 10_000 + index } });
      await rendered();
    }
    await flush();
    await click('#detail [data-action="iframe-open"]');
    await flush();
    // The column's strip narrowed to room for the chosen tab alone, so the rest go into More.
    boxes['side-switch'] = { left: 1000, top: 85, right: 1001, bottom: 120 };
    await click('#detail .link-tab.selected [data-action="iframe-open"]');
    await flush();
    const last = (): Record<string, unknown> | undefined => postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe').at(-1);
    expect(last()).toMatchObject({ left: 1000, holes: [], dim: 0, modal: false });

    // The More menu over the Browser tab is cut out of the frame, which stays.
    await toggleMenu('#detail [data-action="tab-menu"]');
    // Before the page paints it.
    expect(last()).toMatchObject({ left: 1000, holes: [{ left: 1400, top: 100, width: 480, height: 400 }], modal: false });
    await flush();
    expect(last()).toMatchObject({ left: 1000, holes: [{ left: 1400, top: 100, width: 480, height: 400 }], modal: false });
    await toggleMenu('#detail [data-action="tab-menu"]');
    await flush();
    expect(last()).toMatchObject({ left: 1000, holes: [] });

    // A modal dialog over its backdrop: the frame darkens by the backdrop's alpha and the dialog is cut out.
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop test-backdrop';
    backdrop.style.backgroundColor = 'rgba(0, 0, 0, 0.4)';
    const dialog = document.createElement('div');
    dialog.className = 'test-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    backdrop.append(dialog);
    root.append(backdrop);
    await flush();
    expect(last()).toMatchObject({ left: 1000, holes: [{ left: 700, top: 300, width: 600, height: 400 }], dim: 0.4, modal: true });
    // An opaque backdrop, as the phone's full-screen dialogs have, hides it.
    backdrop.style.backgroundColor = 'rgb(30, 30, 30)';
    dialog.classList.add('opaque');
    await flush();
    expect(last()).not.toHaveProperty('left');
    backdrop.remove();
    await flush();
    expect(last()).toMatchObject({ left: 1000, holes: [], dim: 0, modal: false });

    // Update ready over the frame is cut out of it, so an embedded site never hides it.
    const update = document.createElement('div');
    update.className = 'conn-update';
    boxes['conn-update'] = { left: 1200, top: 800, right: 1600, bottom: 860 };
    root.querySelector('#connection')!.append(update);
    await flush();
    expect(last()).toMatchObject({ left: 1000, holes: [{ left: 1200, top: 800, width: 400, height: 60 }], modal: false });
    update.remove();
    await flush();
    expect(last()).toMatchObject({ left: 1000, holes: [] });

    // A toast replaced in place by a longer text that reaches over the frame is cut out of it, which only its size says.
    showToast('Short.', 'info');
    await flush();
    expect(last()).toMatchObject({ left: 1000, holes: [] });
    boxes['toast'] = { left: 900, top: 100, right: 1500, bottom: 200 };
    for (const observer of sized.filter((one) => one.watched.some((element) => element.id === 'toast'))) observer.report();
    await flush();
    expect(last()).toMatchObject({ left: 1000, holes: [{ left: 900, top: 100, width: 600, height: 100 }] });
    root.querySelector('#toast [data-action="toast-dismiss"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await rendered();
    await vi.waitFor(() => expect(last()).toMatchObject({ left: 1000, holes: [] }), { timeout: 4_000 });

    // A layer sliding over the frame is followed each frame while its transition runs, not only when it ends.
    const sliding = document.createElement('div');
    sliding.className = 'glass sliding';
    root.append(sliding);
    await flush();
    sliding.dispatchEvent(new Event('transitionrun', { bubbles: true }));
    await rendered();
    boxes['sliding'] = { left: 950, top: 200, right: 1200, bottom: 400 };
    await vi.waitFor(() => expect(last()).toMatchObject({ holes: [{ left: 950, top: 200, width: 250, height: 200 }] }), { timeout: 4_000 });
    boxes['sliding'] = { left: 1000, top: 200, right: 1300, bottom: 400 };
    await vi.waitFor(() => expect(last()).toMatchObject({ holes: [{ left: 1000, width: 300 }] }), { timeout: 4_000 });
    sliding.dispatchEvent(new Event('transitionend', { bubbles: true }));
    await rendered();
    const sent = postMessage.mock.calls.length;
    await new Promise((done) => setTimeout(done, 60));
    // Stopped, it is no longer followed.
    expect(postMessage.mock.calls.length).toBe(sent);
    page.close();
  }, 20_000);

  it('cuts a menu out of the embedded browser where it is placed, flipped to fit, before the page paints it', async () => {
    vi.spyOn(window, 'parent', 'get').mockReturnValue({ postMessage: vi.fn() } as unknown as Window);
    const postMessage = vi.mocked(window.parent.postMessage);
    window.innerWidth = 1920;
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1920);
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(1080);
    let narrow = false;
    // More's button at the page's right edge: its menu, 480 wide, runs past the page down and to the right, and fits flipped to the left.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const box = this.classList.contains('iframe-slot')
        ? { left: 1000, top: 120, right: 1900, bottom: 1000 }
        : this.classList.contains('tab-menu')
          ? this.classList.contains('flip-x') ? { left: 1420, top: 120, right: 1900, bottom: 520 } : { left: 1860, top: 120, right: 2340, bottom: 520 }
          : this.classList.contains('tab-more') ? { left: 1860, top: 85, right: 1900, bottom: 120 } : this.classList.contains('side-switch') && narrow ? { left: 1000, top: 85, right: 1001, bottom: 120 } : { left: 0, top: 0, right: 0, bottom: 0 };
      return { ...box, x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top, toJSON: () => box } as DOMRect;
    });
    const page = startPage(root, {
      linkKinds: LINK_KINDS,
      fetch: (async (url: string, init?: { body?: string }) => ({ status: 200, ok: true, json: async () => serverAnswer(url, init) })) as unknown as typeof globalThis.fetch,
      EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000,
      toExtension: async () => ({ ok: true }),
    });
    const source = FakeSource.last!;
    await hello(source, { settings: { iframeBrowser: true }, groups: [listGroup('progress', [listRow(1, { url: 'https://github.com/o/r/issues/1' })])] });
    for (let index = 0; index < 8; index++) {
      source.emit('artifact', { artifact: { path: `chat/a${index}.md`, owner: 'chat', kind: 'note', title: `Note ${index}`, ext: 'md', type: 'markdown', updatedAt: 10_000 + index } });
      await rendered();
    }
    await flush();
    await click('#detail [data-action="iframe-open"]');
    await flush();
    // The column's strip narrowed to room for the chosen tab alone, so the rest go into More.
    narrow = true;
    await click('#detail .link-tab.selected [data-action="iframe-open"]');
    await flush();
    const last = (): Record<string, unknown> | undefined => postMessage.mock.calls.map(([message]) => message as Record<string, unknown>).filter((message) => message['type'] === 'volant-iframe').at(-1);

    await toggleMenu('#detail [data-action="tab-menu"]');
    expect(root.querySelector('#detail .tab-menu')!.classList.contains('flip-x')).toBe(true);
    expect(last()).toMatchObject({ holes: [{ left: 1420, top: 120, width: 480, height: 400 }] });
    page.close();
  });
  it("shows the background image of the colour scheme the page shows, none and no translucent panes in a scheme without one, and follows a change of scheme at once", async () => {
    const changes = new Set<() => void>();
    // As a browser's, a listener goes when its signal aborts.
    const scheme = {
      matches: false,
      addEventListener: (_type: string, run: () => void, options?: { signal?: AbortSignal }) => {
        changes.add(run);
        options?.signal?.addEventListener('abort', () => changes.delete(run));
      },
    };

    vi.stubGlobal('matchMedia', (query: string) => (query === '(prefers-color-scheme: light)' ? scheme : { matches: false, addEventListener: () => {} }));
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });

    const html = document.documentElement;
    const layer = () => root.querySelector<HTMLElement>('#page-background')!;
    const shown = () => [html.classList.contains('page-background'), layer().hidden, layer().querySelector('img')?.getAttribute('src') ?? null, layer().style.getPropertyValue('--vc-page-background-dim')];
    const switchTo = async (light: boolean) => {
      scheme.matches = light;
      changes.forEach((run) => run());
      await rendered();
    };
    const { page, source } = start();

    // Only dark has an image.
    await hello(source, { settings: { background: { light: { dim: 60, blur: 24, image: null }, dark: { dim: 40, blur: 12, image: 'd1' } } } });
    expect(shown()).toEqual([true, false, '/v1/conversation/background?scheme=dark&v=d1', '40%']);
    await switchTo(true);
    expect(shown()).toEqual([false, true, null, '40%']);
    await switchTo(false);
    expect(shown()).toEqual([true, false, '/v1/conversation/background?scheme=dark&v=d1', '40%']);

    // Each scheme its own image, Dim and Blur; a settings event that sets light's shows it while the page shows light.
    source.emit('settings', { settings: { background: { light: { dim: 70, blur: 30, image: 'l1' }, dark: { dim: 40, blur: 12, image: 'd1' } } } });
    await rendered();
    await switchTo(true);
    expect(shown()).toEqual([true, false, '/v1/conversation/background?scheme=light&v=l1', '70%']);

    // Removing dark's leaves light's.
    source.emit('settings', { settings: { background: { light: { dim: 70, blur: 30, image: 'l1' }, dark: { dim: 40, blur: 12, image: null } } } });
    await rendered();
    expect(shown()).toEqual([true, false, '/v1/conversation/background?scheme=light&v=l1', '70%']);
    await switchTo(false);
    expect(shown()[0]).toBe(false);
    page.close();
    expect(changes.size).toBe(0);
  });
});
