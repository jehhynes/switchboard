import { afterEach, describe, expect, it } from 'vitest';
import type { Shown } from './pageFixtures.js';
import { stateIcon, renderHeader } from '../conversation/header.js';
import { ProviderMark } from '../shell/providerIcons.js';
import { mount, unmount } from '../shell/island.js';
import { act } from 'preact/test-utils';
import { drawSideSwitch, drawTabs } from '../tabs/test/strips.js';
import { newChanges } from '../changes/changes.js';
import { PAGE_ASSETS } from '@volant/web';
import type { TabFit } from '../tabs/tabs.js';
import { frameLink } from '../tabs/linkTab.js';
import type { ComponentChild } from 'preact';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import { LINK_KINDS } from './linkKinds.js';
import { GITHUB_ICON } from '@volant/github/links';
import { NOTHING, ZOHO_ICON } from './pageFixtures.js';
import { inertControls } from './html.js';
import { stylesheet } from './css.js';

const css = stylesheet(PAGE_ASSETS['page.css']!.body);
/** Room for `n` tabs of 100 px beside a 50 px More. */
const room = (n: number): TabFit => ({ width: n * 100 + 50, more: 50, plain: 100, closable: 100, measured: {} });
const artifact = (n: number): ArtifactView => ({ path: `chat/a${n}.${n % 2 === 0 ? 'md' : 'png'}`, owner: 'o', kind: 'notes', title: `A ${n}`, ext: n % 2 === 0 ? 'md' : 'png', type: n % 2 === 0 ? 'markdown' : 'image', updatedAt: n });
const session: SessionView = { id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, context: null, limit: null };
const scope = { kind: 'page' as const, key: 'k', folder: 'D:/w', title: 'Fix it', scopeGen: 3, workItem: { workItemId: 1, title: 'Fix it', sessionId: 's', state: 'idle' as const, conversation: 'full' as const, unread: 0 }, workItemId: 1, cwd: 'D:/w', sessionId: 's' };
const state: Shown = { ...NOTHING, connected: true, scope, session, artifacts: [1, 2, 3, 4].map(artifact), state: { id: 'st', sessionId: 's', at: 1, headline: 'Done', body: null, stale: null, unread: true } };
const changes = { ...newChanges(), list: { total: 2, rows: [] } as never };

/** Draws a tree into a host of its own; with `press`, then clicks the control it selects, as a menu's button. */
/** The hosts drawn with a menu opened, which listens on the document until its component ends. */
const opened: HTMLElement[] = [];

afterEach(() => opened.splice(0).forEach(unmount));

function draw(tree: ComponentChild, press?: string): HTMLElement {
  const host = document.createElement('div');

  mount(host, inertControls(tree));
  if (press !== undefined) {
    opened.push(host);
    act(() => host.querySelector<HTMLElement>(press)!.click());
  }
  return host;
}

/** The selector of page.css's rule that trims a text beside an icon to its cap height (text-box). */
function labelSelector(): string {
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, , body]) => body!.includes('text-box: trim-both cap alphabetic;'));

  expect(rule).toBeDefined();
  return rule![1]!.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^.*@supports[^{]*\{/s, '').trim();
}

describe('the tab strips', () => {
  const strips = [
    draw(drawTabs('conversation', state, true, { openArtifactPath: null, now: 0, changes, history: true }, true)),
    draw(drawSideSwitch('history', state, true, { openArtifactPath: 'chat/a2.md', fit: room(7), now: 0, changes, history: true }, true)),
  ];

  it('shows an icon on every tab', () => {
    // The column's strip has room for all but Console, so More shows there.
    expect(strips[1]!.querySelector('.tab-more-button')).not.toBeNull();
    for (const strip of strips) {
      const tabs = [...strip.querySelectorAll<HTMLElement>('[role="tab"], .tab-more-button')];

      expect(tabs.length).toBeGreaterThan(5);
      for (const tab of tabs) {
        expect([tab.getAttribute('aria-label') ?? tab.textContent, (tab.closest('.tab') ?? tab).querySelector('.codicon, .file-icon') !== null]).toEqual([tab.getAttribute('aria-label') ?? tab.textContent, true]);
      }
    }
  });

  it('names fixed tabs\' icons and keeps their names without labels', () => {
    const tabs = [...strips[0]!.querySelectorAll<HTMLElement>('[data-tab]')];

    // In the strip's order (tabs.ts): History before the links, Console last, after Changes.
    // Each shows an icon before its label, whichever codicon it is, and is titled by its label.
    expect(tabs.map((tab) => [tab.dataset['tab'], tab.querySelector('.codicon') !== null, tab.querySelector('.tab-label')!.textContent, tab.title])).toEqual([
      ['conversation', true, 'Chat', 'Chat'],
      ['files', true, 'Files', 'Files'],
      ['history', true, 'History', 'History'],
      ['browser', true, 'Browser', 'Browser'],
      ['console', true, 'Console', 'Console'],
    ]);
    // History's unread dot stays in its name once the label is hidden.
    expect(tabs.map((tab) => tab.getAttribute('aria-label'))).toEqual(['Chat', 'Files', 'History, unread', 'Browser', 'Console']);
    expect(strips[0]!.querySelector('.changes-tab ~ [data-tab="console"]')).not.toBeNull();
    // History has a close mark, as an artifact's tab.
    expect(strips.map((strip) => strip.querySelector('.history-tab > [data-action="close-history"]')?.getAttribute('aria-label'))).toEqual(['Close History', 'Close History']);
  });

  it('shows a link tab\'s icon for what it opens before the label naming the item', () => {
    const links = [
      frameLink(LINK_KINDS, 'https://github.com/o/r/issues/21602', 'gh 21602', { kind: 'github', ticket: 'gh 21602' }),
      frameLink(LINK_KINDS, 'https://github.com/o/r/pull/22234', 'PR #22234', undefined, 'merged'),
      frameLink(LINK_KINDS, 'https://desk.zoho.com/agent/ticket/4521', 'zoho 4521', { kind: 'zoho', ticket: 'zoho 4521' }),
      frameLink(LINK_KINDS, 'https://forum.example.com/t/9', 'plug 9', { kind: 'plug', ticket: 'plug 9' }),
      frameLink(LINK_KINDS, 'https://example.com/', 'Docs'),
    ];

    // GitHub and Zoho declare a logo; the plug kind declares none.
    const declared: Shown = { ...state, header: { notices: [], sources: [{ kind: 'github', icon: GITHUB_ICON, enabled: true, title: '', sources: [] }, { kind: 'zoho', icon: ZOHO_ICON, enabled: true, title: '', sources: [] }], repoRoots: [], schedules: [], providers: [] } };

    for (const strip of [
      draw(drawTabs('browser', declared, true, { links, link: links[0]!.url, openArtifactPath: null, now: 0, changes }, true)),
      draw(drawSideSwitch('browser', declared, true, { links, link: links[0]!.url, openArtifactPath: null, now: 0, changes }, true)),
    ]) {
      const tabs = [...strip.querySelectorAll<HTMLElement>('.link-tab .tab-open')];

      // A source without a logo of its own in the list, as a plugin's, shows the globe.
      // A ticket's tab shows its source's logo; a link kind's glyph and its colour for its state in each theme come from its view.
      const icon = (tab: HTMLElement) => tab.querySelector<HTMLElement>('.codicon, .source-logo')!;
      expect(tabs.map((tab) => [icon(tab).getAttribute('class'), icon(tab).dataset['glyph'] ?? null, icon(tab).style.getPropertyValue('--link-dark') || null, icon(tab).style.getPropertyValue('--link-light') || null, tab.querySelector('.tab-label')!.textContent])).toEqual([
        ['source-logo source-color link-icon', null, null, null, '#21602'],
        ['codicon link-icon link-color', '\u{eafe}', '#a371f7', '#8250df', '#22234'],
        ['source-logo source-color link-icon', null, null, null, '4521'],
        ['codicon codicon-globe', null, null, null, '9'],
        ['codicon codicon-globe', null, null, null, 'Docs'],
      ]);
      expect(tabs.map((tab) => tab.title)).toEqual(['gh 21602', 'PR #22234', 'zoho 4521', 'plug 9', 'Docs'].map((name, index) => `${name} · ${links[index]!.url}`));
      expect(tabs[0]!.querySelector('.tab-label')!.matches(labelSelector())).toBe(true);
    }
    // In the colours of the list's links, which the links' views give both.
    expect(css).toContain('.link-icon[data-glyph]::before { content: attr(data-glyph); }');
    expect(css).toContain('.link-icon.link-color { color: var(--link-color); }');
    expect(css).toContain('.row-line .row-link.link.link-color:not(.mentioned) > :not(.row-link-text) { color: var(--link-color); }');
  });

  it('aligns earlier sessions with the conversation dropdown\'s row edge and widens the menu', () => {
    // An earlier session's row is drawn as its conversation's, with no indent of its own.
    expect(css).not.toMatch(/\.session-row[^{]*\{[^}]*padding-left/);
    // Wider than a menu's 360 px, in px, which placeMenus reads as the most it may take before the viewport's edge.
    expect(css).toContain('.menu.conversation-menu { max-width: 720px; }');
  });

  it('puts provider marks in one column without a background in the conversation dropdown', () => {
    // After the state codicon, on the button and every row, an unknown provider's empty mark as wide as a mark.
    expect(css).toContain(':is(.conversation-row, button.picker) > .provider { width: 16px; justify-content: center; }');
    expect(css).toContain(':is(.conversation-row, button.picker) > .provider { order: 1; }');
    expect(css).toContain('button.picker > .codicon-chevron-down { order: 2; }');
    // No rule gives the mark a background of its own.
    expect(css).not.toMatch(/\.provider(?![-\w])[^{,]*\{[^}]*background/);
  });

  it('centres conversation dropdown icons in boxes on whole pixels', () => {
    // Each icon in a 16 px box that centres its glyph, the codicons at their own 16 px grid; no baseline alignment or offset.
    expect(css).toContain(':is(.conversation-menu .menu-row, button.picker) > :is(.codicon, .provider), .conversation-menu .menu-gutter > .codicon { display: flex; flex: none; align-items: center; justify-content: center; height: 16px; line-height: 1; }');
    expect(css).toContain(':is(.conversation-menu .menu-row, button.picker) > .codicon { font-size: 16px; }');
    expect(css).not.toMatch(/conversation-(?:menu|row)[^{]*\{[^}]*(?:vertical-align|margin-top|top:)/);
    // The rows and the button centre their items; no rule aligns them otherwise.
    expect(css).toMatch(/\n\.menu-row \{[^}]*align-items: center;/);
    expect(css).toMatch(/\nbutton\.picker \{[^}]*align-items: center;/);
    expect(css).not.toMatch(/(?:\.menu-row|\.conversation-row|\.conversation-menu|button\.picker)[^{,]*\{[^}]*align-(?:items|self): (?!center)/);
    // The button is a whole number of pixels tall, so the menu under it, and its rows, start on a whole pixel.
    expect(css).toMatch(/\nbutton\.picker \{[^}]*min-height: var\(--vc-target, 32px\); box-sizing: border-box;/);
  });

  it('draws the bottom border on every tab except the chosen one', () => {
    const tab = /\n\.tab \{([^}]*)\}/.exec(css)?.[1] ?? '';
    const chosen = /\n\.tab\.selected \{([^}]*)\}/.exec(css)?.[1] ?? '';

    // Over the strip's own border, which the tabs overlap by their -1px bottom margin, so the line runs under them too.
    expect(tab).toContain('margin-bottom: -1px;');
    expect(tab).toContain('border-bottom: 1px solid var(--vc-border);');
    expect(chosen).toContain('border-bottom-color: var(--vc-tab-surface);');
  });

  it('grows each tab evenly to its content and never below its least width', () => {
    // One rule for every tab: grown evenly from nothing, never past the tab's own content, never below its least width: its padding, 16 px icon,
    // 6 px gap, 1 px border and a 44 px label, with its close mark's room.
    expect(css).toContain('\n.tab { --vc-tab-pad: 14px; --vc-tab-close-room: 32px; box-sizing: border-box; flex: 1 1 0; min-width: calc(2 * var(--vc-tab-pad) + 23px + var(--vc-tab-label-least)); max-width: max-content; position: relative;');
    expect(css).toContain('.tab:has(> .tab-close) { min-width: calc(var(--vc-tab-pad) + 23px + var(--vc-tab-label-least) + var(--vc-tab-close-room)); }');
    expect(css).toMatch(/\n\.tab \{[^}]*overflow: hidden;[^}]*padding: 0 var\(--vc-tab-pad\);/);
    // A label is cut with an ellipsis, between about five characters and the most a label takes.
    expect(css).toContain('.tabs { --vc-tab-label-max: 100px; --vc-tab-label-least: 44px; }');
    expect(css).toContain('.tab .tab-label { min-width: var(--vc-tab-label-least); max-width: var(--vc-tab-label-max); overflow: hidden; text-overflow: ellipsis; }');
    // Link tabs are the strip's own tabs, not a scroller of fixed-width tabs that crowds the rest.
    expect(css).not.toContain('.link-tabs');
    expect(css).not.toMatch(/\.link-tab[^{]*\{[^}]*width:/);
    // No tab has a width of its own but its least width, by what it holds; the maximize button and More are no tabs.
    const own = [...css.matchAll(/(?:^|\n|\})\s*([^{}@]*\.(?:tab|artifact-tab|link-tab|history-tab|diff-tab|changes-tab)\b[^{}@]*)\{([^}]*)\}/g)]
      .filter(([, selector, body]) => !/panel-max|tab-(?:label|open|close|badge|more)|\.tabs\b|tab-menu\b|\.codicon/.test(selector!) && /(?:^|[ ;])(?:min-|max-)?width:|flex:/.test(body!))
      .map(([, selector]) => selector!.trim());

    // (The close-mark rule above is left out by its .tab-close.)
    expect(own).toEqual(['.tab']);
  });

  it('keeps every label and icon at any width in the narrow strip', () => {
    // The icon-only rules are gone: no rule hides a tab's label or icon, at any width.
    expect(css).not.toContain('--vc-tab-label-display');
    expect(css).not.toContain('--vc-tab-icons');
    expect(css).not.toMatch(/\.tab[^{]*\.tab-label[^{]*\{[^}]*display: none/);
    expect(css).not.toMatch(/\.tab[^{]*codicon(?!-chevron-down)[^{]*\{[^}]*display: (?:none|var)/);
  });

  it('gives the close mark a 44 px touch target counted in the tab\'s least width', () => {
    expect(css).toContain('@media (hover: none), (pointer: coarse) { .tab { --vc-tab-close-room: 50px; } }');
    expect(css).toContain('@media (hover: none), (pointer: coarse) { .tab-close { margin-right: calc(-1 * var(--vc-tab-pad)); border-radius: 0; } }');
    expect(css).toMatch(/\n\.tab-close \{[^}]*width: var\(--vc-target, 20px\); height: var\(--vc-target, 20px\);/);
    expect(PAGE_ASSETS['page.css']!.body).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{\n  :root \{ --vc-target: 44px;/);
  });

  it('counts link tabs as the strip\'s own children', () => {
    const strip = draw(drawTabs('browser', state, true, { openArtifactPath: null, now: 0, links: [frameLink(LINK_KINDS, 'https://github.com/o/r/issues/1', 'Ticket'), frameLink(LINK_KINDS, 'https://github.com/o/r/pull/2', 'PR #2')], link: 'https://github.com/o/r/pull/2' }));

    expect([...strip.querySelectorAll(':scope .tabs > .link-tab')].map((tab) => tab.textContent)).toEqual(['#1', '#2']);
  });
});

describe('the label beside an icon', () => {
  it('trims every text beside an icon to its cap height', () => {
    const selector = labelSelector();
    const hosts = [
      draw(drawTabs('conversation', state, true, { openArtifactPath: null, fit: room(3), now: 0, changes }, true), '.tab-more-button'),
      draw(renderHeader({ scope, session }), 'button.picker'),
      draw(renderHeader({ scope, session }), 'button.actions'),
    ];
    const rows = hosts.flatMap((host) => [...host.querySelectorAll<HTMLElement>('.menu-row, .tab, .tab-open, button.picker')].filter((row) => row.querySelector(':scope > .codicon, :scope > .file-icon, :scope > .menu-gutter')));
    // The picker's title and session name stand in one column beside its icons, each a text of its own.
    const texts = rows.flatMap((row) => [...row.children].flatMap((child) => (child.matches('.picker-text') ? [...child.children] : [child])).filter((child) => !child.matches('.codicon, .file-icon, .menu-gutter, .unread-dot, .count, .tab-open, .tab-close, .provider, svg') && (child.textContent ?? '').trim() !== ''));

    expect(rows.length).toBeGreaterThan(10);
    expect(texts.length).toBeGreaterThan(10);
    expect(texts.filter((text) => !text.matches(selector)).map((text) => text.outerHTML)).toEqual([]);
    // An icon is never trimmed.
    expect(hosts[0]!.querySelector('.tab .codicon')!.matches(selector)).toBe(false);
  });

  it('pads labels equally so they stay centred and unclipped', () => {
    expect(css).toMatch(/@supports \(text-box: trim-both cap alphabetic\) \{ [^{}]+\{ text-box: trim-both cap alphabetic; padding-block: calc\(\(1lh - 1cap\) \/ 2\); \} \}/);
    // No rule zeroes a menu title's padding, which would clip its descenders.
    expect(css).not.toMatch(/\.menu-row \.title \{[^}]*padding: 0;/);
  });
});

describe("Claude's provider mark", () => {
  it('uses the declared mark colour, on a pressed button too', () => {
    const host = document.createElement('div');
    mount(host, <ProviderMark provider="acme" mark={{ label: 'Acme', icon: 'M0 0', color: { light: '#112233', dark: '#aabbcc' } }} />);
    const property = /:is\(\.provider, \.provider-option-mark\)\[style\] \{ color: var\((--[\w-]+)\); \}/.exec(css)![1]!;
    expect(host.querySelector('span')!.style.getPropertyValue(property)).toBe('light-dark(#112233, #aabbcc)');
    // A pressed provider option takes the selected tint, on which the mark keeps its own colour.
    expect(css).not.toMatch(/\[aria-pressed="true"\] :is\(\.provider, \.provider-option-mark\)/);
  });

  it('keeps the Claude mark\'s colour in a hovered or focused menu row', () => {
    // No rule recolours a provider's mark on a hovered or focused row, so it stays orange in the dark theme, as Codex's mark keeps its colour.
    const markRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector]) => selector!.replace(/\/\*[\s\S]*?\*\//g, '').trim()).filter((selector) => /\.provider/.test(selector));
    expect(markRules.length).toBeGreaterThan(3);
    expect(markRules.filter((selector) => /:hover|:focus/.test(selector) && /\.provider(-option-mark)?\b/.test(selector.split(/[ >+~]/).pop() ?? ''))).toEqual([]);
  });
});

describe('a session waiting at a limit', () => {
  it('reads Usage limit for a quota and Rate limited for a provider throttle', () => {
    const until = Date.now() + 3_600_000;

    expect(stateIcon('idle', null, { until, retry: false }).text).toMatch(/^Usage limit · resumes /);
    expect(stateIcon('idle', null, { until, retry: true, throttle: true }).text).toMatch(/^Rate limited · retries /);
  });
});
