// Mermaid diagrams in Markdown output (architecture.md § Web page, Drawing): each element that holds Markdown output (`MarkdownBody`) has the
// page's diagrams draw the `pre.mermaid` blocks in it after each of its draws, loading Mermaid the first time one shows; when the operating
// system's scheme changes, the diagrams shown are drawn again from their sources in the new scheme's theme.
import { createContext } from 'preact';
import { LIGHT_SCHEME } from '../console/console.js';

/** Mermaid as its script defines it once loaded. */
interface Mermaid {
  initialize(options: object): void;
  run(options: { nodes: ArrayLike<HTMLElement> }): Promise<void>;
}

/** The page's Mermaid drawing. */
export interface Diagrams {
  /** Draws the diagrams under an element that are not drawn yet, loading Mermaid the first time there is one. */
  draw(within: HTMLElement): void;
}

/** The page's diagrams, which Markdown output draws its own with; none where no provider gives them, as in a page without Mermaid. */
export const DiagramsContext = createContext<Diagrams | null>(null);

/** Mermaid's options: strict, drawn on demand, in its `default` theme while the operating system is light and its `dark` one otherwise. */
export function mermaidOptions(): { startOnLoad: false; securityLevel: 'strict'; theme: 'default' | 'dark' } {
  const light = typeof matchMedia === 'function' && matchMedia(LIGHT_SCHEME).matches;

  return { startOnLoad: false, securityLevel: 'strict', theme: light ? 'default' : 'dark' };
}

const mermaid = (): Mermaid | undefined => (globalThis as { mermaid?: Mermaid }).mermaid;

/**
 * The page's diagrams: `load` loads Mermaid's script on first use, resolving false when the server has none; the diagrams under `root` follow the
 * operating system's scheme until `signal` ends.
 */
export function diagrams(load: () => Promise<boolean>, root: HTMLElement, signal: AbortSignal): Diagrams {
  let loading: Promise<boolean> | null = null;
  /**
   * Mermaid's runs, one after another: runs that start together give their drawings the same ids, so one draws into another's. The diagrams
   * asked for meanwhile wait in `waiting` and go in the next run together.
   */
  let runs: Promise<unknown> = Promise.resolve();
  let waiting: HTMLElement[] = [];
  const run = (nodes: () => HTMLElement[]): void => {
    runs = runs.then(async () => {
      const loaded = await (loading ?? Promise.resolve(false));
      const drawing = mermaid();
      const now = nodes();

      if (loaded && drawing !== undefined && now.length > 0) {
        await drawing.run({ nodes: now }).catch(() => undefined);
      }
    });
  };
  /** Each diagram's source, kept from before Mermaid replaced it with its drawing, so a change of scheme can draw it again. */
  const sources = new WeakMap<HTMLElement, string>();
  const scheme = typeof window.matchMedia === 'function' ? window.matchMedia(LIGHT_SCHEME) : null;

  // Mermaid bakes its theme's colours into each drawing.
  scheme?.addEventListener?.(
    'change',
    () =>
      loading !== null &&
      run(() => {
        const drawing = mermaid();

        if (drawing === undefined) {
          return [];
        }

        drawing.initialize(mermaidOptions());

        const drawn = [...root.querySelectorAll<HTMLElement>('pre.mermaid[data-processed]')].filter((node) => sources.has(node));

        for (const node of drawn) {
          node.removeAttribute('data-processed');
          node.textContent = sources.get(node)!;
        }

        return drawn;
      }),
    { signal },
  );

  return {
    draw: (within) => {
      const nodes = [...within.querySelectorAll<HTMLElement>('pre.mermaid:not([data-processed])')];

      if (nodes.length === 0) {
        return;
      }

      for (const node of nodes) {
        sources.set(node, node.textContent ?? '');
      }

      loading ??= load();

      if (waiting.length === 0) {
        run(() => {
          const now = waiting.filter((node) => !node.hasAttribute('data-processed'));

          waiting = [];
          return now;
        });
      }

      waiting.push(...nodes.filter((node) => !waiting.includes(node)));
    },
  };
}
