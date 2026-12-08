import { useLayoutEffect } from 'preact/hooks';
import { describe, expect, it } from 'vitest';
import { perFrame, useAfterDraw } from '../frame.js';
import { mount, unmount } from '../island.js';
import { listeners } from '../listeners.js';
import { useSlice } from '../store.js';

/** A frame the test runs by hand: each callback asked for waits in `asked` until `run`. */
const handFrame = () => {
  const asked: Array<() => void> = [];

  return { asked, frame: (run: () => void): void => void asked.push(run), run: (): void => asked.splice(0).forEach((one) => one()) };
};
/** Lets every queued microtask run, Preact's renders among them. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the page's frame (perFrame)", () => {
  it('draws a burst of changes once, in the frame after them', async () => {
    const changes = listeners<[]>();
    const frames = handFrame();
    const drawn = perFrame([changes.subscribe], frames.frame);
    let value = 0;
    let draws = 0;
    const host = document.createElement('div');
    const View = () => {
      useSlice(drawn);
      draws++;
      return <p>{value}</p>;
    };

    mount(host, <View />);
    draws = 0;
    for (value = 1; value <= 3; value++) changes.run();
    value = 3;
    await settle();
    expect(frames.asked).toHaveLength(1);
    expect(host.textContent).toBe('0');
    frames.run();
    await settle();
    expect(host.textContent).toBe('3');
    expect(draws).toBe(1);
    unmount(host);
    drawn.stop();
  });

  it("draws a change its own draw's layout effect makes in the same frame, asking for no other frame", async () => {
    const changes = listeners<[]>();
    const frames = handFrame();
    const drawn = perFrame([changes.subscribe], frames.frame);
    let value = 0;
    const host = document.createElement('div');
    const View = () => {
      useSlice(drawn);
      // A layout effect that measures what was drawn and writes what it found, as a strip that turns out narrower.
      useLayoutEffect(() => {
        if (value === 1) {
          value = 2;
          changes.run();
        }
      });
      return <p>{value}</p>;
    };

    mount(host, <View />);
    value = 1;
    changes.run();
    frames.run();
    await settle();
    expect(host.textContent).toBe('2');
    expect(frames.asked).toHaveLength(0);
    unmount(host);
    drawn.stop();
  });
});

describe('after the draw (useAfterDraw)', () => {
  it("runs after every layout effect of the draw, so an earlier sibling's callback sees what a later sibling's layout effect wrote", async () => {
    const host = document.createElement('div');
    const written: string[] = [];
    const seen: string[][] = [];
    const Reader = () => {
      useAfterDraw(() => seen.push([...written]));
      return null;
    };
    const Writer = ({ value }: { value: string }) => {
      useLayoutEffect(() => void written.push(value));
      return null;
    };

    mount(host, <><Reader /><Writer value="first" /></>);
    await settle();
    expect(seen).toEqual([['first']]);
    mount(host, <><Reader /><Writer value="second" /></>);
    await settle();
    expect(seen).toEqual([['first'], ['first', 'second']]);
    unmount(host);
  });
});
