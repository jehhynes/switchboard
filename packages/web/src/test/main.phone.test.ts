import { afterEach, onTestFinished, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { timeline } from '../conversation/timelineModel.js';
import { collapsedGroups } from '../list/listState.js';
import { startPage } from '../main.js';
import { BACKOFF_MS, JITTER } from '../connection/connection.js';
import { rendered } from './rendered.js';
import { reply, session, scope, listRow, listGroup, resizeTo, FakeSource, serverAnswer } from './pageFixtures.js';
import { FakeRecognition } from './fakeRecognition.js';
import { LINK_KINDS } from './linkKinds.js';

describe('the page', () => {
  let posts: Array<{ url: string; body: Record<string, unknown> }>;
  let root: HTMLElement;

  beforeEach(() => {
    posts = [];
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#w=1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const start = () => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      return { status: 200, ok: true, json: async () => serverAnswer(url, init), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });

    return { page, source: FakeSource.last! };
  };
  const flush = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await rendered();
  };


  it("opens its stream again after a server restart and offers a paired device's new build without ever reloading by itself", async () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    history.replaceState(null, '', '#');

    const width = window.innerWidth;
    const reload = vi.fn();
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      return { status: 200, ok: true, json: async () => (url === '/page/ping' ? { build: 'b2', signedIn: true } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });

    window.innerWidth = 375;

    const paired = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000, local: false, build: 'b1', reload });
    const phone = FakeSource.last!;
    const hello = async (key: string) => {
      FakeSource.last!.emit('hello', { key, groups: [listGroup('progress', [listRow(1)])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
      await rendered();
    };

    await hello('pk');
    // The server restarts onto build b2: the page's stream fails until the new server answers.
    phone.emit('error', {});
    await rendered();
    expect(phone.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0]! * (1 + JITTER));
    await rendered();
    // The page opens its stream again itself, after asking the server's build.
    expect(FakeSource.last).not.toBe(phone);
    await hello('pk2');
    await vi.advanceTimersByTimeAsync(6_000);
    await rendered();
    // No reload for the new build: the page offers one.
    expect(reload).not.toHaveBeenCalled();
    expect(root.querySelector('.conn-update')?.textContent).toBe('Update readyReload to use the new version of Switchboard.Reload');
    expect(root.querySelector('.conn-update .codicon-sync')?.getAttribute('aria-hidden')).toBe('true');
    root.querySelector<HTMLElement>('[data-action="conn-reload"]')!.click();
    await rendered();
    expect(reload).toHaveBeenCalledTimes(1);
    window.innerWidth = width;
    paired.close();
  });

  it("draws the phone's layout on a phone on its side, wider than 768 px, and the tablet's on an iPad (isPhone)", async () => {
    history.replaceState(null, '', '#');

    const width = window.innerWidth;
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];
    let t = 0;
    const swipe = async (target: Element): Promise<void> => {
      // Fake timers fake performance too, so its clock is mocked after them.
      vi.useFakeTimers();
      vi.spyOn(performance, 'now').mockImplementation(() => t);
      for (const [type, x] of [['touchstart', 150], ['touchmove', 165], ['touchmove', 330]] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true });

        Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: 200 }] });
        t += 16;
        target.dispatchEvent(event);
        await rendered();
      }

      target.dispatchEvent(Object.defineProperty(new Event('touchend', { bubbles: true }), 'touches', { value: [] }));
      await rendered();
      vi.advanceTimersByTime(400);
      await rendered();
      vi.useRealTimers();
    };

    onTestFinished(() => {
      window.innerWidth = width;
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });
    // An iPhone 14 on its side: 844 px wide, its screen 390 by 844.
    vi.stubGlobal('screen', { width: 390, height: 844 });
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    window.innerWidth = 844;

    const phone = start();

    phone.source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(true);
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    await flush();
    phone.source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    // Separate views, no drawer, and the conversation a history entry of its own, as in portrait.
    expect(root.classList.contains('listing')).toBe(false);
    expect(root.classList.contains('drawers')).toBe(false);
    expect(history.state).toEqual({ switchboardConversation: true });
    // Back leaves the work item, so dictation for it stops.
    root.querySelector<HTMLElement>('.composer-mic button.mic')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    await flush();
    expect(root.classList.contains('listing')).toBe(true);
    expect(FakeRecognition.last!.aborted).toBe(true);
    // A swipe right over the conversation goes back too.
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(true);
    phone.page.close();
    expect(document.documentElement.classList.contains('phone')).toBe(false);

    // An iPad Air on its side, 1180 px wide, gets the pinned list beside the conversation, and a swipe stays.
    vi.stubGlobal('screen', { width: 820, height: 1180 });
    window.innerWidth = 1180;
    history.replaceState(null, '', '#');
    root = document.createElement('div');
    document.body.replaceChildren(root);

    const tablet = start();

    tablet.source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    await flush();
    tablet.source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('drawers')).toBe(false);
    expect(root.querySelector('.list-pin')).not.toBeNull();
    expect(history.state).not.toEqual({ switchboardConversation: true });
    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(false);

    // Turned to portrait, 820 px wide, it keeps the tablet's layout; a window narrowed under 768 px gets the phone's.
    resizeTo(820);
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(false);
    resizeTo(700);
    await rendered();
    expect(document.documentElement.classList.contains('phone')).toBe(true);
    expect(root.classList.contains('drawers')).toBe(false);
    tablet.page.close();
  });

  it("leaves the document's scroll on Back to the page, not the browser's history (mechanics.md M177)", () => {
    history.scrollRestoration = 'auto';
    start();
    expect(history.scrollRestoration).toBe('manual');
  });

  it('goes back to the list on a phone with a swipe right over the conversation, as Back does, but not over a menu or from a wider page', async () => {
    history.replaceState(null, '', '#');
    vi.useFakeTimers();

    const { page, source } = start();
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];
    const main = root.querySelector<HTMLElement>('.main')!;
    let t = 0;
    const swipe = async (target: Element): Promise<void> => {
      for (const [type, x] of [['touchstart', 150], ['touchmove', 165], ['touchmove', 330]] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true });

        Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: 400 }] });
        t += 16;
        target.dispatchEvent(event);
        await rendered();
      }

      target.dispatchEvent(Object.defineProperty(new Event('touchend', { bubbles: true }), 'touches', { value: [] }));
      await rendered();
      vi.advanceTimersByTime(400);
      await rendered();
    };

    vi.spyOn(performance, 'now').mockImplementation(() => t);
    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);

    // With the header's dropdown open the swipe is the menu's, and the conversation stays.
    act(() => root.querySelector<HTMLElement>('.header .picker')!.click());
    await rendered();
    expect(root.querySelector('.menu, [role="menu"]')).not.toBeNull();
    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(false);
    act(() => root.querySelector<HTMLElement>('.header .picker')!.click());
    await rendered();
    expect(root.querySelector('.menu, [role="menu"]')).toBeNull();

    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(true);
    expect(root.classList.contains('swiping')).toBe(false);
    expect(main.style.transform).toBe('');
    expect(document.activeElement).toBe(root.querySelector('[data-work-item="1"]'));

    // From tablet width the list is beside the conversation, and a swipe does nothing.
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    resizeTo(1024);
    await rendered();
    await swipe(root.querySelector('#panel .timeline')!);
    expect(root.classList.contains('listing')).toBe(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
    page.close();
  });

  it('leaves an iOS edge swipe to browser history before and after the conversation marker is cleared', async () => {
    history.replaceState(null, '', '#');
    const userAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');

    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1' });
    onTestFinished(() => {
      if (userAgent === undefined) {
        Reflect.deleteProperty(navigator, 'userAgent');
      } else {
        Object.defineProperty(navigator, 'userAgent', userAgent);
      }
    });

    const { page, source } = start();
    const groups = [listGroup('progress', [listRow(1)])];

    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
    await rendered();
    expect(history.state).toEqual({ switchboardConversation: true });

    const target = root.querySelector<HTMLElement>('#panel .timeline')!;

    const drag = async (): Promise<void> => {
      for (const [type, x] of [['touchstart', 5], ['touchmove', 25], ['touchmove', 190]] as const) {
        const event = new Event(type, { bubbles: true, cancelable: true });

        Object.defineProperty(event, 'touches', { value: [{ clientX: x, clientY: 400 }] });
        target.dispatchEvent(event);
        await rendered();
        expect(event.defaultPrevented).toBe(false);
        expect(root.classList.contains('swiping')).toBe(false);
      }
    };

    await drag();
    history.replaceState(null, '', '#w=1');
    await drag();
    history.replaceState({ switchboardConversation: true }, '', '#w=1');

    expect(root.querySelector<HTMLElement>('.main')!.style.transform).toBe('');
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

    history.back();
    await popped;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    const returned = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

    history.forward();
    await returned;
    await rendered();
    page.close();
  });

it("makes a phone's conversation a history entry, which the browser's back leaves as Back does and its forward opens again", async () => {
    history.replaceState(null, '', '#');

    const { page, source } = start();
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];
    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    const entries = history.length;

    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(history.length).toBe(entries + 1);
    expect(location.hash).toBe('#w=1');

    // Back, as Android's back button gives it: the list, on the selected row, and the list's entry is the list's address, so a reload shows it.
    let pop = popped();

    history.back();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(document.activeElement).toBe(root.querySelector('[data-work-item="1"]'));
    expect(location.hash).toBe('#list');
    // Forward opens the conversation again.
    pop = popped();
    history.forward();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);

    // The Back button takes the entry with it, so the browser's back from the list leaves the page as before.
    pop = popped();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();
    expect(location.hash).toBe('#list');

    // Another work item opened while the conversation shows replaces the entry rather than adding one.
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    source.emit('hello', { key: 'pk', groups, scope: { ...scope, workItemId: 2, workItem: { ...scope.workItem!, workItemId: 2, title: 'Item 2' } }, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    const after = history.length;

    root.querySelector<HTMLElement>('#list .row[data-work-item="1"]')!.click();
    await rendered();
    expect(history.length).toBe(after);
    expect(location.hash).toBe('#w=1');

    // A row opened before Back's own step back lands keeps an entry of its own.
    pop = popped();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    expect(history.state).toEqual({ switchboardConversation: true });
    expect(location.hash).toBe('#w=2');
    page.close();
  });

it('steps back through history once for Back, select and Back in quick succession, and drops a refused row\'s entry, and keeps a reloaded conversation\'s entry', async () => {
    // The entries a phone's page made before the reload: the list's, and the conversation's over it.
    history.replaceState(null, '', '#list');
    history.pushState({ switchboardConversation: true }, '', '#w=1');

    const entries = history.length;

    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      const refused = refuse && url.endsWith('/select');

      return { status: refused ? 404 : 200, ok: true, json: async () => (refused ? { error: 'That work item is gone.' } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });
    let refuse = false;
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });
    const source = FakeSource.last!;
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];

    // A reload keeps the conversation's entry over the list's, adding none, so Back steps back to the list's.
    expect(history.state).toEqual({ switchboardConversation: true });
    expect(history.length).toBe(entries);
    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const back = vi.spyOn(history, 'back');
    const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
    let pop = popped();

    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    expect(back).toHaveBeenCalledOnce();
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(location.hash).toBe('#list');
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    expect(history.state).toEqual({ switchboardConversation: true });

    pop = popped();

    // In one task, before Back's step back lands.
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    root.querySelector<HTMLElement>('.header > button.back-toggle')!.click();
    await rendered();
    expect(back).toHaveBeenCalledTimes(2);
    await pop;
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();

    // A refused first open from the list shows why in its place; Back to the list takes its entry back with it.
    source.emit('hello', { key: 'pk2', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    refuse = true;
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    expect(history.state).toEqual({ switchboardConversation: true });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(root.querySelector('#panel .opening-why')?.textContent).toBe('That work item is gone.');
    pop = popped();
    root.querySelector<HTMLElement>('[data-action="open-back"]')!.click();
    await rendered();
    await pop;
    await rendered();
    expect(back).toHaveBeenCalledTimes(3);
    expect(root.classList.contains('listing')).toBe(true);
    expect(history.state).toBeNull();
    back.mockRestore();
    page.close();
  });

it("stops dictation through Back's path when a phone's conversation is left by a swipe or the browser's back", async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 375;
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    onTestFinished(() => void vi.unstubAllGlobals());

    const groups = [listGroup('progress', [listRow(1)])];
    const { page, source } = start();
    const open = async (): Promise<void> => {
      root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
      await rendered();
      await flush();
      source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [reply('r1', 1)], more: false, state: null, artifacts: [] });
      await rendered();
      root.querySelector<HTMLElement>('.composer-mic button.mic')!.click();
      await rendered();
      FakeRecognition.last!.listen();
    };
    const swipe = async (): Promise<void> => {
      const target = root.querySelector('#panel .timeline')!;

      for (const [type, x] of [['touchstart', 150], ['touchmove', 165], ['touchmove', 330]] as const) {
        target.dispatchEvent(Object.defineProperty(new Event(type, { bubbles: true, cancelable: true }), 'touches', { value: [{ clientX: x, clientY: 400 }] }));
        await rendered();
      }

      // The swipe goes Back's path, whose step back through history lands as a popstate after the conversation slides away.
      const landed = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      target.dispatchEvent(Object.defineProperty(new Event('touchend', { bubbles: true }), 'touches', { value: [] }));
      await rendered();
      await landed;
      await rendered();
      await vi.waitFor(() => expect(root.classList.contains('listing')).toBe(true), { timeout: 4_000 });
    };

    source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    await open();
    await swipe();
    expect(root.classList.contains('listing')).toBe(true);
    expect(FakeRecognition.last!.aborted).toBe(true);

    // The browser's back, as Android's back button gives it.
    await open();

    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

    history.back();
    await popped;
    await rendered();
    await vi.waitFor(() => expect(root.classList.contains('listing')).toBe(true));
    expect(FakeRecognition.last!.aborted).toBe(true);
    expect(FakeRecognition.made.filter((one) => one.aborted)).toHaveLength(FakeRecognition.made.length);
    page.close();
  });

  it('adds no history entry from tablet width, where the list stays beside the conversation', async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 1024;

    const { page, source } = start();
    const entries = history.length;

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    expect(history.length).toBe(entries);
    expect(location.hash).toBe('#w=1');
    page.close();
  });

  it("shows a refused open in the work item's place under its own title, with Try again and Back to the list", async () => {
    history.replaceState(null, '', '#');

    // Each select is refused when the test lets it answer.
    let answerSelect = (): void => {};
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      if (url.endsWith('/select')) {
        await new Promise<void>((resolve) => (answerSelect = resolve));
      }

      return { status: url.endsWith('/select') ? 404 : 200, ok: !url.endsWith('/select'), json: async () => (url.endsWith('/select') ? { error: 'That work item is gone.' } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });

    FakeSource.last!.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1), listRow(2)])], scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(false);
    // At once: its title and a placeholder.
    expect(root.querySelector('#head .opening-title')?.textContent).toBe('Item 1');
    expect(root.querySelector('#panel .opening-note')?.textContent).toContain('Opening…');
    answerSelect();
    await flush();
    await flush();
    expect(root.classList.contains('listing')).toBe(false);
    expect(root.querySelector('#head .opening-title')?.textContent).toBe('Item 1');
    expect(root.querySelector('#panel .opening-failed h3')?.textContent).toBe("This work item did not open");
    expect(root.querySelector('#panel .opening-why')?.textContent).toBe('That work item is gone.');
    expect(location.hash).toBe('#w=1');

    const selects = () => fetch.mock.calls.filter(([url]) => String(url).endsWith('/select')).length;

    // Not asked again until Try again.
    expect(selects()).toBe(1);
    root.querySelector<HTMLElement>('[data-action="open-retry"]')!.click();
    await rendered();
    expect(selects()).toBe(2);
    expect(root.querySelector('#panel .opening-note')).not.toBeNull();
    answerSelect();
    await flush();
    await flush();
    const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

    root.querySelector<HTMLElement>('[data-action="open-back"]')!.click();
    await rendered();
    expect(root.classList.contains('listing')).toBe(true);
    // Back's step back through history lands on the list's entry, whose address is the phone's list.
    await popped;
    await rendered();
    expect(location.hash).toBe('#list');
    // The next select hides it.
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    expect(root.querySelector('#head .opening-title')?.textContent).toBe('Item 2');
    page.close();
  });

  it('keeps every column in its place while another work item opens and after its open fails, with a placeholder strip and the composer kept hidden', async () => {
    history.replaceState(null, '', '#');
    window.innerWidth = 1440;

    let refuse = false;
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      const refused = refuse && url.endsWith('/select');

      return { status: refused ? 404 : 200, ok: !refused, json: async () => (refused ? { error: 'That work item is gone.' } : serverAnswer(url, init)), text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, now: () => 10_000 });
    const source = FakeSource.last!;
    const groups = [listGroup('progress', [listRow(1), listRow(2)])];
    const composer = root.querySelector<HTMLElement>('#composer')!;
    const labels = (selector: string) => [...root.querySelectorAll(selector)].map((one) => one.textContent);
    const scope2 = { ...scope, workItemId: 2, scopeGen: 4, title: 'Item 2', workItem: { ...scope.workItem!, workItemId: 2, title: 'Item 2' } };

    source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(composer.hidden).toBe(false);
    root.querySelector<HTMLElement>('#detail .panel-max')!.click();
    await rendered();
    expect(root.classList.contains('maximized')).toBe(true);
    root.querySelector<HTMLElement>('[data-work-item="2"]')!.click();
    await rendered();
    // The maximized column restores, so the placeholder shows.
    expect(root.classList.contains('maximized')).toBe(false);
    // At once: the column stays, its strip History and Console dimmed over a loading note, and the composer keeps its place, hidden by page.css.
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.classList.contains('item-opening')).toBe(true);
    expect(labels('#detail .detail-head .opening-tabs .tab')).toEqual(['Changes', 'Console']);
    expect(root.querySelector('#detail .detail-head .opening-tabs')?.getAttribute('aria-hidden')).toBe('true');
    expect(root.querySelector('#detail .detail-body .opening-side')?.textContent).toContain('Loading…');
    expect(root.querySelector('#head .opening-tabs')).toBeNull();
    expect(root.querySelector('#panel .opening-note')).not.toBeNull();
    expect(composer.hidden).toBe(false);
    // Its hello: the work item's own strip and status in the same column.
    source.emit('hello', { key: 'pk', groups, scope: scope2, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(root.classList.contains('item-opening')).toBe(false);
    expect(root.querySelector('#detail .opening-tabs')).toBeNull();
    expect(root.querySelector('#detail .detail-head .changes-tab')).not.toBeNull();
    expect(root.querySelector('#detail .detail-body .opening-side')).toBeNull();

    // Where the tabs fold into the conversation's, the placeholder strip is under its head; a refused open keeps it, and the column comes back
    // with no loading note when the page widens.
    resizeTo(1000);
    await rendered();
    refuse = true;
    act(() => root.querySelector<HTMLElement>('[data-action="actions"]')!.click());
    await rendered();
    act(() => root.querySelector<HTMLElement>('.actions-menu [data-action="row-history"]')!.click());
    await rendered();
    expect(root.querySelector('#head [data-tab="history"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.classList.contains('off-conversation')).toBe(true);
    root.querySelector<HTMLElement>('[data-work-item="1"]')!.click();
    await rendered();
    // It opens on the Chat tab, so the composer keeps its place meanwhile.
    expect(root.classList.contains('off-conversation')).toBe(false);
    expect(labels('#head .opening-tabs .tab')).toEqual(['Chat', 'Changes', 'Console']);
    await flush();
    await flush();
    expect(root.querySelector('#panel .opening-failed')).not.toBeNull();
    expect(root.classList.contains('wide')).toBe(false);
    expect(labels('#head .opening-tabs .tab')).toEqual(['Chat', 'Changes', 'Console']);
    resizeTo(1440);
    await rendered();
    expect(root.classList.contains('wide')).toBe(true);
    expect(labels('#detail .detail-head .opening-tabs .tab')).toEqual(['Changes', 'Console']);
    expect(root.querySelector('#detail .detail-body')?.textContent).toBe('');
    expect(root.querySelector('#head .opening-tabs')).toBeNull();
    page.close();
  });

  it('opens and collapses a group from its header, keeping the focus on the header', async () => {
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)]), listGroup('done', [listRow(5)])], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const done = root.querySelector<HTMLElement>('[data-group="done"] .group-head')!;

    expect(root.querySelector('[data-work-item="5"]')).toBeNull();
    done.focus();
    await rendered();
    done.click();
    await rendered();
    expect(root.querySelector('[data-work-item="5"]')).not.toBeNull();
    expect(done.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(done);
    root.querySelector<HTMLElement>('[data-group="progress"] .group-head')!.click();
    await rendered();
    // The selected row stays in its collapsed group.
    expect([...root.querySelectorAll('[data-group="progress"] .row')].map((row) => row.getAttribute('data-work-item'))).toEqual(['1']);
    done.click();
    await rendered();
    expect(root.querySelector('[data-work-item="5"]')).toBeNull();
    page.close();
  });

  it("keeps each group's open or closed choice across a reload, and a band's only until then", async () => {
    const groups = [listGroup('progress', [listRow(1)]), listGroup('snoozed', [listRow(4)]), listGroup('done', [listRow(5, { band: 'Today' }), listRow(6, { band: 'Two weeks ago' })])];
    const first = start();

    first.source.emit('hello', { key: 'pk', groups, scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    root.querySelector<HTMLElement>('[data-group="done"] .group-head')!.click();
    await rendered();
    root.querySelector<HTMLElement>('[data-group="progress"] .group-head')!.click();
    await rendered();
    root.querySelector<HTMLElement>('.band-head[data-band="done:Two weeks ago"]')!.click();
    await rendered();
    expect(root.querySelector('[data-work-item="6"]')).not.toBeNull();
    expect(JSON.parse(localStorage.getItem('switchboard.groups')!)).toEqual({ done: true, progress: false });
    first.page.close();

    const second = start();

    second.source.emit('hello', { key: 'pk', groups, scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    await rendered();
    const open = () => [...root.querySelectorAll('.group-head')].map((head) => [head.getAttribute('data-group'), head.getAttribute('aria-expanded')]);

    expect(open()).toEqual([['progress', 'false'], ['snoozed', 'false'], ['done', 'true']]);
    // The band the operator opened starts closed again after the reload.
    expect(root.querySelector('[data-work-item="6"]')).toBeNull();
    expect(root.querySelector('[data-work-item="5"]')).not.toBeNull();
    second.page.close();
    // A kept value that does not read leaves the defaults.
    expect(collapsedGroups('not json')).toEqual(new Set(['done', 'snoozed']));
    expect(collapsedGroups('["done"]')).toEqual(new Set(['done', 'snoozed']));
    expect(collapsedGroups('{"snoozed":true,"review":false,"done":"yes"}')).toEqual(new Set(['done', 'review']));
  });

  it('sends the composer\'s text to the session it shows, with its scope generation and launch, and keeps a draft per work item', async () => {
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    expect(input.disabled).toBe(false);
    // The same short placeholder in every conversation, not its title.
    expect(input.placeholder).toBe('Message…');
    input.value = 'hello there';
    input.dispatchEvent(new Event('input'));
    await rendered();
    expect(JSON.parse(localStorage.getItem('switchboard.drafts')!)).toEqual({ 1: 'hello there' });
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await rendered();
    await flush();

    const sent = posts.find((post) => post.url.endsWith('/send'));

    expect(sent?.body).toMatchObject({ pageKey: 'pk', scopeGen: 3, sessionId: 's', launch: 'L', text: 'hello there' });
    await flush();
    expect(input.value).toBe('');
    expect(localStorage.getItem('switchboard.drafts')).toBe('{}');
    page.close();
  });

  it('disables the composer with the reason for a session it cannot talk to', async () => {
    const { page, source } = start();

    source.emit('hello', { key: 'pk', groups: [], scope, sessions: [session({ conversation: 'read-only', state: 'idle', reason: 'The session is unobserved: sessions.installHooks is off.' })], items: [], more: false, state: null, artifacts: [] });
    await rendered();

    const input = root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')!;

    expect(input.disabled).toBe(true);
    expect(input.placeholder).toBe('The session is unobserved: sessions.installHooks is off.');
    page.close();
  });
});
