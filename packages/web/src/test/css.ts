import { PAGE_ASSETS } from '@switchboard/web';

/** The size scales' variables in shell.css (`--sb-space-*`, `--sb-radius-*`, `--sb-text-*`), the hairline (`--sb-hairline`) and the touch sizes (`--sb-target`, `--sb-target-small`), with their values. */
const SCALE = new Map([...PAGE_ASSETS['page.css']!.body.matchAll(/(--sb-(?:(?:space|radius|text)-\w+|hairline|target(?:-small)?)): ([^;]+);/g)].map((match) => [match[1]!, match[2]!]));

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

/** A stylesheet's text flattened, with each use of a size scale's, the hairline's or a touch size's variable written as its value (a touch size only where it has no
 * fallback, so inside a touch block), as the tests that read rules read it. */
export function stylesheet(css: string): string {
  const value = (name: string): string => {
    const found = SCALE.get(name);

    if (found === undefined) throw new Error(`${name} is not on a scale in shell.css`);
    return found;
  };

  return flatten(css).replace(/calc\(-1 \* var\((--sb-(?:(?:space|radius|text)-\w+|hairline))\)\)/g, (_call, name: string) => `-${value(name)}`).replace(/var\((--sb-(?:(?:space|radius|text)-\w+|hairline|target(?:-small)?))\)/g, (_call, name: string) => value(name));
}
