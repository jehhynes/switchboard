import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardTicket } from '@switchboard/shared/routes/extensionRoutes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueKey } from '../board.js';
import { menuCard, updateCardMenus } from '../menu.js';
import { watchPage } from '../observer.js';

const FIXTURE = readFileSync(join(import.meta.dirname, 'fixtures', 'card-menu.html'), 'utf8');
const ISSUE = 'https://github.com/github/roadmap/issues/1090';
const card = (group: BoardTicket['group'], snoozed = false): BoardTicket => ({ url: 'https://github.com/GitHub/roadmap/issues/1090', playbook: 'dev:review', group, snoozed, mark: null, stripe: null, links: [], workItemId: null });

describe('updateCardMenus in the page\'s pass', () => {
  let watch: { stop(): void } | null = null;
  let opened: string[];

  beforeEach(() => {
    document.body.innerHTML = FIXTURE;
    opened = [];
  });

  afterEach(() => {
    watch?.stop();
    watch = null;
    document.body.innerHTML = '';
  });

  const list = () => document.querySelector<HTMLElement>('#__primerPortalRoot__ ul[role="menu"]')!;
  const labels = () => [...list().querySelectorAll(':scope > li')].map((item) => (item.getAttribute('data-component') === 'ActionList.Divider' ? '---' : item.querySelector('[data-component="ActionList.Item.Label"]')?.textContent));
  const item = (label: string) => [...list().querySelectorAll<HTMLElement>('.switchboard-menu-item')].find((element) => element.textContent === label)!;

  /** GitHub opening the card's More actions menu in its portal. */
  async function openMenu(): Promise<void> {
    document.body.append(document.querySelector<HTMLTemplateElement>('template#menu')!.content.cloneNode(true));
    await new Promise((done) => setTimeout(done, 0));
  }

  function start(found: BoardTicket | undefined) {
    watch = watchPage(document, { immediate: [() => updateCardMenus(document, (url) => (issueKey(url) === 'github/roadmap#1090' ? found : undefined), (uri) => opened.push(uri))] });
  }

  it('finds the card whose More actions button opened the menu, and none for another menu', async () => {
    await openMenu();

    expect(menuCard(document, list())).toBe(document.querySelector('[data-board-card-id]'));
    list().setAttribute('aria-labelledby', 'another-tooltip');
    expect(menuCard(document, list())).toBeNull();
  });

  it('adds Open in Switchboard after a divider at the bottom, styled as GitHub\'s items', async () => {
    start(card('blocked'));
    await openMenu();

    expect(labels()).toEqual(['Open in new tab', 'Copy link', 'Copy link in project', '---', 'Move to top', 'Move to bottom', 'Move to column', '---', 'Archive', 'Remove from project', '---', 'Open in Switchboard']);

    const open = item('Open in Switchboard');
    const copy = list().querySelector('li[role="menuitem"]')!;

    expect(open.className).toBe(`${copy.className} switchboard-menu-item`);
    expect([open.getAttribute('role'), open.getAttribute('tabindex'), open.getAttribute('aria-label')]).toEqual(['menuitem', '-1', 'Open in Switchboard']);
    expect(open.querySelectorAll('[id]')).toHaveLength(0);
    expect(open.hasAttribute('aria-keyshortcuts')).toBe(false);

    const svg = open.querySelector('[data-component="ActionList.LeadingVisual"] svg');

    expect([svg?.namespaceURI, svg?.getAttribute('viewBox'), svg?.getAttribute('class'), svg?.childElementCount, svg?.querySelector('path')?.getAttribute('d')?.slice(0, 18)]).toEqual([
      'http://www.w3.org/2000/svg',
      '0 0 16 16',
      'octicon',
      1,
      'M15.434 1.72887L12',
    ]);
  });

  it('offers only Open in Switchboard on a snoozed or Done card, and nothing on a card the server does not list', async () => {
    for (const found of [card('unstarted', true), card('done')]) {
      watch?.stop();
      document.body.innerHTML = FIXTURE;
      start(found);
      await openMenu();
      expect(labels().slice(-3)).toEqual(['Remove from project', '---', 'Open in Switchboard']);
    }

    watch!.stop();
    document.body.innerHTML = FIXTURE;
    start(undefined);
    await openMenu();
    expect(list().querySelector('.switchboard-menu-item')).toBeNull();
    expect(labels().at(-1)).toBe('Remove from project');
  });

  it('adds its items once while GitHub keeps changing the page, and keeps them as the card changes state', async () => {
    let found = card('blocked');

    watch = watchPage(document, { immediate: [() => updateCardMenus(document, () => found, (uri) => opened.push(uri))] });
    await openMenu();

    const before = [...list().children];

    found = card('blocked', true);
    document.body.append(document.createElement('div'));
    await new Promise((done) => setTimeout(done, 0));

    expect([...list().children]).toEqual(before);
  });

  it('removes its items when a failed read drops the card while its menu is open', async () => {
    let found: BoardTicket | undefined = card('blocked');

    watch = watchPage(document, { immediate: [() => updateCardMenus(document, () => found, (uri) => opened.push(uri))] });
    await openMenu();
    expect(labels().slice(-2)).toEqual(['---', 'Open in Switchboard']);

    found = undefined;
    // A new cards read changes the card's pill.
    document.querySelector('[data-board-card-id]')!.append(document.createElement('span'));
    await new Promise((done) => setTimeout(done, 0));
    expect(labels().at(-1)).toBe('Remove from project');
    expect(list().querySelectorAll('.switchboard-menu-item, .switchboard-menu-item-divider')).toHaveLength(0);
  });

  it('closes GitHub\'s menu with Escape and opens the work item, keeping the click from GitHub', async () => {
    const keys: string[] = [];
    const reachedGitHub = vi.fn();

    start(card('blocked'));
    await openMenu();
    list().addEventListener('keydown', (event) => keys.push(event.key));
    document.body.addEventListener('click', reachedGitHub);

    item('Open in Switchboard').click();
    expect(opened).toEqual([ISSUE]);
    expect(keys).toEqual(['Escape']);
    expect(reachedGitHub).not.toHaveBeenCalled();
  });

  it('opens the card the menu belongs to at the click, when GitHub reuses the menu for another listed card', async () => {
    watch = watchPage(document, { immediate: [() => updateCardMenus(document, () => card('blocked'), (uri) => opened.push(uri))] });
    await openMenu();

    document.querySelector<HTMLAnchorElement>('[data-board-card-id] a[href$="/issues/1090"]')!.href = 'https://github.com/github/roadmap/issues/9999';
    document.body.append(document.createElement('div'));
    await new Promise((done) => setTimeout(done, 0));
    item('Open in Switchboard').click();
    expect(opened).toEqual(['https://github.com/github/roadmap/issues/9999']);
  });

  it('runs the item on Enter or Space, and ignores other keys', async () => {
    start(card('progress'));
    await openMenu();

    const open = item('Open in Switchboard');

    open.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(opened).toEqual([]);

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });

    open.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(opened).toEqual([ISSUE]);

    open.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(opened).toEqual([ISSUE, ISSUE]);
  });
});

describe('updateCardMenus in a project table', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('adds Open in Switchboard to a table row\'s Row actions menu', async () => {
    const opened: string[] = [];

    document.body.innerHTML = readFileSync(join(import.meta.dirname, 'fixtures', 'row-menu.html'), 'utf8');

    const watch = watchPage(document, { immediate: [() => updateCardMenus(document, (url) => (issueKey(url) === 'github/roadmap#1090' ? card('blocked') : undefined), (uri) => opened.push(uri))] });

    document.body.append(document.querySelector<HTMLTemplateElement>('template#menu')!.content.cloneNode(true));
    await new Promise((done) => setTimeout(done, 0));

    const list = document.querySelector('#__primerPortalRoot__ ul[role="menu"]')!;
    const labels = [...list.querySelectorAll(':scope > li')].map((item) => (item.getAttribute('data-component') === 'ActionList.Divider' ? '---' : item.querySelector('[data-component="ActionList.Item.Label"]')?.textContent));

    expect(menuCard(document, list)).toBe(document.querySelector('[role="row"]'));
    expect(labels).toEqual(['Archive', 'Remove from project', '---', 'Move item', '---', 'Open in Switchboard']);

    list.querySelector<HTMLElement>('.switchboard-menu-item')!.click();
    expect(opened).toEqual([ISSUE]);
    watch.stop();
  });
});
