import { vi } from 'vitest';

/**
 * Mermaid as its script defines it once loaded, on the global object: `runs` records the sources of the nodes each run draws, and a run marks
 * each node processed and draws it as Mermaid does, so a later run skips it.
 */
export function fakeMermaid() {
  const runs: string[][] = [];
  const initialize = vi.fn();
  /** The runs at once at most: Mermaid gives the drawings of runs that start together the same ids. */
  const most = { at: 0, now: 0 };

  vi.stubGlobal('mermaid', {
    initialize,
    run: async ({ nodes }: { nodes: ArrayLike<HTMLElement> }) => {
      runs.push(Array.from(nodes).map((node) => node.textContent ?? ''));
      most.at = Math.max(most.at, ++most.now);
      // A drawing takes a moment, as Mermaid's lays its diagrams out.
      await new Promise((resolve) => setTimeout(resolve, 0));

      for (const node of Array.from(nodes)) {
        node.setAttribute('data-processed', 'true');
        node.innerHTML = '<svg></svg>';
      }

      most.now--;
    },
  });

  return { runs, initialize, most };
}
