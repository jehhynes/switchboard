import { describe, expect, it } from 'vitest';
import type { PageEvent } from '@switchboard/protocol/events';
import { pageFeatures } from '../feature.js';
import type { PageFeature } from '../feature.js';

describe('the page features (feature.ts)', () => {
  /** A feature that records each hook it is run with. */
  const recording = (name: string, calls: string[]): PageFeature => ({
    follow: (shown) => void calls.push(`${name} follow ${String(shown)}`),
    event: (type, before) => void calls.push(`${name} event ${type} ${String(before?.id)}`),
    hello: (shownItem) => void calls.push(`${name} hello ${String(shownItem)}`),
    chosen: () => void calls.push(`${name} chosen`),
    refresh: (poll) => void calls.push(`${name} refresh ${String(poll)}`),
    drawn: () => void calls.push(`${name} drawn`),
    pageDrawn: () => void calls.push(`${name} pageDrawn`),
  });

  it('runs each hook of the features in the order they were registered', () => {
    const calls: string[] = [];
    const features = pageFeatures();

    features.add(recording('b', calls));
    features.add(recording('a', calls));
    features.add({});
    features.follow('history');
    features.follow(null);
    features.event('list', null, { type: 'list' } as PageEvent);
    features.hello(7);
    features.chosen();
    features.refresh(true);
    features.drawn();
    features.pageDrawn();

    expect(calls).toEqual(['b follow history', 'a follow history', 'b follow null', 'a follow null', 'b event list undefined', 'a event list undefined', 'b hello 7', 'a hello 7', 'b chosen', 'a chosen', 'b refresh true', 'a refresh true', 'b drawn', 'a drawn', 'b pageDrawn', 'a pageDrawn']);
  });

  it("gives each feature the draw's turn end with the tab shown, false unless the page says the session left running", () => {
    const seen: Array<[string | null, boolean]> = [];
    const features = pageFeatures();

    features.add({ follow: (shown, turnEnded) => void seen.push([shown, turnEnded]) });
    features.follow('diff', true);
    features.follow(null);
    expect(seen).toEqual([
      ['diff', true],
      [null, false],
    ]);
  });

  it("keeps each feature's fields of a work item's tabs, none for a feature that keeps nothing now, and gives each the set as kept", () => {
    const restored: string[] = [];
    const features = pageFeatures();
    const part = (name: string, kept: Record<string, unknown>) => ({
      valid: () => true,
      keep: () => kept,
      restore: (set: Readonly<Record<string, unknown>>, workItemId: number | null) => void restored.push(`${name} ${JSON.stringify(set)} ${String(workItemId)}`),
    });

    features.add({ tabs: part('one', { one: true }) });
    features.add({});
    features.add({ tabs: part('two', {}) });
    features.add({ tabs: part('three', { files: [], file: null }) });

    expect(features.keep()).toEqual({ one: true, files: [], file: null });
    expect(features.parts()).toHaveLength(3);
    features.restore({ side: 'changes', one: true }, 4);
    expect(restored).toEqual(['one {"side":"changes","one":true} 4', 'two {"side":"changes","one":true} 4', 'three {"side":"changes","one":true} 4']);
  });
});
