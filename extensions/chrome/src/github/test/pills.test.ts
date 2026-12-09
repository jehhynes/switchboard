import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardTicket } from '@switchboard/shared/routes/extensionRoutes';
import { BOARD_TICKETS } from '@switchboard/shared/routes/extensionRoutes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REFRESH_MS } from '../board.js';
import { applyPills, boardTicketsByIssue, readBoardTickets, watchPills } from '../pills.js';
import { watchPage } from '../observer.js';
import { remoteRoutes } from '../../bridge/server.js';
import { atDeadline, hungServer, stalledServer } from '../../test/deadline.js';

const COLUMN = readFileSync(join(import.meta.dirname, 'fixtures', 'column.html'), 'utf8');
const reply = (status: number, body: string) => async () => new Response(body, { status });

const card = (id: string) => document.querySelector<HTMLElement>(`[data-board-card-id="${id}"]`)!;
const pills = () =>
  [...document.querySelectorAll<HTMLElement>('.switchboard-pill')].map((pill) => ({
    card: pill.closest('[data-board-card-id]')?.getAttribute('data-board-card-id'),
    after: pill.previousElementSibling?.id,
    namespace: pill.querySelector('.switchboard-namespace')?.textContent,
    text: pill.textContent,
    group: pill.dataset['switchboardGroup'],
    title: pill.title,
  }));

const needs: BoardTicket = { url: 'https://github.com/GitHub/Roadmap/issues/1035', playbook: 'dev:review-pr', group: 'blocked', snoozed: false, mark: null, stripe: null, links: [], workItemId: null };
const working: BoardTicket = { url: 'https://github.com/github/roadmap/issues/1090', playbook: 'dev:new-dev', group: 'progress', snoozed: false, mark: null, stripe: null, links: [], workItemId: null };

describe('readBoardTickets', () => {
  const body = JSON.stringify({ cards: [needs, { url: 'https://desk.example.test/1', playbook: null, group: 'unstarted', snoozed: true, mark: null, stripe: null, links: [], workItemId: null }] });

  it('reads the cards from the server\'s extension port', async () => {
    const fetchUrl = vi.fn(reply(200, body));

    expect(await readBoardTickets(fetchUrl)).toEqual([needs, { url: 'https://desk.example.test/1', playbook: null, group: 'unstarted', snoozed: true, mark: null, stripe: null, links: [], workItemId: null }]);
    expect(fetchUrl).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:47615/cards', expect.any(AbortSignal));
  });

  it('returns null for a failed request, a 404 or another body, warning of a body its declaration refuses', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await readBoardTickets(async () => Promise.reject(new TypeError('Failed to fetch')))).toBeNull();
    expect(await readBoardTickets(reply(404, '{"error":"not found"}'))).toBeNull();
    expect(await readBoardTickets(reply(200, 'not json'))).toBeNull();
    expect(await readBoardTickets(reply(200, 'null'))).toBeNull();
    expect(await readBoardTickets(reply(200, '{}'))).toBeNull();
    expect(await readBoardTickets(reply(200, '{"cards":[null]}'))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, group: 'toString' }] })))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, playbook: 1 }] })))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, snoozed: 'no' }] })))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, url: 2 }] })))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, mark: 'toString' }] })))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, mark: 'waiting' }] })))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, stripe: 'agent' }] })))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, workItemId: '7' }] })))).toBeNull();
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, workItemId: 1.5 }] })))).toBeNull();
    // A card without one of its fields.
    for (const field of ['mark', 'stripe', 'links', 'workItemId'] as const) {
      const { [field]: _left, ...without } = needs;
      expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [without] })))).toBeNull();
    }
    expect(await readBoardTickets(reply(200, JSON.stringify({ cards: [{ ...needs, links: 'https://github.com/o/r/pull/3' }] })))).toBeNull();
    // Every 200 body but the one that is not JSON.
    expect(warn).toHaveBeenCalledTimes(17);
    expect(warn).toHaveBeenLastCalledWith('Switchboard: /v1/browser/cards answered in another form: cards: [0] links: Expected a list.');
    warn.mockRestore();
  });

  it("returns null at its route's deadline when the server does not answer or stops mid-answer, aborting the fetch", async () => {
    vi.useFakeTimers();

    try {
      const signals: AbortSignal[] = [];

      expect(await atDeadline(readBoardTickets(hungServer(signals)), BOARD_TICKETS.timeoutMs)).toEqual({ before: 'pending', at: null });
      expect(await atDeadline(readBoardTickets(stalledServer(signals)), BOARD_TICKETS.timeoutMs)).toEqual({ before: 'pending', at: null });
      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads a work item's ID, null for a pool ticket (PRD R121), through the page's origin on another device", async () => {
    const cards = [{ ...needs, workItemId: 7 }, { ...working, workItemId: null }];
    const fetchUrl = vi.fn(reply(200, JSON.stringify({ cards })));

    expect(await readBoardTickets(fetchUrl, remoteRoutes('https://pc.tail.ts.net'))).toEqual(cards);
    expect(fetchUrl).toHaveBeenCalledExactlyOnceWith('https://pc.tail.ts.net/v1/browser/cards', expect.any(AbortSignal));
  });

  it('accepts a mark and a stripe, null ones and a card without them', async () => {
    const cards = [{ ...needs, mark: 'question', stripe: 'warning' }, { ...working, mark: null, stripe: null }, needs];

    expect(await readBoardTickets(reply(200, JSON.stringify({ cards })))).toEqual(cards);
  });
});

describe('boardTicketsByIssue', () => {
  it('keys GitHub issue cards by owner/repo#number and leaves out other URLs', () => {
    const map = boardTicketsByIssue([needs, { ...working, url: 'https://github.com/o/r/pull/3' }, { ...working, url: 'https://desk.example.test/1' }]);

    expect([...map.keys()]).toEqual(['github/roadmap#1035']);
  });
});

describe('applyPills in a project table', () => {
  it('puts a pill after the issue number in each matching row\'s title, once, and removes it when the card goes', async () => {
    document.body.innerHTML = readFileSync(join(import.meta.dirname, 'fixtures', 'table.html'), 'utf8');

    const cards = boardTicketsByIssue([needs, working]);
    const rowPills = () =>
      [...document.querySelectorAll<HTMLElement>('[role="rowheader"] .switchboard-pill')].map((pill) => [pill.closest('[role="row"]')!.querySelector('a')!.getAttribute('href'), pill.previousElementSibling?.textContent, pill.textContent]);

    applyPills(document, cards);

    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));

    observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    applyPills(document, cards);
    await Promise.resolve();
    observer.disconnect();
    expect(records).toEqual([]);
    expect(rowPills()).toEqual([['https://github.com/github/roadmap/issues/1035', ' #1035', 'dev:review-pr']]);

    applyPills(document, new Map());
    expect(rowPills()).toEqual([]);
  });
});

describe('applyPills', () => {
  beforeEach(() => {
    document.body.innerHTML = COLUMN;
  });

  it('puts a pill after the issue reference of each matching card, with its group', () => {
    applyPills(document, boardTicketsByIssue([needs, working, { url: 'https://github.com/github/roadmap/issues/1153', playbook: null, group: 'unstarted', snoozed: true, mark: null, stripe: null, links: [], workItemId: null }]));

    expect(pills()).toEqual([
      { card: '88050488', after: 'board-card-header-title-88050488', namespace: 'dev:', text: 'dev:review-pr', group: 'blocked', title: 'Switchboard: Blocked on you. Click to open in Switchboard.' },
      { card: '94970044', after: 'board-card-header-title-94970044', namespace: 'dev:', text: 'dev:new-dev', group: 'progress', title: 'Switchboard: In progress. Click to open in Switchboard.' },
      { card: '126571572', after: 'board-card-header-title-126571572', namespace: '', text: 'Unstarted', group: 'snoozed', title: 'Switchboard: Snoozed. Click to open in Switchboard.' },
    ]);
  });

  it("keeps pill text, namespaces and marks neutral gray on pale light-theme fills", () => {
    document.head.innerHTML = `<style>${readFileSync(join(import.meta.dirname, '..', 'content.css'), 'utf8')}</style>`;
    const ready: BoardTicket = { url: 'https://github.com/github/roadmap/issues/1153', playbook: 'dev:review-pr', group: 'review', mark: 'send', snoozed: false, stripe: 'turn', links: [], workItemId: null };
    applyPills(document, boardTicketsByIssue([{ ...needs, stripe: 'warning' }, working, ready]));

    const colour = (id: string) => getComputedStyle(card(id).querySelector('.switchboard-pill')!).color;

    expect(colour('88050488')).toBe('rgb(61, 68, 77)');
    expect(colour('94970044')).toBe('rgb(61, 68, 77)');
    expect(colour('126571572')).toBe('rgb(61, 68, 77)');

    applyPills(document, boardTicketsByIssue([{ ...needs, mark: 'failed', stripe: 'error' }, { ...ready, stripe: null }]));
    expect(colour('88050488')).toBe('rgb(61, 68, 77)');
    expect(colour('126571572')).toBe('rgb(61, 68, 77)');

    for (const part of document.querySelectorAll('.switchboard-pill, .switchboard-namespace, .switchboard-mark')) {
      expect(getComputedStyle(part).color).toBe('rgb(61, 68, 77)');
    }

    // A server older than the stripe sends none.
    applyPills(document, boardTicketsByIssue([needs]));
    expect(colour('88050488')).toBe('rgb(61, 68, 77)');
    document.head.innerHTML = '';
  });

  it.each([
    ['light', 'light', 'dark', 'rgb(61, 68, 77)'],
    ['dark', 'light', 'dark', 'rgb(255, 255, 255)'],
    ['light', 'dark_dimmed', 'light', 'rgb(255, 255, 255)'],
    ['dark', 'dark', 'light', 'rgb(61, 68, 77)'],
  ])('uses neutral text for the selected theme: %s, day %s, night %s', (mode, day, night, colour) => {
    document.documentElement.dataset['colorMode'] = mode;
    document.documentElement.dataset['lightTheme'] = day;
    document.documentElement.dataset['darkTheme'] = night;
    document.head.innerHTML = `<style>${readFileSync(join(import.meta.dirname, '..', 'content.css'), 'utf8')}</style>`;
    applyPills(document, boardTicketsByIssue([{ ...needs, stripe: 'warning', mark: 'failed' }, working]));

    const parts = document.querySelectorAll('.switchboard-pill, .switchboard-namespace, .switchboard-mark');
    expect(parts.length).toBe(5);
    for (const part of parts) expect(getComputedStyle(part).color).toBe(colour);
    document.head.innerHTML = '';
    delete document.documentElement.dataset['colorMode'];
    delete document.documentElement.dataset['lightTheme'];
    delete document.documentElement.dataset['darkTheme'];
  });

  it('uses native label sizing and muted fills and borders with readable light-theme text', () => {
    document.head.innerHTML = `<style>${readFileSync(join(import.meta.dirname, '..', 'content.css'), 'utf8')}</style>`;
    const rules = [...document.styleSheets[0]!.cssRules] as CSSStyleRule[];
    const luminance = (hex: string) => hex.match(/\w{2}/g)!.map((pair) => {
      const channel = parseInt(pair, 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i]!, 0);

    for (const stripe of ['error', 'warning', 'turn', null] as const) {
      applyPills(document, boardTicketsByIssue([{ ...needs, stripe }]));
      const style = getComputedStyle(card('88050488').querySelector('.switchboard-pill')!);
      expect([style.height, style.boxSizing, style.fontSize, style.lineHeight]).toEqual(['20px', 'border-box', '12px', '1']);
      // jsdom does not resolve theme variables or color-mix; use the stylesheet's fallbacks.
      const rule = rules.find((rule) => rule.selectorText === (stripe === null ? '.switchboard-pill' : `.switchboard-pill[data-switchboard-tone="${stripe}"]`))!;
      const background = rule.style.getPropertyValue('background');
      const hex = /#([a-f0-9]{6})/.exec(background)![1]!;
      expect((luminance(hex) + 0.05) / (luminance('3d444d') + 0.05)).toBeGreaterThanOrEqual(4.5);
      expect(1.05 / (luminance(hex) + 0.05)).toBeLessThan(4.5);
      if (stripe !== null) expect(rule.style.getPropertyValue('border-color')).toMatch(/color-mix\(in srgb, var\(--borderColor-[\w-]+, #[a-f0-9]{6}\) 50%, var\(--borderColor-default, #d1d9e0\)\)/);
    }
    document.head.innerHTML = '';
  });

  it('names the pill by its playbook, group and mark, and what a click does', () => {
    applyPills(document, boardTicketsByIssue([
      { ...needs, playbook: 'dev:develop', mark: 'failed', stripe: 'error' },
      working,
      { url: 'https://github.com/github/roadmap/issues/1153', playbook: null, group: 'unstarted', mark: 'triaging', snoozed: true, stripe: null, links: [], workItemId: null },
    ]));

    expect([...document.querySelectorAll('.switchboard-pill')].map((pill) => pill.getAttribute('aria-label'))).toEqual([
      'dev:develop, Blocked on you, Failed, open in Switchboard',
      'dev:new-dev, In progress, open in Switchboard',
      'Unstarted, Snoozed, Triaging, open in Switchboard',
    ]);
  });

  it('updates a changed pill in place, so a focused pill keeps its focus', () => {
    applyPills(document, boardTicketsByIssue([{ ...needs, mark: 'question', stripe: 'warning' }]));
    const pill = card('88050488').querySelector<HTMLElement>('.switchboard-pill')!;

    pill.focus();
    applyPills(document, boardTicketsByIssue([{ ...needs, mark: 'failed', stripe: 'error' }]));

    expect(card('88050488').querySelector('.switchboard-pill')).toBe(pill);
    expect(document.activeElement).toBe(pill);
    expect(pill.dataset['switchboardTone']).toBe('error');
    expect(pill.querySelector('.switchboard-mark')!.getAttribute('data-switchboard-mark')).toBe('failed');
    expect(pill.getAttribute('aria-label')).toBe('dev:review-pr, Blocked on you, Failed, open in Switchboard');

    // A selection in the label that did not change stays.
    const label = pill.lastChild!;
    const selection = document.getSelection()!;

    selection.setBaseAndExtent(label, 0, label, 3);
    applyPills(document, boardTicketsByIssue([{ ...needs, mark: 'question', stripe: 'warning' }]));
    expect(pill.lastChild).toBe(label);
    expect(selection.toString()).toBe('rev');
    expect(pill.textContent).toBe('\u{eb32}dev:review-pr');

    applyPills(document, boardTicketsByIssue([needs]));
    expect(pill.hasAttribute('data-switchboard-tone')).toBe(false);
    expect(pill.querySelector('.switchboard-mark')).toBeNull();
    expect(pill.lastChild).toBe(label);
    expect(selection.toString()).toBe('rev');
  });

  it('puts the panel row\'s mark before the playbook and names it in the tooltip', () => {
    applyPills(document, boardTicketsByIssue([
      { ...needs, mark: 'question' },
      { ...working, group: 'unstarted', mark: 'queued' },
      { url: 'https://github.com/github/roadmap/issues/1153', playbook: 'dev:sb-plan', group: 'blocked', mark: 'blocked', snoozed: true, stripe: null, links: [], workItemId: null },
    ]));

    const marks = [...document.querySelectorAll('.switchboard-pill')].map((pill) => {
      const mark = pill.firstElementChild!;

      return [mark.tagName, mark.getAttribute('class'), mark.getAttribute('data-switchboard-mark'), mark.getAttribute('aria-hidden'), pill.textContent, (pill as HTMLElement).title];
    });

    expect(marks).toEqual([
      ['SPAN', 'switchboard-mark', 'question', 'true', '\u{eb32}dev:review-pr', 'Switchboard: Blocked on you · Answer a question. Click to open in Switchboard.'],
      ['SPAN', 'switchboard-mark', 'queued', 'true', '\u{ea82}dev:new-dev', 'Switchboard: Unstarted · Queued. Click to open in Switchboard.'],
      ['SPAN', 'switchboard-mark', 'blocked', 'true', '\u{ead1}dev:sb-plan', 'Switchboard: Snoozed · Blocked. Click to open in Switchboard.'],
    ]);
  });

  it('shows no mark for a null mark or a server that sends none', () => {
    applyPills(document, boardTicketsByIssue([{ ...needs, mark: null }, working]));

    expect(document.querySelectorAll('.switchboard-mark')).toHaveLength(0);
    expect(pills().map((pill) => pill.title)).toEqual(['Switchboard: Blocked on you. Click to open in Switchboard.', 'Switchboard: In progress. Click to open in Switchboard.']);
  });

  it('colours a Failed mark with content.css and spins Running and Triaging', () => {
    document.head.innerHTML = `<style>${readFileSync(join(import.meta.dirname, '..', 'content.css'), 'utf8')}</style>`;
    applyPills(document, boardTicketsByIssue([{ ...needs, mark: 'failed' }, { ...working, mark: 'running' }, { url: 'https://github.com/github/roadmap/issues/1153', playbook: null, group: 'unstarted', mark: 'triaging', snoozed: false, stripe: null, links: [], workItemId: null }]));

    const style = (id: string) => getComputedStyle(card(id).querySelector('.switchboard-mark')!);

    expect(style('88050488').color).toBe('rgb(61, 68, 77)');
    expect(style('88050488').animationName).toBe('none');
    expect(style('94970044').animationName).toBe('switchboard-spin');
    expect(style('126571572').animationName).toBe('switchboard-spin');
    document.head.innerHTML = '';
  });

  it('replaces a pill whose mark changed', () => {
    applyPills(document, boardTicketsByIssue([{ ...working, mark: 'setup' }]));
    applyPills(document, boardTicketsByIssue([{ ...working, mark: 'running' }]));

    expect([...document.querySelectorAll('.switchboard-mark')].map((mark) => mark.getAttribute('data-switchboard-mark'))).toEqual(['running']);
  });

  it('matches the title link, not an issue linked in the card fields', () => {
    card('94970044').querySelector('ul[aria-label="Fields"]')!.insertAdjacentHTML('beforeend', '<li><a href="https://github.com/github/roadmap/issues/1035">Parent</a></li>');
    applyPills(document, boardTicketsByIssue([needs]));

    expect(pills().map((pill) => pill.card)).toEqual(['88050488']);
  });

  it('replaces a pill whose card changed and removes pills whose card is gone', () => {
    applyPills(document, boardTicketsByIssue([needs, working]));
    applyPills(document, boardTicketsByIssue([{ ...needs, playbook: 'dev:review-pr-followup', group: 'progress' }]));

    expect(pills()).toEqual([
      { card: '88050488', after: 'board-card-header-title-88050488', namespace: 'dev:', text: 'dev:review-pr-followup', group: 'progress', title: 'Switchboard: In progress. Click to open in Switchboard.' },
    ]);

    applyPills(document, new Map());
    expect(pills()).toEqual([]);
  });

  it('makes no mutation when applied again unchanged', async () => {
    const cards = boardTicketsByIssue([{ ...needs, mark: 'question' }, working]);

    applyPills(document, cards);

    const records: MutationRecord[] = [];
    const observer = new MutationObserver((batch) => records.push(...batch));

    observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    applyPills(document, cards);
    await Promise.resolve();
    observer.disconnect();

    expect(records).toEqual([]);
  });

  it('adds nothing to a card GitHub has emptied out of view', () => {
    card('88050488').replaceChildren();
    applyPills(document, boardTicketsByIssue([needs]));

    expect(pills()).toEqual([]);
  });
});

describe('watchPills', () => {
  let watch: { stop(): void } | null = null;
  let page: { stop(): void } | null = null;
  /** Runs the watcher's update in the page's one pass, as main.ts does. */
  const observed = <T extends { update(): void }>(watcher: T): T => {
    page = watchPage(document, { coalesced: [watcher.update] });
    return watcher;
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    watch?.stop();
    watch = null;
    page?.stop();
    page = null;
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('reads nothing while no board is on the page, then reads, applies and refreshes', async () => {
    let time = 0;
    const read = vi.fn(async (): Promise<BoardTicket[] | null> => [needs]);

    document.body.innerHTML = '<main>repository page</main>';
    watch = observed(watchPills(document, read, () => time));
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(read).not.toHaveBeenCalled();

    document.body.innerHTML = COLUMN;
    await vi.advanceTimersByTimeAsync(60);
    expect(read).toHaveBeenCalledTimes(1);
    expect(pills().map((pill) => pill.card)).toEqual(['88050488']);

    // A card GitHub renders again gets its pill back without another read.
    const fresh = card('88050488').cloneNode(true) as Element;

    fresh.querySelector('.switchboard-pill')!.remove();
    card('88050488').replaceWith(fresh);
    await vi.advanceTimersByTimeAsync(60);
    expect(pills().map((pill) => pill.card)).toEqual(['88050488']);
    expect(read).toHaveBeenCalledTimes(1);

    time = REFRESH_MS;
    read.mockResolvedValueOnce(null);
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(read).toHaveBeenCalledTimes(2);
    expect(pills()).toEqual([]);
  });

  it('reads again when the tab becomes visible and ignores a read that a later read overtook', async () => {
    const replies: ((cards: BoardTicket[]) => void)[] = [];

    document.body.innerHTML = COLUMN;
    watch = observed(watchPills(document, () => new Promise((resolve) => replies.push(resolve)), () => 0));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(replies).toHaveLength(2);

    replies[1]!([working]);
    await vi.advanceTimersByTimeAsync(0);
    replies[0]!([needs]);
    await vi.advanceTimersByTimeAsync(0);

    expect(pills().map((pill) => pill.card)).toEqual(['94970044']);
  });
});
