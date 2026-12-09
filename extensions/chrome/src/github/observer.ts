/** How long the page must stay unchanged before the coalesced pass runs. */
export const PASS_MS = 50;

export interface PageSteps {
  /** Run in the observer's callback, before the browser paints the change, as a menu GitHub just opened needs. */
  immediate?: ReadonlyArray<() => void>;
  /** Run once per burst of changes, `PASS_MS` after the burst's first. */
  coalesced?: ReadonlyArray<() => void>;
}

/**
 * Watches a GitHub page with one observer of added and removed nodes for every feature of the content script. Attribute changes, the steps'
 * own included, are not observed; a step that adds or removes nodes starts one more pass, so each step makes no mutation when nothing changed.
 */
export function watchPage(doc: Document, steps: PageSteps): { stop(): void } {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const observer = new MutationObserver(() => {
    for (const step of steps.immediate ?? []) step();
    if (steps.coalesced === undefined || steps.coalesced.length === 0) return;
    pending ??= setTimeout(() => {
      pending = undefined;
      for (const step of steps.coalesced!) step();
    }, PASS_MS);
  });

  observer.observe(doc.body, { childList: true, subtree: true });

  return {
    stop: () => {
      observer.disconnect();
      clearTimeout(pending);
    },
  };
}
