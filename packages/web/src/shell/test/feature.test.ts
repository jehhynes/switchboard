import { describe, expect, it } from 'vitest';
import { pageFeatures } from '../feature.js';
import type { PageFeature } from '../feature.js';

describe('the page features (feature.ts)', () => {
  /** A feature that records each hook it is run with, and takes the presses and keys `takes` names. */
  const recording = (name: string, calls: string[], takes: string[] = []): PageFeature => ({
    follow: (shown) => void calls.push(`${name} follow ${String(shown)}`),
    click: (target) => (calls.push(`${name} click ${target.id}`), takes.includes(target.id)),
    key: (event) => (calls.push(`${name} key ${event.key}`), takes.includes(event.key)),
    event: (type, before) => void calls.push(`${name} event ${type} ${String(before?.id)}`),
    hello: (shownItem) => void calls.push(`${name} hello ${String(shownItem)}`),
    drawn: () => void calls.push(`${name} drawn`),
  });
  const button = (id: string): HTMLElement => Object.assign(document.createElement('button'), { id });

  it('runs each hook of the features in the order they were registered', () => {
    const calls: string[] = [];
    const features = pageFeatures();

    features.add(recording('b', calls));
    features.add(recording('a', calls));
    features.add({});
    features.follow('history');
    features.follow(null);
    features.event('list', null);
    features.hello(7);
    features.drawn();

    expect(calls).toEqual(['b follow history', 'a follow history', 'b follow null', 'a follow null', 'b event list undefined', 'a event list undefined', 'b hello 7', 'a hello 7', 'b drawn', 'a drawn']);
  });

  it('offers a press or a key to the features in order, stopping at the first that takes it, and says when none did', () => {
    const calls: string[] = [];
    const features = pageFeatures();

    features.add(recording('b', calls, ['mine', 'Escape']));
    features.add(recording('a', calls, ['theirs']));

    expect(features.click(button('theirs'), new MouseEvent('click'))).toBe(true);
    expect(features.click(button('mine'), new MouseEvent('click'))).toBe(true);
    expect(features.click(button('other'), new MouseEvent('click'))).toBe(false);
    expect(features.key(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(true);
    expect(features.key(new KeyboardEvent('keydown', { key: 'Enter' }))).toBe(false);
    expect(calls).toEqual(['b click theirs', 'a click theirs', 'b click mine', 'b click other', 'a click other', 'b key Escape', 'b key Enter', 'a key Enter']);
  });

  it("keeps each feature's part of a work item's tabs under its name, none for a part it does not keep now, and gives each its part back", () => {
    const restored: string[] = [];
    const features = pageFeatures();
    const part = (name: string, kept: unknown) => ({
      name,
      valid: () => true,
      keep: () => kept,
      restore: (value: unknown, workItemId: number | null) => void restored.push(`${name} ${JSON.stringify(value)} ${String(workItemId)}`),
    });

    features.add({ tabs: part('one', true) });
    features.add({});
    features.add({ tabs: part('two', undefined) });

    expect(features.keep()).toEqual({ one: true });
    expect(features.parts().map((one) => one.name)).toEqual(['one', 'two']);
    features.restore({ side: 'changes', one: true }, 4);
    expect(restored).toEqual(['one true 4', 'two undefined 4']);
  });
});
