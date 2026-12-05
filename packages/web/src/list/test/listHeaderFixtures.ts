import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { startPage } from '../../main.js';
import { bareKey, filterGroups, FOLDER_CHECK_MS, isKey, OTHER_MODEL, rangeSince, renderListHeader, renderMoreMenu, RUN_AS_KEY, SEARCH_DELAY_MS } from '../listHeader.js';
import { html } from '../../test/html.js';
import type { SearchView } from '../listHeader.js';
import type { PageGroup, PageHeader, PageNotice, PageRow, SourceGroup } from '@switchboard/protocol';
import { drawAtOnce } from '../../test/drawAtOnce.js';
import { GITHUB_ICON, PROVIDERS, serverAnswer, ZOHO_ICON } from '../../test/pageFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';

export class FakeSource {
  static last: FakeSource | null = null;
  readonly listeners = new Map<string, Array<(event: { data: string }) => void>>();

  constructor(readonly url: string) {
    FakeSource.last = this;
  }

  addEventListener(type: string, listener: (event: { data: string }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  emit(type: string, data: unknown): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ data: JSON.stringify({ type, ...(data as object) }) });
    }
  }

  close(): void {}
}

export const listRow = (workItemId: number, patch: Partial<PageRow> = {}): PageRow => ({ workItemId, ticketId: null, title: `Item ${workItemId}`, priority: null, time: null, ticket: `gh ${workItemId}`, sourceKind: 'github', url: '', playbook: 'dev:build', links: [], returned: 0, comment: null, mark: null, details: [], stripe: null, dim: false, actions: [], main: null, search: '', opens: [], band: null, history: null, ...patch });
export const listGroup = (key: string, rows: PageRow[], patch: Partial<PageGroup> = {}): PageGroup => ({ key, title: key, glyph: '\u{ea70}', empty: null, rows, ...patch });
export const github: SourceGroup = { kind: 'github', icon: GITHUB_ICON, enabled: true, title: 'gh: on\nClick to stop polling gh', sources: [{ name: 'gh', enabled: true }] };
export const zoho: SourceGroup = { kind: 'zoho', label: 'Zoho Desk', icon: ZOHO_ICON, enabled: true, title: 'desk: on\nhelp: off\nClick to choose', sources: [{ name: 'desk', enabled: true }, { name: 'help', enabled: false }] };
export const header = (patch: Partial<PageHeader> = {}): PageHeader => ({ notices: [], sources: [github, zoho], repoRoots: ['D:/w1'], schedules: [], providers: PROVIDERS, ...patch });
export const notice = (id: string, patch: Partial<PageNotice> = {}): PageNotice => ({ id, class: 'action', text: `Notice ${id}`, at: 10_000 - 8 * 60_000, dismissible: false, ...patch });
export const orphans = notice('orphans:1', { text: '1 held session without a work item.', dismissible: true, action: { kind: 'held', label: 'Review' } });
export const closed = (): SearchView => ({ open: false, query: '', filter: '', range: 0, older: [], more: false, pending: false, error: null });

  export let posts: Array<{ url: string; body: Record<string, unknown> }>;
  export let answers: Record<string, { status: number; body: unknown; wait?: Promise<void> }>;
  export let root: HTMLElement;

  beforeEach(() => {
    posts = [];
    // The server's answers to the list header's commands once done.
    answers = Object.fromEntries(['/page-source', '/page-poll', '/page-notice-dismiss'].map((name) => [name, { status: 200, body: { done: true } }]));
    root = document.createElement('div');
    document.body.replaceChildren(root);
    localStorage.clear();
    history.replaceState(null, '', '#');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  export let reloads = 0;
  export const start = (local?: boolean) => {
    const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
      posts.push({ url, body: init?.body === undefined ? {} : (JSON.parse(init.body) as Record<string, unknown>) });

      const name = Object.keys(answers).find((one) => url.endsWith(one));
      const answer = name === undefined ? { status: 200, body: serverAnswer(url, init) } : answers[name]!;

      await answer.wait;

      return { status: answer.status, ok: answer.status === 200, json: async () => answer.body, text: async () => '' } as unknown as Response;
    });
    const page = startPage(root, { linkKinds: LINK_KINDS, fetch: fetch as unknown as typeof globalThis.fetch, EventSource: FakeSource as unknown as typeof EventSource, frame: drawAtOnce, now: () => 10_000, reload: () => void reloads++, ...(local === undefined ? {} : { local }) });

    return { page, source: FakeSource.last! };
  };
  export const flush = () => new Promise((resolve) => setImmediate(resolve));
  export const click = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  /** The orphans notice's Review, from the bell. */
  export const review = () => {
    click('.notice-bell');
    click('[data-action="list-notice-action"][data-kind="held"]');
  };
  export const hello = (source: FakeSource, patch: Record<string, unknown> = {}) => source.emit('hello', { key: 'pk', groups: [listGroup('progress', [listRow(1)])], header: header(), scope: null, ...patch });

export const menuRows = () => [...root.querySelectorAll('.more-menu > li')].map((li) => (li.classList.contains('menu-separator') ? '-' : li.textContent));
