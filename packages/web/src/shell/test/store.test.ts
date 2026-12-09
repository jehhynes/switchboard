import { describe, expect, it } from 'vitest';
import { h } from 'preact';
import { Store, useSlice } from '../store.js';
import type { Readable } from '../store.js';
import { mount, unmount } from '../island.js';

describe("the page's state", () => {
  it('gives a slice to its first owner only', () => {
    const store = new Store();
    const counter = store.own('counter', 1);

    counter.set(2);
    expect(counter.get()).toBe(2);
    expect(() => store.own('counter', 3)).toThrow('The slice counter has an owner.');
    expect(counter.get()).toBe(2);
  });

  it("runs a slice's subscribers on each change, with the value before it, and not on a set of the same value or after unsubscribing", () => {
    const store = new Store();
    const counter = store.own('counter', 1);
    const seen: string[] = [];
    const first = counter.subscribe((next, before) => seen.push(`first ${before}>${next}`));

    counter.subscribe((next, before) => seen.push(`second ${before}>${next}`));
    counter.set(2);
    counter.set(2);
    first();
    counter.set(3);

    expect(seen).toEqual(['first 1>2', 'second 1>2', 'second 2>3']);
    expect(counter.get()).toBe(3);
  });

  it('runs a callback removed and subscribed again during a change from the next change only', () => {
    const store = new Store();
    const counter = store.own('counter', 0);
    const seen: string[] = [];
    const second = (next: number): void => void seen.push(`second ${next}`);
    let dropSecond = (): void => {};

    counter.subscribe((next) => {
      seen.push(`first ${next}`);
      if (next === 1) {
        dropSecond();
        dropSecond = counter.subscribe(second);
      }
    });
    dropSecond = counter.subscribe(second);

    counter.set(1);
    counter.set(2);

    expect(seen).toEqual(['first 1', 'first 2', 'second 2']);
  });

  it('runs a subscriber added during a change from the next change, and none removed during it', () => {
    const store = new Store();
    const counter = store.own('counter', 0);
    const seen: string[] = [];
    let late: (() => void) | null = null;
    const removed = (next: number): void => void seen.push(`removed ${next}`);

    counter.subscribe((next) => {
      seen.push(`first ${next}`);
      late ??= counter.subscribe((value) => seen.push(`late ${value}`));
      dropRemoved();
    });
    const dropRemoved = counter.subscribe(removed);

    counter.set(1);
    counter.set(2);

    expect(seen).toEqual(['first 1', 'first 2', 'late 2']);
  });

  it("redraws a component that reads a slice through useSlice after the change's microtasks, and stops when it leaves the page", async () => {
    const writer = new Store().own<'count', number>('count', 1);
    let subscribed = 0;
    const slice: Readable<number> = {
      get: writer.get,
      subscribe: (listener) => {
        const stop = writer.subscribe(listener);

        subscribed++;
        return () => {
          subscribed--;
          stop();
        };
      },
    };
    let draws = 0;
    const Count = () => {
      draws++;
      return h('b', null, String(useSlice(slice)));
    };
    const host = document.createElement('div');

    mount(host, h(Count, null));
    expect(host.textContent).toBe('1');
    writer.set(2);
    // Not at once: Preact redraws once the change's task has run its microtasks.
    expect(host.textContent).toBe('1');
    await Promise.resolve();
    expect(host.textContent).toBe('2');
    expect(draws).toBe(2);
    // A set of the same value draws nothing.
    writer.set(2);
    await Promise.resolve();
    expect(draws).toBe(2);
    expect(subscribed).toBe(1);
    unmount(host);
    expect(subscribed).toBe(0);
    writer.set(3);
    await Promise.resolve();
    expect(draws).toBe(2);
    expect(host.textContent).toBe('');
  });

  it('redraws a component whose slice changed between its draw and its subscription', async () => {
    const writer = new Store().own<'count', number>('count', 1);
    // The first read draws; the change comes before the component subscribes.
    let reads = 0;
    const slice: Readable<number> = {
      get: () => {
        reads++;
        if (reads === 2) writer.set(5);
        return writer.get();
      },
      subscribe: writer.subscribe,
    };
    const host = document.createElement('div');

    mount(host, h(() => h('b', null, String(useSlice(slice))), null));
    expect(host.textContent).toBe('1');
    await Promise.resolve();
    expect(host.textContent).toBe('5');
    unmount(host);
  });
});
