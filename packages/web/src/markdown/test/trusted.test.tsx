import { describe, expect, it, vi } from 'vitest';
import { mount } from '../../shell/island.js';
import { trusted } from '../trusted.js';
import { KEPT_ENTRIES, KEPT_LONGEST } from '../lru.js';
import { Markup, renderMarkdown } from '../markdown.js';

describe('trusted markup', () => {
  it("draws the renderer's markup as nodes, keeping attributes, presence-only ones set, and drops an event handler a link resolver names", () => {
    const host = document.createElement('div');
    const markup = renderMarkdown('- [x] done\n\n[plan](plan.md)', undefined, () => ({ attributes: { class: 'path-link', 'data-x': '1', onclick: 'alert(1)' } }));

    mount(host, <div class="body">{trusted(markup)}</div>);
    const box = host.querySelector<HTMLInputElement>('input.task-list-item-checkbox')!;
    const link = host.querySelector('a')!;

    expect([box.disabled, box.checked]).toEqual([true, true]);
    expect([link.className, link.dataset['x'], link.textContent]).toEqual(['path-link', '1', 'plan']);
    expect(link.hasAttribute('onclick')).toBe(false);
  });

  it('refuses markup the renderer did not make', () => {
    const forged = { html: '<img src=x onerror=alert(1)>' } as unknown as Markup;

    expect(() => trusted(forged)).toThrow(TypeError);
    expect(() => trusted(Object.create(Markup.prototype) as Markup)).toThrow(TypeError);
    // @ts-expect-error The constructor is private, and refuses a call without markdown.ts's own symbol.
    expect(() => new Markup(Symbol('markup'), '<b>x</b>')).toThrow('Only the Markdown renderer makes markup.');
    // @ts-expect-error A string is not markup.
    const cast = '<b>x</b>' as Markup;
    // @ts-expect-error Nor is an object of another shape.
    const literal: Markup = {};

    expect(() => trusted(cast)).toThrow(TypeError);
    expect(() => trusted(literal)).toThrow(TypeError);
    // Nor can a module replace the reader `trusted` goes through.
    expect(() => {
      (Markup as unknown as { html: (one: unknown) => string }).html = () => '<img src=x>';
    }).toThrow(TypeError);
  });

  it("keeps a skipped body's links and controls out of the Tab order, and leaves them alone otherwise", () => {
    const markup = renderMarkdown('[web](https://example.com) [here](#top) [file](notes.md)\n\n<details>\n<summary>More</summary>\n\nbody\n</details>\n\n```\ncode\n```');
    const stops = (skipped: boolean): Array<string | null> => {
      const host = document.createElement('div');

      mount(host, <div>{trusted(markup, skipped)}</div>);
      return [...host.querySelectorAll('a, summary, button')].map((one) => one.getAttribute('tabindex'));
    };

    expect(stops(true)).toEqual(['-1', '-1', '-1', '-1', '-1']);
    expect(stops(false)).toEqual([null, '0', '0', null, null]);
  });

  it('keeps the nodes a redraw of the same HTML does not change, so a selection in them stays', () => {
    const host = document.createElement('div');

    mount(host, <div>{trusted(renderMarkdown('One\n\nTwo'))}</div>);
    const second = host.querySelectorAll('p')[1]!;

    mount(host, <div>{trusted(renderMarkdown('One, changed\n\nTwo'))}</div>);
    expect(host.querySelectorAll('p')[1]).toBe(second);
    expect(host.textContent).toBe('One, changed\nTwo\n');
    expect(trusted(renderMarkdown(''))).toBeNull();
  });

  it('never turns one keyed node into another, so a Mermaid block of a changed source is drawn afresh', () => {
    const host = document.createElement('div');

    mount(host, <div>{trusted(renderMarkdown('```mermaid\ngraph A\n```'))}</div>);
    const first = host.querySelector('pre')!;

    mount(host, <div>{trusted(renderMarkdown('```mermaid\ngraph B\n```'))}</div>);
    expect(host.querySelector('pre')).not.toBe(first);
    expect(host.querySelector('pre')!.textContent).toBe('graph B\n');
  });

  /** How many markups `run` had `trusted` parse anew: each parse makes a template. */
  const parses = (run: () => void): number => {
    const create = vi.spyOn(document, 'createElement');

    try {
      run();
      return create.mock.calls.filter(([tag]) => tag === 'template').length;
    } finally {
      create.mockRestore();
    }
  };

  it('parses nothing again when redrawing a four-thousand-item conversation', () => {
    // A 4000-item conversation's draw: a body and a meta line per reply, about 4050 markups, walked in the same order each draw.
    const markups = Array.from({ length: 4050 }, (_, i) => renderMarkdown(`long ${i}`));

    expect(parses(() => markups.forEach((one) => trusted(one)))).toBe(4050);
    expect(parses(() => markups.forEach((one) => trusted(one)))).toBe(0);
  });

  it('keeps a reused markup longer than markups parsed before its last use', () => {
    const kept = renderMarkdown('kept');
    const gone = renderMarkdown('first gone');
    const fillers = Array.from({ length: KEPT_ENTRIES - 2 }, (_, i) => renderMarkdown(`filler ${i}`));
    const more = renderMarkdown('one more');

    trusted(kept);
    trusted(gone);
    fillers.forEach((one) => trusted(one));
    // Used again, it becomes the newest, so the next new markup drops the oldest unused one instead.
    trusted(kept);
    trusted(more);

    expect(parses(() => trusted(kept))).toBe(0);
    expect(parses(() => trusted(gone))).toBe(1);
  });

  it('parses markup longer than the cache limit each time', () => {
    const long = renderMarkdown('x'.repeat(KEPT_LONGEST));
    const short = renderMarkdown('short, kept');

    expect(parses(() => trusted(long))).toBe(1);
    expect(parses(() => trusted(long))).toBe(1);
    trusted(short);
    expect(parses(() => trusted(short))).toBe(0);
  });
});
