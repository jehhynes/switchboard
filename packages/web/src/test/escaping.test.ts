import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The page's code (`src/**/*.ts` and `*.tsx`) builds no HTML strings outside the Markdown renderer, so JSX escapes every text and attribute it
// draws (architecture.md § Web page); the renderer's `Markup` is the one trusted markup.
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const RULES: Array<[string, RegExp]> = [
  ['sets innerHTML', /\binnerHTML\b/],
  ['sets outerHTML', /\bouterHTML\s*=(?!=)/],
  ['calls insertAdjacentHTML', /\binsertAdjacentHTML\b/],
  ['uses dangerouslySetInnerHTML', /\bdangerouslySetInnerHTML\b/],
  ['calls createContextualFragment', /\bcreateContextualFragment\b/],
  ['calls document.write', /\bdocument\.write(ln)?\b/],
  ['calls setHTMLUnsafe or parseHTMLUnsafe', /\b(setHTMLUnsafe|parseHTMLUnsafe)\b/],
  ['uses DOMParser', /\bDOMParser\b/],
  ['sets srcdoc', /\bsrcdoc\b/i],
  ['imports escape', /import\s*\{[^}]*\bescape\b[^}]*\}\s*from/],
  ['casts to Markup', /\bas\s+(?:unknown\s+as\s+)?Markup\b/],
  ['makes a Markup', /\bnew\s+Markup\b|Object\.create\(\s*Markup\b/],
];

/** What a file breaks of the rules. */
const broken = (text: string): string[] => RULES.flatMap(([rule, pattern]) => (pattern.test(text) ? [rule] : []));
/**
 * The exceptions: `trusted` parses the Markdown renderer's `Markup`, never the server's or the operator's text, into nodes; markdown.ts makes
 * each `Markup`.
 */
const ALLOWED: Record<string, string[]> = { 'markdown/trusted.tsx': ['sets innerHTML'], 'markdown/markdown.ts': ['makes a Markup'] };

describe('escaping by default', () => {
  const parts = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .map((name) => name.replaceAll('\\', '/'))
    .filter((name) => /\.tsx?$/.test(name) && !name.endsWith('.d.ts') && !/(^|\/)test\//.test(name));

  it('covers the Preact parts and the modules', () => {
    expect(parts).toContain('conversation/attachments.tsx');
    expect(parts).toContain('files/localLinks.ts');
  });

  it('finds each way to put an HTML string in the page', () => {
    expect(broken("host.innerHTML = '<b>'; el.outerHTML = x; el.insertAdjacentHTML('beforeend', x); <div dangerouslySetInnerHTML={x} />")).toEqual([
      'sets innerHTML',
      'sets outerHTML',
      'calls insertAdjacentHTML',
      'uses dangerouslySetInnerHTML',
    ]);
    expect(broken("range.createContextualFragment(x); document.writeln(x); import { escape, renderMarkdown } from './markdown.js';")).toEqual([
      'calls createContextualFragment',
      'calls document.write',
      'imports escape',
    ]);
    expect(broken("el.setHTMLUnsafe(x); new DOMParser().parseFromString(x, 'text/html'); <iframe srcDoc={x} />")).toEqual([
      'calls setHTMLUnsafe or parseHTMLUnsafe',
      'uses DOMParser',
      'sets srcdoc',
    ]);
    expect(broken("const m = x as unknown as Markup; const n = y as Markup; new Markup(k, x); Object.create(Markup.prototype);")).toEqual(['casts to Markup', 'makes a Markup']);
    expect(broken('<span class="attachment-name">{file.name}</span>')).toEqual([]);
    // Reading a drawn node's HTML, as an artifact's new window does, sets no markup.
    expect(broken('const html = page.documentElement.outerHTML; if (el.outerHTML === x) {}')).toEqual([]);
  });

  it('finds no HTML string and no Markup made outside the Markdown renderer', () => {
    expect(parts.flatMap((name) => broken(readFileSync(join(SRC, name), 'utf8')).filter((rule) => !(ALLOWED[name] ?? []).includes(rule)).map((rule) => `${name} ${rule}`))).toEqual([]);
    expect(broken(readFileSync(join(SRC, 'markdown/trusted.tsx'), 'utf8'))).toEqual(['sets innerHTML']);
    expect(broken(readFileSync(join(SRC, 'markdown/markdown.ts'), 'utf8'))).toEqual(['makes a Markup']);
  });
});
