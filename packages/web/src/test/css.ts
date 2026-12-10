import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The size variables tokens.css declares (bases, roles, and the touch sizes from its touch block), with their values as written. */
const SIZES = new Map([...readFileSync(join(__dirname, '../tokens.css'), 'utf8').matchAll(/(--vc-[\w-]+): ([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]));

/** theme.css's tint strength (--vc-tint), as a percentage. */
const TINT = Number(/--vc-tint: ([\d.]+)%;/.exec(readFileSync(join(__dirname, '../theme.css'), 'utf8'))![1]);

/** A px length's text, as a browser writes it. */
const px = (value: number): string => `${Math.round(value * 1000) / 1000}px`;

/**
 * `text` with each size variable written as its value and each calc(), min() or max() of px lengths and numbers computed, innermost first.
 * Anything else (a percentage, env(), another variable) stays as written, and so does the call around it.
 */
export function resolveSizes(text: string): string {
  let out = text;

  for (let pass = 0; pass < 20; pass++) {
    const next = out
      .replace(/var\((--vc-[\w-]+)\)/g, (call, name: string) => SIZES.get(name) ?? call)
      // A tint, a ratio of --vc-tint, as the percentage it computes to.
      .replace(/calc\(var\(--vc-tint\) \* ([\d.]+) \/ ([\d.]+)\)/g, (_call, over: string, under: string) => `${Math.round(((TINT * Number(over)) / Number(under)) * 1000) / 1000}%`)
      .replace(/var\(--vc-tint\)/g, `${TINT}%`)
      // A product of a px length inside a longer calc(), such as calc(4px * 3 + var(--vc-end)).
      .replace(/(?<![\w.-])(-?[\d.]+)px \* (-?[\d.]+)(?: \/ ([\d.]+))?(?![\d.]| \*)/g, (_product, length: string, factor: string, divisor?: string) => px((Number(length) * Number(factor)) / Number(divisor ?? 1)))
      .replace(/calc\(([^()]*)\)/g, (call, body: string) => {
        if (!/^[\d.\s*/+-]*(?:px[\d.\s*/+-]*)*$/.test(body) || !/\d/.test(body)) return call;
        const value = Function(`return (${body.replace(/px/g, '')});`)() as number;

        return /px/.test(body) ? px(value) : String(value);
      })
      .replace(/\b(min|max)\(([^()]*)\)/g, (call, fn: string, body: string) => {
        const parts = body.split(',').map((part) => part.trim());

        if (!parts.every((part) => /^-?[\d.]+px$/.test(part))) return call;
        return px(Math[fn as 'min' | 'max'](...parts.map((part) => parseFloat(part))));
      });

    if (next === out) return out;
    out = next;
  }
  return out;
}

/** The index past the comment or string that starts at `at`, or `at` when none does. */
function skip(css: string, at: number): number {
  if (css.startsWith('/*', at)) return css.indexOf('*/', at + 2) + 2;
  if (css[at] === '"' || css[at] === "'") return css.indexOf(css[at]!, at + 1) + 1;
  return at;
}

/** The index of the next `{` or `;` at this level from `from`, past comments and strings, or -1. */
function nextStop(css: string, from: number): number {
  for (let at = from; at < css.length; at++) {
    const past = skip(css, at);

    if (past !== at) at = past - 1;
    else if (css[at] === '{' || css[at] === ';') return at;
  }
  return -1;
}

/** The index of the `}` that closes the block opened at `open`. */
function closing(css: string, open: number): number {
  let depth = 0;

  for (let at = open; at < css.length; at++) {
    const past = skip(css, at);

    if (past !== at) at = past - 1;
    else if (css[at] === '{') depth++;
    else if (css[at] === '}' && --depth === 0) return at;
  }
  throw new Error('a block in the stylesheet is not closed');
}

const withoutComments = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '');

/** A rule's declarations and its nested rules, in order. */
function items(body: string): ({ declaration: string } | { prelude: string; body: string })[] {
  const found: ({ declaration: string } | { prelude: string; body: string })[] = [];

  for (let at = 0; ; ) {
    const stop = nextStop(body, at);
    const text = withoutComments(body.slice(at, stop === -1 ? body.length : stop)).trim();

    if (stop === -1 || body[stop] === ';') {
      if (text !== '') found.push({ declaration: text });
      if (stop === -1) return found;
      at = stop + 1;
    } else {
      const close = closing(body, stop);

      found.push({ prelude: text, body: body.slice(stop + 1, close) });
      at = close + 1;
    }
  }
}

/**
 * A nested rule written as the flat rules it stands for, one a line: `&` becomes the parent's selector, and a nested @media wraps the parent.
 * It refuses the two shapes that would need more than that: a declaration after a nested rule, which the browser applies after it, and `&`
 * under a selector list, which stands for the whole list.
 */
function expand(selector: string, body: string): string[] {
  const own = items(body);
  const firstNested = own.findIndex((item) => !('declaration' in item));

  if (firstNested >= 0 && own.slice(firstNested).some((item) => 'declaration' in item)) throw new Error(`${selector} has a declaration after a nested rule`);

  let outside = selector;

  while (/\([^()]*\)/.test(outside)) outside = outside.replace(/\([^()]*\)/g, '');
  if (firstNested >= 0 && outside.includes(',')) throw new Error(`${selector} is a selector list with nested rules`);

  const declarations = own.flatMap((item) => ('declaration' in item ? [item.declaration] : []));
  const rules = declarations.length > 0 ? [`${selector} { ${declarations.join('; ')}; }`] : [];

  for (const item of own) {
    if ('declaration' in item) continue;
    if (item.prelude.startsWith('@')) rules.push(`${item.prelude} { ${expand(selector, item.body).join(' ')} }`);
    else rules.push(...expand(item.prelude.replaceAll('&', selector), item.body));
  }
  return rules;
}

/** A stylesheet with its nested rules written flat, as the tests that read rules by their selectors read it; the rest is unchanged. */
export function flatten(css: string): string {
  let out = '';

  for (let at = 0; ; ) {
    const stop = nextStop(css, at);

    if (stop === -1) return out + css.slice(at);
    if (css[stop] === ';') {
      out += css.slice(at, stop + 1);
      at = stop + 1;
      continue;
    }
    const close = closing(css, stop);
    const head = css.slice(at, stop);
    const prelude = withoutComments(head).trim();
    const body = css.slice(stop + 1, close);

    if (prelude.startsWith('@media') || prelude.startsWith('@supports') || prelude.startsWith('@container')) out += head + '{' + flatten(body) + '}';
    else if (prelude.startsWith('@') || !withoutComments(body).includes('{')) out += css.slice(at, close + 1);
    else {
      const leading = /^(?:\s|\/\*[\s\S]*?\*\/)*/.exec(head)![0];

      out += leading + expand(prelude, body).join('\n' + /[ \t]*$/.exec(leading)![0]);
    }
    at = close + 1;
  }
}

/** A stylesheet's text flattened, with its size variables and tints written as their values and their arithmetic computed (resolveSizes), as the tests that read rules read it. */
export function stylesheet(css: string): string {
  return resolveSizes(flatten(css));
}
