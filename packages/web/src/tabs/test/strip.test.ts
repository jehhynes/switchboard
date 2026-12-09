import { describe, expect, it } from 'vitest';
import { NOTHING } from '../../test/pageFixtures.js';
import { drawSideSwitch, drawTabs } from './strips.js';
import { artifactUrl } from '../../files/artifactFiles.js';
import { closedArtifacts, openArtifactsSeen, parseArtifactsSeen, unreadArtifacts } from '../../files/artifactState.js';
import type { TabFit } from '../tabs.js';
import type { ArtifactView } from '@switchboard/shared/routes/fileRoutes';
import { html } from '../../test/html.js';
import { frameLink } from '../linkTab.js';
import { changesTab, newChanges } from '../../changes/changes.js';
import { PAGE_ASSETS } from '@switchboard/web';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { stylesheet } from '../../test/css.js';

const artifact = (index: number): ArtifactView => ({ path: `chat/a${index}.md`, owner: 'chat', kind: 'note', title: `Note ${index}`, ext: 'md', type: 'markdown', updatedAt: 1_000 + index });
const eight = [0, 1, 2, 3, 4, 5, 6, 7].map(artifact);
const paths = (markup: string, attribute: string) => [...markup.matchAll(new RegExp(`${attribute}="([^"]+)"`, 'g'))].map((match) => match[1]);
/** Room for `n` tabs of 100 px beside a 50 px More. */
const room = (n: number): TabFit => ({ width: n * 100 + 50, more: 50, plain: 100, closable: 100, measured: {} });
/** The artifact tabs' paths, from each tab's cell. */
const tabPaths = (markup: string) => [...markup.matchAll(/role="presentation" data-action="artifact" data-path="([^"]+)"/g)].map((match) => match[1]);

const css = stylesheet(PAGE_ASSETS['page.css']!.body);

describe('the artifact tabs', () => {
  const state = { ...NOTHING, connected: true, artifacts: eight };
  const parse = (markup: string): Document => new DOMParser().parseFromString(markup, 'text/html');

  it('puts only the chosen tab and its close mark in the tab order, a link tab, an artifact tab or History alike', () => {
    const links = [1, 2].map((n) => ({ url: `https://x/${n}`, label: `Link ${n}`, name: `Link ${n}`, icon: null }));
    const stops = (markup: string) => [...parse(markup).querySelectorAll<HTMLElement>('button:not([tabindex="-1"])')].map((button) => button.getAttribute('aria-label') ?? button.dataset['url'] ?? button.textContent);
    const strip = (side: 'browser' | 'artifacts' | 'history', link?: string, open: string | null = null) => html(drawSideSwitch(side, { ...state, artifacts: eight.slice(0, 2) }, true, { links, history: true, ...(link === undefined ? {} : { link }), openArtifactPath: open, now: 2_000 }, false));

    // The chosen link's tab and close mark, the other link's neither; the artifacts' close marks are out of the order too; History's close mark is in the order with its tab, as the chosen tab's.
    expect(stops(strip('browser', 'https://x/2'))).toEqual(['https://x/2', 'Close Link 2']);
    expect(stops(strip('artifacts', undefined, 'chat/a1.md'))).toEqual(['Note 1', 'Close Note 1']);
    expect(stops(strip('history'))).toEqual(['History', 'Close History']);
  });

  it('follow Status and Browser in the column, the open one chosen with a close mark, and More with the rest, Console among them', () => {
    // Room for four: the open one, History, then Browser and the newest artifact in strip order.
    const markup = html(drawSideSwitch('artifacts', state, true, { history: true, openArtifactPath: 'chat/a2.md', fit: room(4), now: 2_000 }));

    expect(paths(markup, 'data-side')).toEqual(['history', 'browser']);
    expect(tabPaths(markup)).toEqual(['chat/a7.md', 'chat/a2.md']);
    expect(markup).toMatch(/class="tab file-tab artifact-tab selected"[^>]*data-path="chat\/a2.md"/);
    // Each artifact tab has its own close button beside the tab's, so each takes the keyboard; the open one's is in the tab order.
    expect(markup.match(/<button class="tab-close" type="button" data-action="close-artifact"/g)).toHaveLength(2);
    expect(markup).toContain('data-path="chat/a2.md" aria-label="Close Note 2" title="Close" tabindex="0"');
    expect(markup.match(/role="tab"/g)).toHaveLength(4);
    // More shows its icon alone and counts the tabs it holds, the six other artifacts and Console, in its name and tooltip.
    expect(parse(markup).querySelector('.tab-more-button')!.textContent).toBe('');
    expect(parse(markup).querySelector('.tab-more-button')!.getAttribute('aria-label')).toBe('7 more tabs');
    expect(parse(markup).querySelector('.tab-more-button')!.getAttribute('title')).toBe('7 more tabs');
    expect(markup).not.toContain('tab-menu" role="menu"');
  });

  it('list in the open More menu every tab the strip does not show, in strip order, Console too', () => {
    const menu = parse(html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: 'chat/a2.md', fit: room(3), now: 2_000 }), '.tab-more-button')).querySelector('.tab-menu')!;

    expect([...menu.querySelectorAll<HTMLElement>('.menu-row')].map((row) => row.dataset['path'] ?? row.dataset['side'])).toEqual(['chat/a5.md', 'chat/a4.md', 'chat/a3.md', 'chat/a2.md', 'chat/a1.md', 'chat/a0.md', 'console']);
    // Console's row is drawn as its tab, by its icon and label, and chooses it as the tab does.
    expect(menu.querySelector('[data-side="console"] .codicon-terminal')).not.toBeNull();
    expect(menu.querySelector('[data-side="console"]')!.getAttribute('aria-label')).toBe('Console');
    expect(menu.querySelector('.menu-separator')).toBeNull();
  });

  it('shows an artifact\'s title, type and age instead of its kind in its menu row and tab', () => {
    const typed = [{ ...artifact(1), kind: 'plan', title: 'Rollout steps' }, { ...artifact(2), path: 'chat/a2.pdf', ext: 'pdf', type: 'file' as const, kind: 'report', title: 'Load test', updatedAt: 1_001 }, ...eight.slice(3)];
    const markup = html(drawSideSwitch('history', { ...state, artifacts: typed }, false, { openArtifactPath: null, fit: room(2), now: 1_001 + 3 * 60_000 }), '.tab-more-button');
    const menu = parse(markup).querySelector('.tab-menu')!;
    const row = menu.querySelector('[data-path="chat/a1.md"]')!;
    const pdf = menu.querySelector('[data-path="chat/a2.pdf"]')!;

    expect([...row.children].map((cell) => cell.className)).toEqual(['menu-gutter', 'title', 'menu-note']);
    expect(row.querySelector('.menu-gutter .codicon-markdown')).toBeNull();
    expect(row.querySelector('.title')!.textContent).toBe('Rollout steps');
    expect(row.querySelector('.menu-note')!.textContent).toBe('3 min ago');
    expect(row.getAttribute('aria-label')).toBe('Rollout steps, Markdown document, 3 min ago');
    expect(pdf.getAttribute('aria-label')).toBe('Load test, PDF, 3 min ago');
    expect(menu.textContent).not.toMatch(/plan|report/);
    expect(markup).not.toContain('menu-kind');
    // The tab: a tooltip naming its title, type and age; its icon is the file type icon of the file tabs (fileIcons.test.tsx).
    expect(markup).toContain('title="Note 7 · Markdown document · 2 min ago"');
  });

  it('names a More menu link row as a link only for screen readers', () => {
    const links = [frameLink(LINK_KINDS, 'https://example.com/spec', 'Spec')];
    const menu = parse(html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: null, fit: room(0), now: 2_000, links }), '.tab-more-button')).querySelector('.tab-menu')!;
    const linkRow = menu.querySelector('[data-action="iframe-open"]')!;

    expect([...linkRow.children].map((cell) => cell.className)).toEqual(['menu-gutter', 'title', 'menu-note']);
    expect(linkRow.getAttribute('aria-label')).toBe('Spec, link');
    expect(linkRow.textContent).toBe('Spec');
  });

  it("list an external artifact as any other, its menu row's tooltip its real path, and fetch it by its name", () => {
    const outside = { ...artifact(9), path: '@3/summary.md', owner: 'external', kind: 'research', title: 'Speech engines', file: 'D:/git/research/topic/summary.md' };
    const markup = html(drawSideSwitch('history', { ...state, artifacts: [outside, ...eight] }, false, { history: true, openArtifactPath: null, fit: room(2), now: 2_000 }), '.tab-more-button');
    const menu = parse(markup).querySelector('.tab-menu')!;

    expect(tabPaths(markup)).toEqual(['@3/summary.md']);
    expect(menu.querySelector('[data-path="chat/a7.md"]')!.getAttribute('title')).toBe('chat/a7.md');
    expect(artifactUrl('k', outside.path)).toBe('/v1/conversation/artifact/k/%403/summary.md');
    // In More, its row's tooltip is its real path.
    const hidden = parse(html(drawSideSwitch('history', { ...state, artifacts: [...eight, { ...outside, updatedAt: 0 }] }, false, { history: true, openArtifactPath: null, fit: room(2), now: 2_000 }), '.tab-more-button')).querySelector('.tab-menu')!;

    expect(hidden.querySelector('[data-path="@3/summary.md"]')!.getAttribute('title')).toBe('D:/git/research/topic/summary.md');
  });

  it('leave out the closed artifacts but the open one, and list them after the hidden tabs, newest first', () => {
    const closed = new Set(['chat/a7.md', 'chat/a5.md', 'chat/a3.md']);
    const markup = html(drawSideSwitch('artifacts', state, false, { history: true, openArtifactPath: 'chat/a5.md', fit: room(4), now: 2_000, closedArtifactPaths: closed }), '.tab-more-button');
    const menu = parse(markup).querySelector('.tab-menu')!;

    // The open one keeps its tab; the tabs stay newest first.
    expect(tabPaths(markup)).toEqual(['chat/a6.md', 'chat/a5.md', 'chat/a4.md']);
    expect([...menu.children].map((row) => (row as HTMLElement).dataset['path'] ?? (row as HTMLElement).dataset['side'] ?? row.className)).toEqual(['chat/a2.md', 'chat/a1.md', 'chat/a0.md', 'console', 'menu-separator', 'chat/a7.md', 'chat/a3.md']);
    expect(menu.querySelector('[data-path="chat/a7.md"] .menu-note')!.textContent).toBe('just now');
    // With every tab in the strip, More stays for the closed ones, with no separator.
    const all = parse(html(drawSideSwitch('history', { ...state, artifacts: eight.slice(6) }, false, { history: true, openArtifactPath: null, now: 2_000, closedArtifactPaths: closed }), '.tab-more-button'));

    expect([...all.querySelectorAll<HTMLElement>('.tab-menu > *')].map((row) => row.dataset['path'])).toEqual(['chat/a7.md']);
    expect(all.querySelector('.tab-more-button')!.getAttribute('title')).toBe('1 more tab');
  });

  it('mark unread rows with the dot after the title, named in the row, and More with the dot while any row is unread', () => {
    const unread = new Set(['chat/a7.md', 'chat/a0.md']);
    const markup = html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: null, fit: room(2), now: 1_001 + 3 * 60_000, unreadArtifactPaths: unread }), '.tab-more-button');
    const menu = parse(markup).querySelector('.tab-menu')!;
    const row = menu.querySelector('[data-path="chat/a0.md"]')!;

    // a7 has its tab, so only a0's row in the menu is marked; More holds the six other artifacts and Console.
    expect([...menu.querySelectorAll('.unread-dot')].map((dot) => dot.closest<HTMLElement>('.menu-row')!.dataset['path'])).toEqual(['chat/a0.md']);
    expect([...row.querySelector('.title')!.children].map((cell) => cell.className)).toEqual(['title-text', 'unread-dot']);
    expect(row.getAttribute('aria-label')).toBe('Note 0, unread, Markdown document, 3 min ago');
    expect(menu.querySelector('[data-path="chat/a1.md"]')!.getAttribute('aria-label')).toBe('Note 1, Markdown document, 3 min ago');
    const strip = parse(markup);

    // Right after its icon, so page.css draws it on the icon's corner, as a tab's; the button has no caret, its menu named by aria-haspopup and its tooltip.
    expect(strip.querySelectorAll('.tab-more-button > .codicon-ellipsis + .unread-dot')).toHaveLength(1);
    expect(strip.querySelector('.tab-more-button')!.textContent).toBe('');
    expect(strip.querySelector('.tab-more-button .codicon-chevron-down')).toBeNull();
    expect(strip.querySelector('.tab-more-button')!.getAttribute('aria-haspopup')).toBe('menu');
    expect(css).toContain('.tab :is(.codicon, .file-icon) + .unread-dot { flex: none; position: relative; top: -7px; margin: 0 -4px 0 calc(4px - 6px - var(--sb-unread-dot)); box-shadow: 0 0 0 1.5px var(--sb-tab-strip); }');
    expect(strip.querySelector('.tab-more-button')!.getAttribute('aria-label')).toBe('8 more tabs, 1 unread');
    // A hidden unread History marks More too; with nothing unread hidden, no dot.
    const status = parse(html(drawSideSwitch('artifacts', { ...state, state: { id: 's', sessionId: 's', at: 1, headline: 'x', body: null, stale: null, unread: true } }, false, { history: true, openArtifactPath: 'chat/a3.md', fit: { ...room(1), width: 140 }, now: 0 }), '.tab-more-button'));

    expect(status.querySelector('.tab-menu [data-side="history"]')!.getAttribute('aria-label')).toBe('History, unread');
    expect(status.querySelector('.tab-more-button .unread-dot')).not.toBeNull();
    expect(parse(html(drawSideSwitch('history', state, false, { history: true, openArtifactPath: null, fit: room(2), now: 0, unreadArtifactPaths: new Set(['chat/a7.md']) }))).querySelector('.tab-more-button .unread-dot')).toBeNull();
  });

  it('show no More when every tab fits and none is closed, and no artifact tab without artifacts', () => {
    expect(html(drawSideSwitch('history', { ...state, artifacts: eight.slice(0, 2) }, false, { openArtifactPath: null, fit: room(5), now: 0 }))).not.toContain('tab-more');
    // Unmeasured, every tab shows.
    expect(tabPaths(html(drawSideSwitch('history', state, false, { openArtifactPath: null, now: 0 })))).toHaveLength(8);
    expect(html(drawSideSwitch('history', NOTHING))).not.toContain('artifact-tab');
  });

  it('end the conversation tab strip on a narrower screen the same way', () => {
    const markup = html(drawTabs('artifacts', state, false, { history: true, openArtifactPath: 'chat/a7.md', fit: room(3), now: 0 }));

    expect(paths(markup, 'data-tab')).toEqual(['conversation', 'history']);
    expect(tabPaths(markup)).toEqual(['chat/a7.md']);
    expect(markup).toContain('title="8 more tabs"');
    expect(markup).not.toContain('tab-badge');
  });
});

describe("an artifact view's head", () => {
  const css = stylesheet(PAGE_ASSETS['page.css']!.body);

  it('is one bar for every type: the tab surface, a fixed height, and Open in new window as a 14 px icon, a link drawn as the button is', () => {
    expect(css).toContain('.artifact-head { box-sizing: border-box; flex: none; display: flex; align-items: center; gap: 6px; min-height: 30px; padding: 4px 12px; border-bottom: 1px solid var(--sb-border); background: var(--sb-tab-surface, transparent); }');
    expect(css).toContain('.artifact-head .icon { box-sizing: border-box; flex: none; justify-content: center; width: var(--sb-target, 22px); height: var(--sb-target, 22px); padding: 0; text-decoration: none; }');
    expect(css).toContain('.artifact-head .icon > .codicon { font-size: 14px; line-height: 1; }');
    expect(css).toContain('@media (hover: none), (pointer: coarse) { .artifact-head { min-height: 52px; } }');
    // No other rule sizes its button or glyph, as the bars' touch rule did.
    expect(css.match(/\.artifact-head[^{]*\{[^}]*(min-width|min-height|font-size)/g)).toEqual(['.artifact-head { box-sizing: border-box; flex: none; display: flex; align-items: center; gap: 6px; min-height', '.artifact-head .icon > .codicon { font-size', '.artifact-head { min-height']);
  });
});

describe('the tab strip on a narrow screen', () => {
  const css = stylesheet(PAGE_ASSETS['page.css']!.body);

  it('never wraps, never hides a tab or its label by its width, and shrinks the padding under 480 px', () => {
    // A size container is a stacking context: the strip stands above the pane after it, so the More menu inside it does too.
    expect(css).toMatch(/\.tabs \{ position: relative; z-index: 3; display: flex; flex-wrap: nowrap; container-type: inline-size;/);
    // No container rule hides a tab, its label or a close mark: tabs that do not fit go into More instead.
    expect(css).not.toMatch(/@container[^{]*\{[^@]*\.tab[^{]*\{[^}]*display: (?:none|var)/);
    expect(css).not.toContain('--sb-tab-label-display');
    expect(css).toContain('@container (max-width: 480px) { .tab { --sb-tab-pad: 9px; } }');
  });

  it('puts the Changes bar\'s note on its own row on a touch screen under 480 px', () => {
    const changes = stylesheet(PAGE_ASSETS['page.css']!.body);

    expect(changes).toMatch(/\.changes-bar \{[^}]*display: flex; flex-wrap: wrap;/);
    expect(changes).toContain('@media (hover: none), (pointer: coarse) { @container (max-width: 479px) { .changes-range { flex: 1 1 0; max-width: none; } .changes-note { order: 1; box-sizing: border-box; flex-basis: calc(100% - 51px);');
    // Wrap ends the note's row, so the scope above keeps its room.
    expect(changes).toContain('.changes-bar button[data-action="changes-wrap"] { order: 1; } } }');
  });

  it('keeps the strip background on a focused or pressed maximize button instead of the chosen tab\'s', () => {
    expect(css).toContain('.tab.panel-max, .tab.panel-max:hover, .tab.panel-max:focus, .tab.panel-max:active { background: var(--sb-tab-strip); }');
    expect(css).toContain('@media (hover: hover) { .tab.panel-max:hover { background: var(--sb-toolbar-hover); } }');
    // The keyboard's focus shows as the outline every tab has.
    expect(css).toContain('.tab:focus-visible { outline: 1px solid var(--sb-focus);');
  });

  it('lines up More menu ages in a column and has no kind column', () => {
    expect(css).toContain('.tab-menu { display: grid; grid-template-columns: auto minmax(0, 1fr) auto;');
    expect(css).toContain('.tab-menu .menu-row { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid;');
    expect(css).not.toContain('menu-kind');
  });

  it('names More and the Changes tab with their counts, and dots the Changes tab while a file is not viewed', () => {
    const state = { ...NOTHING, artifacts: eight };

    expect(html(drawTabs('conversation', state, false, { history: true, openArtifactPath: null, fit: room(3), now: 0 }))).toContain('aria-label="8 more tabs"');
    expect(html(drawTabs('conversation', state, false, { history: true, openArtifactPath: null, fit: room(3), now: 0 }))).not.toContain('unread-dot');
    expect(html(changesTab(newChanges(), false, () => {}))).toContain('aria-label="Changes"');
    const list = (total: number, ...viewed: boolean[]) => ({ ...newChanges(), list: { total, rows: viewed.map((one) => ({ viewed: one })) } as never });

    expect(html(changesTab(list(3, true, false, false), true, () => {}))).toContain('aria-label="Changes, 1 of 3 files viewed"');
    expect(html(changesTab(newChanges(), false, () => {}))).not.toContain('unread-dot');
    expect(html(changesTab(list(3, true, false, false), true, () => {}))).toContain('<span class="codicon codicon-diff-multiple" aria-hidden="true"></span><span class="unread-dot" aria-hidden="true"></span><span class="tab-label">Changes</span>');
    // With every file viewed, or none changed, no dot.
    expect(html(changesTab(list(2, true, true), true, () => {}))).not.toContain('unread-dot');
    expect(html(changesTab(list(0), true, () => {}))).not.toContain('unread-dot');
    // A list cut short: the rows left out are not known, so only its own rows decide, and its counts say they are the first.
    expect(html(changesTab(list(3, true, true), true, () => {}))).not.toContain('unread-dot');
    expect(html(changesTab(list(3, true, true), true, () => {}))).toContain('aria-label="Changes, 2 of the first 2 of 3 files viewed"');
    expect(html(changesTab(list(3, true, false), true, () => {}))).toContain('unread-dot');
    // Changes held in More marks More, and its row, while a file is not viewed.
    const held = (changes: ReturnType<typeof list>): HTMLElement => Object.assign(document.createElement('div'), { innerHTML: html(drawTabs('conversation', state, false, { history: true, openArtifactPath: null, fit: { ...room(1), width: 140 }, now: 0, changes }), '.tab-more-button') });
    const unviewed = held(list(2, true, false));

    expect(unviewed.querySelector('.tab-menu [data-action="diff-tab"] .title > .unread-dot')).not.toBeNull();
    expect(unviewed.querySelector('.tab-more-button > .codicon + .unread-dot')).not.toBeNull();
    expect(unviewed.querySelector('.tab-more-button')!.getAttribute('aria-label')).toMatch(/, 1 unread$/);
    expect(held(list(2, true, true)).querySelector('.tab-more-button .unread-dot')).toBeNull();
    expect(css).not.toContain('.tab.changes-tab {');
  });
});

describe('the Changes tab on a narrow pane', () => {
  it('shows only the viewed box in a pane under 600 px', () => {
    const changesCss = stylesheet(PAGE_ASSETS['page.css']!.body);

    expect(changesCss).toContain('container-type: inline-size;');
    expect(changesCss).toContain('@container (max-width: 599px) { .diff-viewed-label { display: none; } }');
    expect(changesCss).toMatch(/\n\.diff-viewed \{[^}]*min-width: var\(--sb-target, auto\); min-height: var\(--sb-target, auto\); \}/);
  });
});
