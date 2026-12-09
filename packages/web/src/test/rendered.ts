import { options } from 'preact';
import { nextFrame } from '../shell/frame.js';

/**
 * Waits for the page's next frame (`nextFrame`, as the page asks for it) and the render Preact schedules in it, so a test reads the page as
 * drawn after the changes made so far: the page's frame was asked for before this one, and Preact renders in a microtask queued before this one's.
 */
export const rendered = (): Promise<void> => new Promise((resolve) => nextFrame(() => queueMicrotask(resolve)));

/** Counts the renders of the components named `name` from now until the returned `stop`, through Preact's `diffed` hook. */
export function countRenders(name: string): { count(): number; stop(): void } {
  const before = options.diffed;
  let renders = 0;

  options.diffed = (vnode) => {
    if (typeof vnode.type === 'function' && vnode.type.name === name) renders++;
    before?.(vnode);
  };

  return {
    count: () => renders,
    stop: () => {
      if (before === undefined) delete options.diffed;
      else options.diffed = before;
    },
  };
}
