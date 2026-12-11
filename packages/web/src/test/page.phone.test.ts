import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { Markup, renderMarkdown } from '../markdown/markdown.js';
import { menuRows, rowMenuState } from '../conversation/header.js';
import { html } from './html.js';
import { composerMax } from '../conversation/composer.js';
import type { PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { PageAction } from '@volant/shared/routes/workItemActionRoutes';
import { stylesheet } from './css.js';

// The page's rules for a phone's screen, read from the built page.css.
const css = stylesheet(PAGE_ASSETS['page.css']!.body);
/** The rules of every block that opens with `at`, joined; each feature's stylesheet has its own. */
const blocksOf = (at: string): string => {
  const bodies: string[] = [];

  for (let start = css.indexOf(`${at} {`); start !== -1; start = css.indexOf(`${at} {`, start + 1)) {
    let depth = 0;
    let end = css.indexOf('{', start);

    do {
      depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0;
      end += 1;
    } while (depth > 0 && end < css.length);
    if (depth > 0) throw new Error(`${at} at ${start} has no end`);
    bodies.push(css.slice(css.indexOf('{', start) + 1, end - 1));
  }
  return bodies.join('\n');
};
/** The phone block: the rules under `@media (max-width: 600px)`. */
const phone = blocksOf('@media (max-width: 600px)');

describe('the page on a phone', () => {
  it('caps the composer at a third of the visible screen when short or covered by the keyboard', () => {
    // A phone on its side, 393 px tall: a third, 131 px.
    expect(composerMax({ innerHeight: 393 })).toBe(131);
    // The keyboard leaves 420 of 793 px showing: a third of what shows, not of the layout's height.
    expect(composerMax({ innerHeight: 793, visualViewport: { height: 420 } })).toBe(140);
    // A tall screen keeps the 200 px cap, and a page not laid out, 0 px tall, takes it too.
    expect(composerMax({ innerHeight: 1000 })).toBe(200);
    expect(composerMax({ innerHeight: 0 })).toBe(200);
  });

  it('puts the composer across the whole width on the bottom edge, its end buttons in from the corners and just above the home indicator, and the notes on its edges', () => {
    expect(phone).toContain('#composer, #note { padding: 0; }');
    // No strip as tall as the home indicator's inset below the composer.
    expect(phone).toContain('#composer .composer { border-width: 1px 0 0; border-radius: 0; box-shadow: none; }');
    expect(css).not.toMatch(/#composer[^{]*\{[^}]*padding-bottom: env\(safe-area-inset-bottom\)/);
    expect(phone).toContain('#composer .composer-footer { padding-left: max(4px, calc(env(safe-area-inset-bottom) - env(safe-area-inset-left))); padding-right: max(4px, calc(env(safe-area-inset-bottom) - env(safe-area-inset-right))); padding-bottom: max(4px, min(14px, env(safe-area-inset-bottom))); }');
    expect(phone).toContain('.session-note { border-left: none; border-right: none; border-radius: 0; }');
    expect(phone).not.toContain('off-conversation');
  });

  it('runs every scroller to the bottom edge, padding the end of its content by the home indicator\'s inset unless a composer is below it', () => {
    // No column keeps a strip at its bottom.
    expect(css).not.toMatch(/\.side, \.main, \.detail \{ padding-bottom/);
    expect(css).toContain(':root { --vc-end: env(safe-area-inset-bottom); }\n.main:has(#composer:not([hidden])) { --vc-end: 0px; }');
    expect(css).toMatch(/#list \{[^}]*padding-bottom: calc\(12px \+ var\(--vc-end\)\);/);
    expect(css).toMatch(/(^|\n)\.scroll \{ --vc-scroll-pad: 20px;[^}]*padding: 20px var\(--vc-scroll-pad\) calc\(16px \+ var\(--vc-end\) \+ var\(--vc-update-space, 0px\)\);/);
    expect(phone).toContain('.scroll { --vc-scroll-pad: 12px; padding: 12px var(--vc-scroll-pad) calc(12px + var(--vc-end) + var(--vc-update-space, 0px)); }');
    expect(css).toMatch(/\.artifact-doc \{[^}]*padding: 8px max\(20px, calc\(\(100% - var\(--vc-doc-width\)\) \/ 2 \+ 20px\)\) calc\(48px \+ var\(--vc-end\)\);/);
    expect(css).toMatch(/\.hist-body \{[^}]*padding: 24px 24px calc\(48px \+ var\(--vc-end\)\);/);
    expect(css).toMatch(/\.hist-body \{[^}]*padding: 16px 14px calc\(48px \+ var\(--vc-end\)\);/);
    expect(css).toMatch(/\.changes-rows \{[^}]*padding: 0 0 var\(--vc-end\);/);
    expect(css).toMatch(/\.diff-host \{[^}]*padding-bottom: var\(--vc-end\);/);
    expect(css).toMatch(/\.scroll\.console-pane \{[^}]*padding: 0 0 var\(--vc-end\);/);
    // A framed HTML or PDF artifact scrolls inside its frame, so the frame ends above the inset.
    expect(css).toContain('.scroll.framed { display: flex; flex-direction: column; overflow: hidden; padding: 0 0 var(--vc-end); }');
    // Where the composer hides off the Chat tab, by the same condition, the other tabs keep the inset.
    expect(css).toContain('#root.off-conversation #note, #root.off-conversation #composer { display: none; }');
    expect(css).toContain('\n#root.off-conversation > .main { --vc-end: env(safe-area-inset-bottom); }\n');
    // On a phone, the sticky bottom navigation bar holds the home indicator's inset outside a work item, and Settings' bar sits directly above it;
    // inside a work item it hides, and the tabs off the Chat tab keep the inset.
    expect(css).toContain('#root.work-item-open.off-conversation > .main > * { --vc-end: env(safe-area-inset-bottom); }');
    expect(css).toContain('#root:not(.work-item-open) > .bottom-bar { display: flex; flex: none; align-items: stretch; justify-content: space-around; gap: 4px; position: relative; z-index: var(--vc-z-bar); padding: 4px 8px calc(4px + env(safe-area-inset-bottom)); background: var(--vc-bar-background); border-top: 1px solid var(--vc-border); }');
    expect(css).toContain('.settings-bar { min-height: 52px; padding: 2px 12px; }');
  });

  it('gives a conversation under 600 px wide, by its own width, its side padding, dot gutter, list indent and bubble room, and leaves a wider one as it was', () => {
    const narrow = blocksOf('@container conversation (max-width: 600px)');

    // The conversation's pane is the container, so a narrow column on a wide screen narrows too, and a phone's width alone does not.
    expect(css).toMatch(/(^|\n)\.main \{[^}]*container: conversation \/ inline-size;/);
    expect(narrow).toContain('.scroll:has(> .pane-box > .timeline, > .pane-box > .opening > .timeline) { --vc-scroll-pad: 8px; padding-left: var(--vc-scroll-pad); padding-right: var(--vc-scroll-pad); }');
    // A conversation narrowed on its sash keeps its timeline as wide as the pane less that padding.
    expect(narrow).toContain('.timeline { max-width: calc(var(--chat-width, 940px) - 16px); }');
    expect(narrow).toContain('.reply, .still-open, .timeline > li.artifact { --vc-indent: 20px; }');
    expect(css).toContain('.timeline > li.artifact { padding-left: var(--vc-indent); list-style: none; }');
    expect(narrow).toContain('.reply .dot { left: 4px; }');
    expect(narrow).toContain('.body ul, .body ol { padding-inline-start: 1.5em; }');
    expect(narrow).toContain('.message .bubble { max-width: calc(100% - 24px); }');
    expect(phone).not.toContain('.bubble');
    // Wider, our messages' bubbles keep their room and the replies their gutter; a reply has no bubble.
    expect(css).toMatch(/(^|\n)\.message \.bubble \{[^}]*max-width: 85%;/);
    expect(css).not.toContain('speech-bubble');
    expect(css).toContain(':where(.reply, .still-open, .timeline > li.artifact) { --vc-indent: 30px; }');
    expect(css).toMatch(/(^|\n)\.reply \{ padding-left: var\(--vc-indent\); \}/);
    expect(css).toMatch(/(^|\n)\.body ul, \.body ol \{ margin: 1em 0; padding-inline-start: 2em; \}/);
  });

  it('wraps a very long link, path or word anywhere, and keeps code blocks, tables and media inside the conversation', () => {
    const url = `https://example.com/${'segment'.repeat(60)}?q=${'x'.repeat(200)}`;
    const markup = Markup.html(renderMarkdown(`See ${url} and D:/${'folder/'.repeat(40)}file.ts`));

    // The link stays one unbroken word: the page wraps it, the Markdown does not cut it.
    expect(markup).toContain(`href="${url}"`);
    expect(markup).toContain(`>${url}</a>`);
    expect(css).toMatch(/(^|\n)\.body \{ overflow-wrap: anywhere; \}/);
    expect(css).toMatch(/\.body pre \{[^}]*overflow-x: auto;/);
    expect(css).toMatch(/\.body table \{ display: block; max-width: 100%; overflow-x: auto;/);
    expect(css).toContain('.body img, .body video, .body svg, .body iframe { max-width: 100%; }');
    expect(css).toMatch(/\.message \.box \{[^}]*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.main \{[^}]*min-width: 0;/);
  });

  it('never scrolls or bounces as a whole, its panes panning only up and down and code and tables also sideways', () => {
    expect(css).toMatch(/html, body \{ height: 100%; margin: 0; overflow: hidden; overscroll-behavior: none; \}/);
    // The composer's box never bounces, and a pan outside every scroller does nothing; a pinch zooms.
    expect(css).toContain('body { touch-action: pinch-zoom; }\ntextarea { overscroll-behavior: none; }');
    expect(css).toMatch(/#list \{[^}]*touch-action: pan-y pinch-zoom;/);
    expect(css).toMatch(/\.scroll \{[^}]*touch-action: pan-y pinch-zoom;/);
    expect(css).toMatch(/\.body pre \{[^}]*touch-action: pan-x pan-y pinch-zoom;/);
    expect(css).toMatch(/\.body table \{[^}]*touch-action: pan-x pan-y pinch-zoom;/);
  });

  it('keeps each drag in the pane, popup or dialog that scrolls, while a vertical pan from a table, code, a nested scroller or clipped text scrolls its pane', () => {
    // Chrome and Edge give a pan to the innermost scroll container with contain, even one that cannot scroll that way or clips with overflow: hidden.
    const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }));
    const overscroll = (selector: string): string[] => rules.filter((rule) => rule.selector === selector).flatMap((rule) => [...rule.body.matchAll(/overscroll-behavior(-[xy])?: (\w+)/g)].map((match) => match[2]!));
    /** Scrollers inside a pane, which hand a vertical pan to it. */
    const nested = ['.prompt-screen'];
    const vertical = rules.filter((rule) => /(^|[\s;])overflow(-y)?: (auto|scroll)/.test(rule.body)).map((rule) => rule.selector);
    const sideways = rules.filter((rule) => /overflow-x: (auto|scroll)/.test(rule.body) && !/(^|[\s;])overflow(-y)?: /.test(rule.body)).map((rule) => rule.selector);

    // No rule for every box, however written, such as `*` or `:where(*)`.
    expect(rules.filter((rule) => rule.selector.includes('*') && rule.body.includes('overscroll-behavior')).map((rule) => rule.selector)).toEqual([]);
    expect(vertical).toEqual(expect.arrayContaining(['#list', '.scroll', '.artifact-doc', '.menu', '.dialog-body', '.hist-body', '.settings-page', '.changes-rows', '.diff-host', '.prompt-screen']));
    for (const selector of vertical) {
      expect([selector, overscroll(selector)]).toEqual([selector, nested.includes(selector) ? [] : expect.arrayContaining(['contain'])]);
    }
    expect(sideways).toEqual(expect.arrayContaining(['.body pre', '.body table', '.body.md-doc pre', '.body.md-doc table', '.settings-table-scroll']));
    for (const selector of sideways) {
      expect([selector, overscroll(selector)]).toEqual([selector, []]);
    }
    for (const rule of rules.filter((one) => /overflow(-[xy])?: (hidden|clip)/.test(one.body))) {
      expect([rule.selector, rule.body]).not.toEqual([rule.selector, expect.stringMatching(/overscroll-behavior(-y)?: contain/)]);
    }
  });

  it("makes every icon button in the bars 44 px with its glyph at 20 px, centred, on a touch screen, without showing a button the layout hides", () => {
    // Each bar's stylesheet has the rule, after that bar's own sizes.
    for (const bar of ['.header', '.list-header', '.settings-head', '.changes-bar']) {
      const icon = `${bar} :is(button.icon, a.icon, button.actions)`;
      const touch = new RegExp(`@media \\(hover: none\\), \\(pointer: coarse\\) \\{\\s+${icon.replace(/[.()]/g, '\\$&')} \\{([^}]*)\\}\\s+${icon.replace(/[.()]/g, '\\$&')} > \\.codicon \\{([^}]*)\\}`).exec(css);

      expect(touch?.[1], bar).toContain('align-items: center; justify-content: center;');
      // By descent, not as a child, so a header button inside its menu's anchor is as large as the buttons beside it.
      expect(touch?.[1], bar).toContain('min-width: 44px; min-height: 44px;');
      // A display here would show the Work items button, which only a drawer shows.
      expect(touch?.[1], bar).not.toContain('display');
      expect(touch?.[2], bar).toContain('font-size: 20px; line-height: 1;');
    }
    const desktop = css.indexOf('.header button.icon { justify-content: center; min-width: 26px; height: 26px; }');

    expect(desktop).toBeGreaterThanOrEqual(0);
    expect(desktop).toBeLessThan(css.indexOf('  .header :is(button.icon, a.icon, button.actions) {'));
    expect(css).not.toContain('.header > button.icon,');
  });

  it("marks a source's check row on only by its check: a tap or click leaves no tint, keyboard focus an outline, a hovering pointer the hover grey", () => {
    const rows = ':is(.source-menu, .more-source) .menu-row';

    expect(css).toContain(`${rows} { -webkit-tap-highlight-color: transparent; }`);
    // The menus' selection colours on hover and focus are cleared, so a focused row that is off looks as it does unfocused.
    expect(css).toContain(`${rows}:is(:hover, :focus) { outline: none; background: transparent; color: inherit; }`);
    expect(css).toContain(`${rows}:focus-visible { outline: 1px solid var(--vc-focus); outline-offset: -1px; }`);
    // Only a pointer that hovers tints the row, so a tap leaves no sticky hover; the tint is grey, never the selection colour.
    expect(css).toContain(`@media (hover: hover) { ${rows}:hover { background: var(--vc-hover); } }`);
    expect(css.indexOf(`${rows}:is(:hover, :focus)`)).toBeGreaterThan(css.indexOf('.menu-row:hover, .menu-row:focus {'));
  });

  it('keeps every text at its set size on a phone turned to landscape, where iOS would enlarge long blocks, with the viewport at the device width', () => {
    expect(css).toMatch(/(^|\n)html \{ -webkit-text-size-adjust: 100%; text-size-adjust: 100%; \}/);
    expect(css).not.toMatch(/text-size-adjust: (?!100%)/);
    expect(PAGE_ASSETS['index.html']!.body).toContain('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">');
    expect(PAGE_ASSETS['index.html']!.body).toContain('html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%;');
  });

  it("shows the header's main control as its icon alone in the phone's layout, and the Actions menu starts with it whatever it is", () => {
    // A compact 28 px button centred in the header, its label kept for a screen reader but not drawn.
    expect(css).toContain(':where(html.phone) .header > button.row-main { position: relative; justify-content: center; width: 28px; height: 28px; min-width: 28px; min-height: 28px; padding: 0; }');
    expect(css).toContain(':where(html.phone) .header > button.row-main > .row-main-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }');
    expect(css).not.toMatch(/button\.row-main \{[^}]*display: none/);

    for (const label of ['Approve', 'Mark done', 'Resume', 'Open in Claude', 'Answer in terminal']) {
      const main = { id: 'approve', label, icon: 'check', group: 'main' } as PageAction;
      const row = { workItemId: 1, ticketId: null, ticket: 'gh 1', url: '', links: [], actions: [{ id: 'stop', label: 'Stop session', icon: 'debug-stop', group: 'state' } as PageAction, main], opens: [], history: null } as unknown as PageRow;
      const host = document.createElement('ul');

      host.innerHTML = html(menuRows(row, rowMenuState(false, null), { open: false, toggle: () => {} }, () => {}));
      expect(host.querySelector('[data-action="row-action"] .title')?.textContent).toBe(label);
    }
  });
});
