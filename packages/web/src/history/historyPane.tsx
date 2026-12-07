// History's components (architecture.md § Web page, History): the History tab's pane and the States dialog over the page, each drawn as the page
// draws, with its controls' actions.
import type { StateView } from '@switchboard/protocol';
import { useLayoutEffect } from 'preact/hooks';
import { HistoryActionsContext, renderHistory, renderStatesDialog } from './history.js';
import type { HistoryActions, HistoryHead, HistoryOpen } from './history.js';

/** What History draws: the History shown, the open work item's head and pinned state, the time, and its controls' actions. */
export interface HistoryDrawn {
  open: HistoryOpen | null;
  head: HistoryHead;
  state: StateView | null;
  now: number;
  actions: HistoryActions;
}

/**
 * The History tab's pane: the ticket's History while the open work item's row offers one (`offered`), else its head alone. `drawn` runs after
 * each drawing, with the History in the pane.
 */
export function HistoryPane({ open, head, state, now, actions, offered, local, drawn }: HistoryDrawn & { offered: boolean; local: boolean; drawn(): void }) {
  useLayoutEffect(() => drawn());

  return <HistoryActionsContext.Provider value={actions}>{renderHistory(offered ? open : null, state, now, head, local)}</HistoryActionsContext.Provider>;
}

/** The States dialog while the History shown has one open. */
export function HistoryStates({ open, head, state, now, actions }: HistoryDrawn) {
  const dialog = renderStatesDialog(open, state, now, head);

  return dialog === null ? null : <HistoryActionsContext.Provider value={actions}>{dialog}</HistoryActionsContext.Provider>;
}
