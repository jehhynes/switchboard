// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { stylesheet } from '../../test/css.js';

describe('the installable page', () => {
  const theme = PAGE_ASSETS['theme.css']!.body;
  // The bars' colour, the side bar's.
  const [, lightBars, bars] = /--vc-chrome: light-dark\((#[0-9a-fA-F]{6}), (#[0-9a-fA-F]{6})\);/.exec(theme)!;

  /** A PNG's width and height from its header. */
  const size = (name: string): [number, number] => {
    const png = Buffer.from(PAGE_ASSETS[name]!.body, 'base64');

    expect(png.subarray(1, 4).toString()).toBe('PNG');
    return [png.readUInt32BE(16), png.readUInt32BE(20)];
  };

  it('has a manifest for a standalone window scoped to the page, in the theme\'s colours, with every icon of the icon set\'s own manifest', () => {
    const manifest = JSON.parse(PAGE_ASSETS['manifest.webmanifest']!.body) as Record<string, unknown> & { icons: Array<{ src: string; sizes: string; purpose: string }> };

    expect(PAGE_ASSETS['manifest.webmanifest']!.mime).toBe('application/manifest+json');
    expect(manifest).toMatchObject({ id: '/page/', name: 'Volant Code', start_url: '/page/', scope: '/page/', display: 'standalone', theme_color: bars, background_color: bars });
    // The set's manifest names each icon from the site's root; the page serves them under its own scope, /page/icons/.
    const set = JSON.parse(readFileSync(new URL('../../../../../assets/brand/pwa/manifest.webmanifest', import.meta.url), 'utf8')) as { icons: Array<{ src: string; sizes: string; type: string; purpose: string }> };
    expect(manifest.icons).toEqual(set.icons.map((icon) => ({ ...icon, src: icon.src.slice(1) })));
    expect(manifest.icons.filter((icon) => icon.purpose === 'maskable').map((icon) => icon.sizes)).toEqual(['192x192', '512x512']);

    for (const icon of manifest.icons) {
      expect(size(icon.src), icon.src).toEqual(icon.sizes.split('x').map(Number));
      // Served as the set made it, so the pixel-fitted drawings at 16 to 44 px stay as drawn.
      expect(Buffer.from(PAGE_ASSETS[icon.src]!.body, 'base64')).toEqual(readFileSync(new URL(`../../../../../assets/brand/pwa/${icon.src}`, import.meta.url)));
    }
  });

  it("keeps the title bar in the page's colour and draws a line along the installed app's top edge, not the browser tab's", () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);
    const rule = /@media \(display-mode: standalone\) \{ body::before \{([^}]*)\} \}/.exec(css);

    expect(rule?.[1]).toContain('height: 1px');
    expect(rule?.[1]).toContain('background: var(--vc-raised-border)');
    expect(rule?.[1]).toContain('position: fixed');
    // Along the band's bottom edge: the top inset's band, 0 under an iPhone's opaque status bar.
    expect(rule?.[1]).toContain('inset: var(--vc-top) 0 auto 0');
    // Only the installed app draws it; a browser tab has its own tab strip above the page.
    expect(css.replace(rule![0], '')).not.toMatch(/body::before/);
    expect(JSON.parse(PAGE_ASSETS['manifest.webmanifest']!.body)).toMatchObject({ theme_color: bars });
  });

  it("keeps the composer's, the picker's and the menu's looks in their own stylesheets", () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);
    const composer = stylesheet(readFileSync(join(__dirname, '../../conversation/composer.css'), 'utf8'));
    const picker = stylesheet(readFileSync(join(__dirname, '../../conversation/picker.css'), 'utf8'));
    const menu = stylesheet(readFileSync(join(__dirname, '../../shell/menu.css'), 'utf8'));
    // Every other stylesheet the page loads.
    const own = css.replace(composer, '').replace(picker, '').replace(menu, '');

    expect(own.length).toBe(css.length - composer.length - picker.length - menu.length);
    expect(own).not.toMatch(/(^|\n)\.composer \{[^}]*(background|border|border-radius)\s*:/);
    expect(own).not.toMatch(/(^|\n)\.composer-footer \{/);

    // The conversation dropdown's fill and its selected row come from picker.css.
    expect(own).not.toMatch(/button\.picker:hover|\.conversation-row\[aria-checked="true"\]/);

    // The menu opens under its button with their left edges aligned unless placeMenus flips it.
    expect(menu).toMatch(/\n\.menu \{[^}]*top: calc\(100% \+ 2px\); left: 0;/);
    expect(own).not.toMatch(/(^|\n)\.menu \{|align-right/);
  });

  it('fits an iPhone: an opaque status bar, the safe areas in the bars\' colour, 16 px fields and an opaque 180 px Home Screen icon', () => {
    const page = PAGE_ASSETS['index.html']!.body;
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);

    expect(page).toContain('<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">');
    // black-translucent gets iOS 26.1's blur over the page's top; with no key the status bar is opaque and the page starts below it.
    expect(page).not.toContain('apple-mobile-web-app-status-bar-style');
    expect(page).toContain('<div id="safe-top" aria-hidden="true"></div>\n<div id="root"></div>');
    // The band is the status bar's inset alone, 0 under the opaque status bar: no band takes room above the bars. Each view's top bar is sticky at
    // the top, opaque and z-index 10, so iOS's top-edge hit test (4 px down) finds it, paints the status bar in its colour and drops its blur.
    expect(css).toContain(':root { --vc-top: env(safe-area-inset-top); }\n');
    expect(css).not.toMatch(/--vc-top: max\(/);
    expect(css).toContain('.header, .list-header, .settings-head { position: sticky; top: 0; z-index: var(--vc-z-bar); }');
    expect(css).toMatch(/(^|\n)\.header \{[^}]*background: var\(--vc-bar-background\);/);
    expect(css).not.toMatch(/(^|\n)\.header \{[^}]*position: relative/);
    expect(css).toMatch(/(^|\n)\.list-header \{[^}]*background: var\(--vc-bar-background\);/);
    expect(css).toMatch(/(^|\n)\.settings-head \{[^}]*background: var\(--vc-chrome\);/);
    expect(css).toMatch(/#safe-top \{[^}]*position: fixed; inset: 0 0 auto 0; z-index: var\(--vc-z-top-band\); height: var\(--vc-top\); background: var\(--vc-bar-background\);/);
    expect(css).toMatch(/#root \{[^}]*padding: var\(--vc-top\) env\(safe-area-inset-right\) 0 env\(safe-area-inset-left\);/);
    expect(css).toMatch(/#root\.drawers:not\(\.listing\) > \.side \{[^}]*padding-top: var\(--vc-top\);/);
    // Only the band's own definition reads the inset; every top edge reads the band.
    expect(css.match(/env\(safe-area-inset-top\)/g)).toHaveLength(1);
    expect(css).toMatch(/\.dialog-backdrop \{[^}]*padding: max\(16px, var\(--vc-top\)\)/);
    expect(css).toMatch(/\.settings-backdrop \{[^}]*padding: max\(24px, var\(--vc-top\)\)/);
    expect(css).toMatch(/\.settings-backdrop \{ padding: var\(--vc-top\) env\(safe-area-inset-right\) 0 env\(safe-area-inset-left\);/);
    // The bars are opaque in both schemes, so the band and the header they meet are one colour.
    expect(css).toMatch(/^:root \{[^}]*--vc-bar-background: var\(--vc-chrome\);/m);

    expect(css).toContain('@media (hover: none), (pointer: coarse) {\n  input:not([type="checkbox"], [type="radio"], [type="file"]), textarea, select { font-size: 16px !important; }\n}');
    expect(css).toContain('@media (hover: none), (pointer: coarse) {\n  .composer-input { font-size: 16px; }\n');

    // iPhone and iPad take the full-bleed tile, with no points, at each size they ask for; 180 px is the default.
    expect(page).toContain('<link rel="apple-touch-icon" href="icons/apple-touch-icon-180.png">\n<link rel="apple-touch-icon" sizes="167x167" href="icons/apple-touch-icon-167.png">\n<link rel="apple-touch-icon" sizes="152x152" href="icons/apple-touch-icon-152.png">\n<link rel="apple-touch-icon" sizes="120x120" href="icons/apple-touch-icon-120.png">\n<meta name="apple-mobile-web-app-title" content="Volant Code">');

    for (const px of [180, 167, 152, 120]) {
      expect(size(`icons/apple-touch-icon-${px}.png`)).toEqual([px, px]);
      // Colour type 2 is RGB with no alpha: iOS fills a transparent icon's corners with black.
      expect(Buffer.from(PAGE_ASSETS[`icons/apple-touch-icon-${px}.png`]!.body, 'base64')[25]).toBe(2);
    }
  });

  it("leaves a reply's copy button out on a touch screen, where the text is copied as the system does, and keeps a code block's", () => {
    const css = stylesheet(PAGE_ASSETS['page.css']!.body);
    expect(css).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{\n(  (?:\/\*| {3})[^\n]*\n)*  \.code-block > \.copy \{ opacity: 1; align-items: center; justify-content: center; \}\n/);
    expect(css).toMatch(/\n\.code-block > \.copy \{[^}]*min-width: var\(--vc-target, auto\); min-height: var\(--vc-target, auto\);/);
    expect(css).toMatch(/@media \(hover: none\), \(pointer: coarse\) \{\n(  (?:\/\*| {3})[^\n]*\n)*  \.meta \.copy \{ display: none; \}\n/);
    // The hover rule a desktop uses is unchanged.
    expect(css).toContain('.code-block:hover > .copy, .reply:hover .meta .copy, .copy:focus-visible { opacity: 1; }');
    expect(css).not.toMatch(/\.meta \.copy::after/);
  });

  it('links the manifest from the page, with the theme colour, light first while the system is light, and has the worker keep every shell file the page loads', () => {
    const html = PAGE_ASSETS['index.html']!.body;

    // The tab icon: the set's favicon, with 16, 32 and 48 px, and its pixel-fitted 32 and 16 px PNGs.
    expect(html).toContain('<link rel="icon" href="favicon.ico" sizes="48x48">\n<link rel="icon" type="image/png" sizes="32x32" href="icons/icon-32.png">\n<link rel="icon" type="image/png" sizes="16x16" href="icons/icon-16.png">');
    const favicon = PAGE_ASSETS['favicon.ico']!;
    expect(favicon.mime).toBe('image/x-icon');
    expect(Buffer.from(favicon.body, 'base64')).toEqual(readFileSync(new URL('../../../../../assets/brand/pwa/favicon.ico', import.meta.url)));
    expect(html).toContain('<link rel="manifest" href="manifest.webmanifest">');
    // A browser takes the first theme-color whose media matches, so the light one comes first and Dark Modern's is the fallback.
    expect(html).toContain(`<meta name="theme-color" media="(prefers-color-scheme: light)" content="${lightBars}">\n<meta name="theme-color" content="${bars}">`);
    expect(html).not.toMatch(/\{\{(?!build)[^}]*\}\}/);
    expect(lightBars).not.toBe(bars);

    const worker = PAGE_ASSETS['sw.js']!.body;

    for (const name of ['page.js', 'page.css', 'theme.css', 'codicon.css', 'codicon.ttf']) {
      expect(worker).toContain(`"/page/${PAGE_ASSETS[name]!.hashed}"`);
    }

    for (const icon of ['favicon.ico', 'icons/icon-16.png', 'icons/icon-192.png', 'icons/maskable-512.png', 'icons/apple-touch-icon-180.png']) {
      expect(worker).toContain(`"/page/${icon}"`);
    }
    expect(worker).toContain('"/page/"');
    expect(PAGE_ASSETS['sw.js']!.mime).toBe('text/javascript; charset=utf-8');
    expect(PAGE_ASSETS['offline.html']).toBeUndefined();
  });

  it("paints the boot screen in the system's scheme before any file loads, then the page's stylesheets and script by their hashed names", () => {
    const html = PAGE_ASSETS['index.html']!.body;
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;

    // Inline, so the first paint has the right background in dark and light, with nothing loaded.
    expect(style).toContain(`html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; color-scheme: dark; background: ${bars}; }`);
    expect(style).toMatch(new RegExp(`@media \\(prefers-color-scheme: light\\) \\{\\n  html \\{ color-scheme: light; background: ${lightBars}; \\}`));
    expect(html.indexOf('<div id="boot"')).toBeLessThan(html.indexOf('<link rel="stylesheet"'));
    expect(html).toContain("<h2>The server is not reachable</h2>");
    // The boot script comes first, so it sees page.js or a stylesheet fail.
    expect(html.indexOf('<script>')).toBeLessThan(html.indexOf('<link rel="stylesheet"'));
    expect(html).toMatch(/<link rel="stylesheet" href="codicon-[0-9a-f]{16}\.css">\n<link rel="stylesheet" href="theme-[0-9a-f]{16}\.css">\n<link rel="stylesheet" href="page-[0-9a-f]{16}\.css">\n<script src="page-[0-9a-f]{16}\.js"><\/script>/);
  });
});
