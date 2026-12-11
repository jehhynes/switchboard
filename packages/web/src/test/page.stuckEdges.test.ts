import { describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { stylesheet } from './css.js';

const css = stylesheet(PAGE_ASSETS['page.css']!.body).replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, prelude, body]) => ({ selector: prelude!.replace(/^[\s\S]*@[^{]*$/, '').trim(), body: body! }));
/** The selectors inside the :is() of the rule that paints a hairline on `edge` ('before' above a box, 'after' below it) in the box's fill. */
const covered = (edge: 'before' | 'after', side: 'bottom' | 'top'): string[] => {
  const paints = (body: string) => /content: (?:''|"")/.test(body) && /position: absolute/.test(body) && /(?:^|[ ;])height: (?:1px|var\(--vc-hairline\))/.test(body) && body.includes('background: inherit');
  const rule = rules.find(({ selector, body }) => selector.startsWith(':is(') && selector.endsWith(`)::${edge}`) && body.includes(`inset: ${side === 'bottom' ? 'auto 0 100% 0' : '100% 0 auto 0'}`) && paints(body));

  expect(rule).toBeDefined();
  return rule!.selector.slice(4, -`)::${edge}`.length).split(/,\s*/);
};
/*
 * Boxes stuck to an edge with nothing scrolling past it, left out: the top bars, each alone in a box as tall as itself in a page that does not
 * scroll (shell.css), and a menu's scroll arrows, a fade drawn as a pseudo-element.
 */
const UNSCROLLED = ['.header, .list-header, .settings-head', '.menu.more-above::before', '.menu.more-below::after'];

describe('a box stuck to a scroller\'s edge', () => {
  it('paints its fill a hairline past the edge, so no device pixel of the content shows at a fractional scale', () => {
    const stuck = (side: 'top' | 'bottom') => rules.filter(({ selector, body }) => /position: sticky/.test(body) && new RegExp(`(?:^|[ ;])${side}: `).test(body) && !UNSCROLLED.includes(selector)).map(({ selector }) => selector);

    expect(stuck('top').length).toBeGreaterThan(2);
    expect(stuck('top').filter((selector) => !covered('before', 'bottom').includes(selector))).toEqual([]);
    expect(stuck('bottom').filter((selector) => !covered('after', 'top').includes(selector))).toEqual([]);
  });
});
