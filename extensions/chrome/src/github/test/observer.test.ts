import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardTicket } from '@switchboard/core/group';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueKey, watchBoard } from '../board.js';
import { pageStorage, watchLayout } from '../layout.js';
import { updateCardMenus } from '../menu.js';
import { PASS_MS, watchPage } from '../observer.js';
import { boardTicketsByIssue, watchPills } from '../pills.js';
import type { SnoozeMenus } from '../snooze.js';

const CARD_MENU = readFileSync(join(import.meta.dirname, 'fixtures', 'card-menu.html'), 'utf8');

describe('watchPage', () => {
  const stops: Array<() => void> = [];

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<main></main>';
  });

  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('runs one coalesced pass for a burst of mutations, with the immediate steps in each callback before it', async () => {
    const immediate = vi.fn();
    const first = vi.fn(), second = vi.fn();
    stops.push(watchPage(document, { immediate: [immediate], coalesced: [first, second] }).stop);
    const main = document.querySelector('main')!;

    for (let i = 0; i < 5; i++) {
      main.append(document.createElement('div'));
      main.firstElementChild!.remove();
      await vi.advanceTimersByTimeAsync(PASS_MS / 10);
    }

    expect(immediate).toHaveBeenCalledTimes(5);
    expect(first).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(PASS_MS);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    // A later change starts another pass; an attribute change starts none.
    main.setAttribute('data-x', '1');
    await vi.advanceTimersByTimeAsync(PASS_MS);
    expect(first).toHaveBeenCalledTimes(1);
    main.append(document.createElement('div'));
    await vi.advanceTimersByTimeAsync(PASS_MS);
    expect(first).toHaveBeenCalledTimes(2);
  });

  it('drops a pending pass and watches nothing once stopped', async () => {
    const immediate = vi.fn(), pass = vi.fn();
    const watch = watchPage(document, { immediate: [immediate], coalesced: [pass] });

    document.querySelector('main')!.append(document.createElement('div'));
    await vi.advanceTimersByTimeAsync(0);
    watch.stop();
    await vi.advanceTimersByTimeAsync(PASS_MS);
    document.querySelector('main')!.append(document.createElement('div'));
    await vi.advanceTimersByTimeAsync(PASS_MS);

    expect(immediate).toHaveBeenCalledTimes(1);
    expect(pass).not.toHaveBeenCalled();
  });

  it("keeps a board's snoozed cards, pills, card menus and layout with one observer and one read each", async () => {
    const observe = vi.spyOn(MutationObserver.prototype, 'observe');
    const ticket: BoardTicket = { url: 'https://github.com/GitHub/roadmap/issues/1090', playbook: 'dev:review', group: 'blocked', snoozed: false };
    let tickets = new Map<string, BoardTicket>();
    const snoozedRead = vi.fn(async () => [] as string[]);
    const cardsRead = vi.fn(async () => [ticket]);
    const snooze = { choose: vi.fn(), unsnooze: vi.fn(), stop: vi.fn() } as unknown as SnoozeMenus;

    document.body.innerHTML = CARD_MENU;
    const board = watchBoard(document, snoozedRead, () => 0);
    const pills = watchPills(document, cardsRead, () => 0, (result) => (tickets = boardTicketsByIssue(result ?? [])));
    const layout = watchLayout(document, pageStorage(window), () => '/orgs/github/projects/4');
    const page = watchPage(document, {
      immediate: [() => updateCardMenus(document, (url) => tickets.get(issueKey(url) ?? ''), snooze, () => {})],
      coalesced: [board.update, pills.update, layout.update],
    });
    stops.push(page.stop, board.stop, pills.stop, layout.stop);
    await vi.advanceTimersByTimeAsync(0);

    expect(observe).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('[data-board-card-id] .switchboard-pill')).toHaveLength(1);

    // GitHub renders in a burst and opens the card's menu: the menu gets its items before the pass, and the pass reads nothing again.
    document.body.append(document.createElement('div'));
    document.body.append(document.querySelector<HTMLTemplateElement>('template#menu')!.content.cloneNode(true));
    await vi.advanceTimersByTimeAsync(0);
    const items = () => [...document.querySelectorAll('#__primerPortalRoot__ .switchboard-menu-item')].map((item) => item.textContent);
    expect(items()).toEqual(['Open in Switchboard', 'Snooze in Switchboard…']);
    await vi.advanceTimersByTimeAsync(PASS_MS);

    expect(items()).toEqual(['Open in Switchboard', 'Snooze in Switchboard…']);
    expect(document.querySelectorAll('[data-board-card-id] .switchboard-pill')).toHaveLength(1);
    expect(snoozedRead).toHaveBeenCalledTimes(1);
    expect(cardsRead).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
  });
});
