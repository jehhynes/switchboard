import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_ASSETS } from '@volant/web';
import { stylesheet } from './css.js';

const css = stylesheet(PAGE_ASSETS['page.css']!.body).replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = readFileSync(join(__dirname, '../tokens.css'), 'utf8');
/** Every rule of page.css, nested ones written flat, with its selector list (an at-rule's prelude left out) and its declarations. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, prelude, body]) => ({ selectors: prelude!.replace(/^[\s\S]*@[^{]*$/, '').trim().split(/,(?![^()]*\))/).map((one) => one.trim()), body: body! }));
/** A selector whose subject is an icon: a codicon, an SVG or source logo, a file icon, a row's mark or comment, or a provider's mark. */
const ICON = /(?:\.codicon|\bsvg|\.source-logo|\.file-icon|-icon|\.mark|\.comment|\.provider|-mark)(?:[.:[][^ >+~]*)?$/;

/*
 * Segoe UI's metrics, as Chromium 155 reads the Windows 11 font (units of 2048 to the em): ascent 2210, descent 514, cap height 1434. Its line
 * box centres 0.065 em above its capitals; "Volant UI" overrides its ascent and descent so the line box centres on them.
 */
const SEGOE = { ascent: 2210 / 2048, descent: 514 / 2048, cap: 1434 / 2048 };

describe('an icon beside text', () => {
  const faces = [...tokens.matchAll(/@font-face \{([^}]*)\}/g)].map(([, body]) => body!).filter((body) => body.includes('font-family: "Volant UI"'));

  it('draws the page text in Segoe UI with a line box centred on its capitals, keeping its line height', () => {
    // Before Segoe WPC and Segoe UI, after the Apple system fonts, whose line box already centres on their capitals.
    expect(/--vc-font: ([^;]+);/.exec(tokens)![1]!.split(', ')).toEqual(['-apple-system', 'BlinkMacSystemFont', '"Volant UI"', '"Segoe WPC"', '"Segoe UI"', 'system-ui', '"Ubuntu"', '"Droid Sans"', 'sans-serif']);
    expect(faces.length).toBeGreaterThan(0);
    for (const face of faces) {
      const ascent = Number(/ascent-override: ([\d.]+)%/.exec(face)![1]) / 100;
      const descent = Number(/descent-override: ([\d.]+)%/.exec(face)![1]) / 100;

      expect(face).toMatch(/src: local\("Segoe UI(?: [A-Z][a-z]+)*"\)/);
      expect(face).toContain('line-gap-override: 0%');
      // The line box's centre, (ascent - descent) / 2 above the baseline, is the capitals' centre within 0.005 em.
      expect(Math.abs((ascent - descent) / 2 - SEGOE.cap / 2)).toBeLessThan(0.005);
      // Chromium rounds the ascent and descent to whole pixels apart, so an inline box's height and the normal line height, their sum, stay
      // Segoe UI's at the page's text sizes from 11 to 24 px; at 10 px it is 1 px less.
      for (const size of [11, 12, 13, 14, 16, 20, 24]) expect(Math.round(ascent * size) + Math.round(descent * size)).toBe(Math.round(SEGOE.ascent * size) + Math.round(SEGOE.descent * size));
    }
  });

  it('has a face for every weight and style the page draws, the one Windows picks for plain Segoe UI, so none is synthesized', () => {
    const faceOf = (weight: number, italic: boolean) => faces.find((face) => {
      const [low, high = low] = /font-weight: (\d+)(?: (\d+))?;/.exec(face)!.slice(1).filter(Boolean).map(Number);

      return weight >= low! && weight <= high! && face.includes('font-style: italic') === italic;
    });
    const covers = (weight: number, italic: boolean) => faceOf(weight, italic) !== undefined;
    // Windows draws Segoe UI's 500 in its Semibold and 800 and 900 in its Black.
    const native: [number, string][] = [[300, 'Segoe UI Light'], [350, 'Segoe UI Semilight'], [400, 'Segoe UI'], [500, 'Segoe UI Semibold'], [600, 'Segoe UI Semibold'], [700, 'Segoe UI Bold'], [800, 'Segoe UI Black'], [900, 'Segoe UI Black']];

    for (const [weight, name] of native) {
      expect(faceOf(weight, false)).toContain(`local("${name}")`);
      expect(faceOf(weight, true)).toContain(`local("${name} Italic")`);
    }
    const weights = [...new Set([400, ...[...PAGE_ASSETS['page.css']!.body.matchAll(/--vc-weight-[\w-]+: (\d+)/g)].map(([, weight]) => Number(weight))])];

    expect(weights.length).toBeGreaterThan(2);
    expect(weights.flatMap((weight) => [false, true].filter((italic) => !covers(weight, italic)).map((italic) => `${weight}${italic ? ' italic' : ''}`))).toEqual([]);
  });

  it('centres every icon by its row or line, never by an offset of its own', () => {
    // No rule moves an icon off the centre its row gives it: no baseline offset, nudge or shift.
    const nudged = rules.filter(({ selectors, body }) => selectors.every((one) => ICON.test(one)) && (/vertical-align:|translate|text-box/.test(body) || (/position: relative/.test(body) && /(?:^|[ ;])top:/.test(body)) || /margin-top: (?!calc\(\(1lh - )/.test(body.replace(/margin-top: [^;]+; (?=margin-top: calc\(\(1lh - )/, ''))));

    expect(nudged.map(({ selectors }) => selectors.join(', '))).toEqual([]);
    // No text is trimmed or nudged to meet an icon either.
    expect(css).not.toContain('text-box');
    expect(rules.filter(({ body }) => /position: relative/.test(body) && /(?:^|[ ;])top: -?[0-3](?:\.\d+)?px/.test(body)).map(({ selectors }) => selectors.join(', '))).toEqual([]);
  });

  it('centres the items of a list row\'s lines, texts and icons alike', () => {
    expect(rules.filter(({ selectors, body }) => selectors.some((one) => /\.row-(?:line|details|head)\b/.test(one)) && /align-self: (?!center|stretch)/.test(body)).map(({ selectors }) => selectors.join(', '))).toEqual([]);
  });
});
