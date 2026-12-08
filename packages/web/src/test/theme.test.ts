import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@switchboard/web';

/** The theme copy's variables in its default (Dark Modern) block and in its light (Light Modern) block. */
function blocks(): { dark: Map<string, string>; light: Map<string, string> } {
  const css = PAGE_ASSETS['theme.css']!.body;
  const start = css.indexOf('@media (prefers-color-scheme: light)');
  const read = (text: string) => new Map([...text.matchAll(/(--sb-[\w.-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]));

  expect(start).toBeGreaterThan(0);
  return { dark: read(css.slice(0, start)), light: read(css.slice(start)) };
}

/** The declarations of every light `:root` block of the page's stylesheets. */
const lightRoots = (css: string): string => [...css.matchAll(/@media \(prefers-color-scheme: light\) \{\s*:root \{([^}]*)\}/g)].map((match) => match[1]!).join(' ');

/** A #rgb, #rrggbb or #rrggbbaa colour's relative luminance over `under`, by WCAG 2. */
function luminance(colour: string, under = '#ffffff'): number {
  const channels = (hex: string) => {
    const digits = hex.slice(1).length === 3 ? [...hex.slice(1)].map((digit) => digit + digit).join('') : hex.slice(1);

    return [0, 2, 4, 6].map((at) => (digits.length > at ? parseInt(digits.slice(at, at + 2), 16) : 255));
  };
  const [r, g, b, a] = channels(colour);
  const base = channels(under);
  const linear = (value: number, index: number) => {
    const blended = ((value * a!) / 255 + base[index]! * (1 - a! / 255)) / 255;

    return blended <= 0.03928 ? blended / 12.92 : ((blended + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * linear(r!, 0) + 0.7152 * linear(g!, 1) + 0.0722 * linear(b!, 2);
}

/** A #rrggbb colour as Viénot, Brettel and Mollon (1999) simulate it for protanopia or deuteranopia, or as it is, in CIELAB (D65). */
function lab(colour: string, vision: 'normal' | 'protanopia' | 'deuteranopia' = 'normal'): [number, number, number] {
  const simulate = {
    normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    protanopia: [[0.11238, 0.88762, 0], [0.11238, 0.88762, 0], [0.00401, -0.00401, 1]],
    deuteranopia: [[0.29275, 0.70725, 0], [0.29275, 0.70725, 0], [-0.02234, 0.02234, 1]],
  }[vision];
  const linear = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  const [r, g, b] = simulate.map((row) => Math.min(1, Math.max(0, row[0]! * linear[0]! + row[1]! * linear[1]! + row[2]! * linear[2]!)));
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const [x, y, z] = [(0.4124 * r! + 0.3576 * g! + 0.1805 * b!) / 0.95047, 0.2126 * r! + 0.7152 * g! + 0.0722 * b!, (0.0193 * r! + 0.1192 * g! + 0.9505 * b!) / 1.08883];

  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** A #rrggbb colour's hue in degrees. */
function hue(colour: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16));
  const high = Math.max(r!, g!, b!);
  const range = high - Math.min(r!, g!, b!);
  const sector = high === r ? ((g! - b!) / range + 6) % 6 : high === g ? (b! - r!) / range + 2 : (r! - g!) / range + 4;

  return sector * 60;
}

/** A colour with alpha laid over an opaque `under`, as #rrggbb. */
function over(colour: string, under: string): string {
  const digits = (hex: string) => (hex.slice(1).length === 3 ? [...hex.slice(1)].map((digit) => digit + digit).join('') : hex.slice(1));
  const rgba = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(colour);
  const top = rgba === null ? digits(colour) : [1, 2, 3].map((at) => Number(rgba[at]).toString(16).padStart(2, '0')).join('') + Math.round(Number(rgba[4]) * 255).toString(16).padStart(2, '0');
  const base = digits(under);
  const alpha = top.length === 8 ? parseInt(top.slice(6, 8), 16) / 255 : 1;

  return `#${[0, 2, 4].map((at) => Math.round(parseInt(top.slice(at, at + 2), 16) * alpha + parseInt(base.slice(at, at + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0')).join('')}`;
}

/** Text's contrast on a background, either of which may be translucent: the background over `under`, the text over that. */
function contrast(text: string, background: string, under = '#ffffff'): number {
  const surface = over(background, under);
  const [high, low] = [luminance(over(text, surface)), luminance(surface)].sort((x, y) => y - x);

  return (high! + 0.05) / (low! + 0.05);
}

describe('the theme copy', () => {
  it('sets every dark variable again for the light scheme, and only those', () => {
    const { dark, light } = blocks();
    const colours = [...dark.keys()].filter((name) => !/font/.test(name));

    expect(colours.length).toBeGreaterThan(60);
    expect([...light.keys()].sort()).toEqual(colours.sort());
    expect(light.get('--sb-chrome')).toBe('#FAFAFD');
    expect(light.get('--sb-foreground')).toBe('#202020');
  });

  it('switches with the operating system, 2026 Dark being the default', () => {
    const css = PAGE_ASSETS['theme.css']!.body;

    expect(css.indexOf(':root {')).toBeLessThan(css.indexOf('@media (prefers-color-scheme: light)'));
    expect(css).toMatch(/^:root \{[^}]*color-scheme: dark;/m);
    expect(css).toMatch(/@media \(prefers-color-scheme: light\) \{\s*:root \{[^}]*color-scheme: light;/);
  });

  it('keeps text and marks readable on the side bar and the editor in both schemes', () => {
    for (const [scheme, colours] of Object.entries(blocks())) {
      for (const surface of ['--sb-chrome', '--sb-content']) {
        for (const text of ['--sb-foreground', '--sb-muted', '--sb-error', '--sb-warning', '--sb-link', '--sb-success', '--sb-failed']) {
          expect(contrast(colours.get(text)!, colours.get(surface)!), `${text} on ${surface} in ${scheme}`).toBeGreaterThanOrEqual(4.5);
        }
      }

      expect(contrast(colours.get('--sb-button-foreground')!, colours.get('--sb-button')!), `button in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--sb-placeholder')!, colours.get('--sb-input')!), `placeholder in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      // 2026's selections are translucent, so each is read over what it lies on: the list over the editor's colour, a menu over its own.
      expect(contrast(colours.get('--sb-selection-foreground')!, colours.get('--sb-selection')!, colours.get('--sb-content')), `selected row in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--sb-foreground')!, colours.get('--sb-menu-selection')!, colours.get('--sb-raised')), `menu row in ${scheme}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("draws the console's terminal on the editor's background, with readable text, selection and cursor, in both schemes", () => {
    for (const [scheme, colours] of Object.entries(blocks())) {
      const background = colours.get('--sb-terminal-background')!;

      expect(background, scheme).toBe(colours.get('--sb-content'));
      expect(contrast(colours.get('--sb-terminal-foreground')!, background), `text in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--sb-terminal-foreground')!, colours.get('--sb-terminal-selection')!, background), `selected text in ${scheme}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(colours.get('--sb-terminal-cursor')!, background), `cursor in ${scheme}`).toBeGreaterThanOrEqual(3);
    }

    // VS Code's light terminal palette: its white is a mid grey, so white text stays visible on a light background.
    expect(blocks().light.get('--sb-terminal-white')).toBe('#555555');
  });

  it('gives row stripes status colours that show on every row background and stay apart in hue, lightness and with protanopia or deuteranopia', () => {
    const theme = PAGE_ASSETS['theme.css']!.body;
    const page = PAGE_ASSETS['page.css']!.body;
    const start = theme.indexOf('@media (prefers-color-scheme: light)');
    const status = (text: string) => new Map([...text.matchAll(/--sb-status-(\w+): (#[0-9A-Fa-f]{6});/g)].map((match) => [match[1]!, match[2]!]));
    const pageLight = lightRoots(page);
    const { dark, light } = blocks();
    const schemes = {
      // The list lies on the editor's colour; its hover and selection are translucent over it.
      dark: { status: status(theme.slice(0, start)), backgrounds: [dark.get('--sb-content')!, dark.get('--sb-hover')!, dark.get('--sb-selection')!].map((one) => over(one, dark.get('--sb-content')!)) },
      light: { status: status(theme.slice(start)), backgrounds: [light.get('--sb-content')!, light.get('--sb-hover')!, /--sb-row-selected: (#[0-9A-Fa-f]{6,8});/.exec(pageLight)?.[1] ?? light.get('--sb-selection')!].map((one) => over(one, light.get('--sb-content')!)) },
    };

    // The dark selected row is the list's selection colour; the light one is the page's own.
    expect(page).toMatch(/^:root \{[^}]*--sb-row-selected: var\(--sb-selection\);/m);

    for (const [scheme, { status: colours, backgrounds }] of Object.entries(schemes)) {
      expect([...colours.keys()].sort(), scheme).toEqual(['error', 'turn', 'warning']);
      const [warning, error, turn] = [colours.get('warning')!, colours.get('error')!, colours.get('turn')!];

      for (const [name, colour] of colours) {
        for (const background of backgrounds) {
          expect(contrast(colour, background), `${name} on ${background} in ${scheme}`).toBeGreaterThanOrEqual(3);
        }
      }

      // Amber, red and blue.
      expect(hue(warning), `warning in ${scheme}`).toBeGreaterThanOrEqual(40);
      expect(hue(warning), `warning in ${scheme}`).toBeLessThanOrEqual(55);
      expect(Math.min(hue(error), 360 - hue(error)), `error in ${scheme}`).toBeLessThanOrEqual(10);
      expect(hue(turn), `turn in ${scheme}`).toBeGreaterThanOrEqual(200);
      expect(hue(turn), `turn in ${scheme}`).toBeLessThanOrEqual(220);
      // Warning is clearly lighter than error, so the two differ where their hues do not.
      expect(lab(warning)[0] - lab(error)[0], `lightness in ${scheme}`).toBeGreaterThanOrEqual(20);

      for (const vision of ['protanopia', 'deuteranopia'] as const) {
        for (const [a, b] of [[warning, error], [warning, turn], [error, turn]] as const) {
          const [p, q] = [lab(a, vision), lab(b, vision)];

          expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), `${a} and ${b} with ${vision} in ${scheme}`).toBeGreaterThanOrEqual(25);
        }
      }
    }

    for (const tone of ['warning', 'error', 'turn']) {
      expect(page).toContain(`.row.stripe-${tone}::before { background: var(--sb-status-${tone}); }`);
      expect(page).toContain(`.sliver > .stripe-${tone} { background: var(--sb-status-${tone}); }`);
    }

    // Returned's outline and fill take the warning status colour; warning text keeps the readable editorWarning colour.
    expect(page).toContain('.row-line .pill.returned { border-color: var(--sb-status-warning); background: color-mix(in srgb, var(--sb-status-warning) 18%, transparent); color: var(--sb-warning); }');
    expect(page).toContain('.row-details .row-detail.warning { color: var(--sb-warning); }');

    // A row's waiting questions: the question icon in the warning text colour, no fill, 3:1 or more on every row background and kept out of a
    // dimmed row's opacity.
    expect(page).toContain('.row-head .questions { flex: none; align-self: center; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; border-radius: 3px; color: var(--sb-warning); cursor: pointer; }');
    expect(page).toContain('.row-head .questions:hover { background: var(--sb-toolbar-hover); }');
    expect(page).toContain('.row.dim > :not(.row-head), .row.dim > .row-head > :not(.questions) { opacity: 0.6; }');
    for (const [scheme, { backgrounds }] of Object.entries(schemes)) {
      const warning = (scheme === 'dark' ? dark : light).get('--sb-warning')!;

      const hover = (scheme === 'dark' ? dark : light).get('--sb-toolbar-hover')!;

      for (const background of backgrounds) {
        expect(contrast(warning, background), `editorWarning on ${background} in ${scheme}`).toBeGreaterThanOrEqual(3);
        // Under the indicator's own hover fill too.
        expect(contrast(warning, over(hover, background)), `editorWarning on ${hover} over ${background} in ${scheme}`).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("draws the page's own colours, its surfaces and the composer's light fill from variables that follow the scheme", () => {
    const css = PAGE_ASSETS['page.css']!.body;
    const light = lightRoots(css);

    for (const name of ['--sb-source-off', '--sb-composer-background']) {
      expect(light, name).toContain(`${name}:`);
    }
    // The surfaces take the side bar's colour, which follows the scheme, so light needs none of its own.
    expect(css).toMatch(/(^|\n):root \{[^}]*--sb-chat-background: var\(--sb-chrome\);/);
    expect(css).toMatch(/(^|\n):root \{[^}]*--sb-bar-background: var\(--sb-chrome\);/);
    expect(light).not.toMatch(/--sb-(chat|bar)-background: (?!var\(--sb-chrome\);)/);

    expect(css).not.toMatch(/#f0f6fc;\s*\}|#a371f7 18%/);
    // A link's colour comes with its view for each scheme.
    expect(css).toContain('.link-color { --link-color: var(--link-dark); }');
    expect(css).toContain('@media (prefers-color-scheme: light) { .link-color { --link-color: var(--link-light); } }');
    // So do a source kind's logo colour and key colour, from its declaration.
    expect(css).toContain('@media (prefers-color-scheme: light) { .source-color { --source-color: var(--source-light); } }');
    expect(css).toContain('@media (prefers-color-scheme: light) { .key-color { --key-color: var(--key-light); } }');
    expect(css).toMatch(/\.main \{[^}]*background: var\(--sb-chat-background\)/);
    expect(css).toMatch(/\.row\.selected \{[^}]*background: var\(--sb-row-selected\)/);
    expect(css).toMatch(/\.header \{[^}]*background: var\(--sb-bar-background\)/);
    // The tab strip is a shade of the surface under it, in both schemes, and the chosen tab is that surface.
    expect(css).toMatch(/\.tabs \{[^}]*background: var\(--sb-tab-strip\)/);
    expect(css).toMatch(/--sb-tab-strip: color-mix\(in srgb, var\(--sb-tab-surface\), #000 var\(--sb-tab-shade\)\)/);
    expect(css).toMatch(/\.tab\.selected \{[^}]*background: var\(--sb-tab-surface\)/);
    expect(light).toContain('--sb-tab-shade:');
    // The line between tabs has its own colour in light, where the panel border is lost on the strip.
    expect(light).toContain('--sb-tab-divider: #CBCCD1;');
    expect(css).toMatch(/\.tab \{[^}]*border-right: 1px solid var\(--sb-tab-divider\);/);
    // The column's strip starts at its top with no band above, its tabs at their own height, the chosen tab's top edge one pixel down, in the accent.
    expect(css).toMatch(/\.detail-head \{[^}]*align-items: flex-start;[^}]*padding-top: 1px;/);
    expect(css).not.toMatch(/\.detail-head \{[^}]*min-height/);
    expect(css).not.toMatch(/\.detail-head \.tab \{/);
    expect(css).toMatch(/\.tab \{[^}]*height: 35px;[^}]*border-top: 1px solid transparent;/);
    expect(css).toMatch(/\.tab\.selected \{[^}]*border-top-color: var\(--sb-tab-accent\);/);
    // The tabs are one group: only More and the maximize button sit apart, at the strip's end, with no border of their own, so the last tab's
    // right border is the one line before them whether or not they touch it; no tab is pushed there or borders its left.
    expect(css).toMatch(/\.tab-more \{[^}]*margin-left: auto;/);
    expect(css).toMatch(/\.tab-more > \.tab \{[^}]*border-right: none;/);
    expect(css).not.toMatch(/tab-more[^{]*\{[^}]*border-left/);
    expect(css).toMatch(/\.tab\.panel-max \{[^}]*margin-left: auto;[^}]*border-right: none;/);
    expect(css).not.toMatch(/\.tab\.panel-max \{[^}]*border-left/);
    expect(css).toContain('.tab-more + .tab.panel-max { margin-left: 0; }');
    expect(css).not.toMatch(/\.tab\.push|\.tab:is\(\[data-tab="console"\]|\.tab\.(?:changes-tab|diff-tab\.selected) \{[^}]*(?:border-left|margin-left)/);
    // The console's typing border is drawn inside its own box, dimmed, on all four sides, above xterm.js's layers.
    expect(css).toMatch(/\.console \{[^}]*position: relative;[^}]*isolation: isolate;/);
    expect(css).toMatch(/\.console\.typing::after \{[^}]*inset: 0;[^}]*z-index: var\(--sb-z-terminal-ring\);[^}]*border: 1px solid color-mix\(in srgb, var\(--sb-focus\) 45%, transparent\);/);
    expect(css).not.toMatch(/\.console\.typing \{[^}]*outline/);
  });

  it("tints our messages' bubble with Modern's button blue, not 2026's grey-teal, readable in both schemes", () => {
    const css = PAGE_ASSETS['page.css']!.body;
    const { dark, light } = blocks();

    // light-dark() follows theme.css's color-scheme, which follows the operating system's setting.
    expect(css).toContain('--sb-message-bubble: color-mix(in srgb, light-dark(#005fb8, #0078d4) 15%, transparent);');
    expect(PAGE_ASSETS['theme.css']!.body).toMatch(/@media \(prefers-color-scheme: light\) \{[^@]*color-scheme: light;/);
    // 15% of the blue over the conversation's side bar colour, under the foreground.
    expect(contrast(dark.get('--sb-foreground')!, '#0078d426', dark.get('--sb-chrome')!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(light.get('--sb-foreground')!, '#005fb826', light.get('--sb-chrome')!)).toBeGreaterThanOrEqual(4.5);
  });

  it("makes content the scheme's deepest colour, the editor's, and the conversation and bars the side bar's, as VS Code's 2026 themes do", () => {
    const css = PAGE_ASSETS['page.css']!.body;
    const { dark: darkColours, light: lightColours } = blocks();

    expect(css).toMatch(/(^|\n):root \{[^}]*--sb-chat-background: var\(--sb-chrome\);/);
    expect(css).toMatch(/(^|\n):root \{[^}]*--sb-bar-background: var\(--sb-chrome\);/);
    expect(css).toContain('.detail { --sb-tab-surface: var(--sb-content); }');
    expect(css).toMatch(/#root\.wide > \.detail \{[^}]*background: var\(--sb-content\)/);
    expect(css).toMatch(/\.side \{[^}]*background: var\(--sb-content\)/);
    expect(css).toMatch(/\.main \{[^}]*background: var\(--sb-chat-background\)/);
    // 2026 Dark and 2026 Light.
    expect([darkColours.get('--sb-content'), darkColours.get('--sb-chrome')]).toEqual(['#121314', '#191A1B']);
    expect([lightColours.get('--sb-content'), lightColours.get('--sb-chrome')]).toEqual(['#FFFFFF', '#FAFAFD']);
  });

  it("gives light its 2026 Light surfaces: content white, the conversation and its bars grey, and a selected row of its own that shows and stays readable", () => {
    const css = PAGE_ASSETS['page.css']!.body;
    const light = lightRoots(css);
    const { light: colours } = blocks();
    const white = colours.get('--sb-content')!;
    const selected = /--sb-row-selected: (#[0-9A-Fa-f]{6});/.exec(light)?.[1] ?? '';

    // The conversation and its bars keep the side bar's colour, the scheme's grey.
    expect(css).toMatch(/(^|\n):root \{[^}]*--sb-chat-background: var\(--sb-chrome\);/);
    expect(css).toMatch(/(^|\n):root \{[^}]*--sb-bar-background: var\(--sb-chrome\);/);
    expect(light).not.toMatch(/--sb-(chat|bar)-background: (?!var\(--sb-chrome\);)/);
    expect(white).toBe('#FFFFFF');
    expect(contrast(selected, white)).toBeGreaterThan(1.2);

    for (const text of ['--sb-foreground', '--sb-selection-foreground']) {
      expect(contrast(colours.get(text)!, selected), text).toBeGreaterThanOrEqual(4.5);
    }
  });
});
