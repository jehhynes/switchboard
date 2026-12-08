// History's state (architecture.md § Web page, History), in slices that change apart, which only this module writes: the work item whose History
// is open on this device, the ticket whose History shows, that History as last read from the server, and the operator's settings for each
// ticket while the page is open. The page draws itself after it opens or closes History, as after a stream event or a choice of tab, and after
// it shows another ticket, which it does as it draws; it draws again on each change of the read, when a read answers, and of the settings, which
// only the operator's controls make.
import type { StateView } from '@switchboard/shared/routes/conversationRoutes';
import type { HistoryCategory, HistoryView } from '@switchboard/shared/routes/historyRoutes';
import type { Readable, Store } from '../shell/store.js';
import { EMPTY_HISTORY_UI, expandable, historyStates, stateStep } from './history.js';
import type { HistoryHead, HistoryOpen, HistoryUi } from './history.js';

/** Whether History is open: for the work item it is open for, null while closed, and the work item a row's menu chose it for before its `hello`. */
interface Opened {
  readonly for: number | null;
  readonly waiting: number | null;
}

/** The ticket a row offers History for (`PageRow.history`). */
export interface HistoryTicket {
  readonly ticketId: number;
  readonly key: string;
}

/** The ticket whose History shows, and which showing of a ticket it is: each ticket shown in place of another is a new one, read anew. */
export interface HistoryShown extends HistoryTicket {
  readonly showing: number;
}

/** The History last read, for the showing it was read for: the server's view and chips, and why the last read failed. */
interface Read {
  readonly showing: number;
  readonly view: HistoryView | null;
  readonly categories: readonly HistoryCategory[];
  readonly error: string | null;
}

/** The answer to a read of a ticket's History: its view and chips, or why it failed. */
export type HistoryAnswer = { readonly view: HistoryView; readonly categories: readonly HistoryCategory[] } | { readonly error: string };

export function historySlice(store: Store) {
  const opened = store.own<'history', Opened>('history', { for: null, waiting: null });
  const ticket = store.own<'historyShown', HistoryShown | null>('historyShown', null);
  const read = store.own<'historyRead', Read | null>('historyRead', null);
  const uis = store.own<'historyUi', Readonly<Record<number, HistoryUi>>>('historyUi', {});
  /** The read of the ticket shown; null before its first answer. */
  const answered = (): Read | null => {
    const now = read.get();

    return now !== null && now.showing === ticket.get()?.showing ? now : null;
  };
  const ui = (): HistoryUi | null => {
    const shown = ticket.get();

    return shown === null ? null : (uis.get()[shown.ticketId] ?? EMPTY_HISTORY_UI);
  };
  const setUi = (next: HistoryUi): void => {
    const shown = ticket.get();

    if (shown !== null) uis.set({ ...uis.get(), [shown.ticketId]: next });
  };
  /** The settings of the History shown with `change` made, while it shows one. */
  const change = (patch: (now: HistoryUi) => HistoryUi): void => {
    const now = ui();

    if (now !== null) setUi(patch(now));
  };
  const view = (): HistoryView | null => answered()?.view ?? null;

  return {
    /** The work item History is open for; null while closed. */
    openFor: (): number | null => opened.get().for,
    /** Opens History for the work item, or closes it with null. */
    setFor: (workItemId: number | null): void => opened.set({ ...opened.get(), for: workItemId }),
    /** The work item a row's menu chose History for, to open once its `hello` brings its kept tabs; null with none. */
    waiting: (): number | null => opened.get().waiting,
    wait: (workItemId: number | null): void => opened.set({ ...opened.get(), waiting: workItemId }),

    /** The ticket whose History shows; null before one first shows. */
    ticket: ticket.get,
    /** The History shown, with the operator's settings for its ticket: Loading… until its first read answers; null before one first shows. */
    shown: (): HistoryOpen | null => {
      const shown = ticket.get();
      const now = answered();

      return shown === null ? null : { ticketId: shown.ticketId, key: shown.key, view: now?.view ?? null, categories: now?.categories ?? [], error: now?.error ?? null, ui: ui()! };
    },
    /** The ticket shown, the reads and the settings, which the page draws again on each change of. */
    changes: [ticket, read, uis].map(({ get, subscribe }): Readable<unknown> => ({ get, subscribe })),
    /** Shows the ticket's History: another ticket's starts at Loading…, and the same ticket's keeps what it showed until a read answers. */
    show: (next: HistoryTicket): void => {
      const shown = ticket.get();

      if (shown?.ticketId !== next.ticketId) {
        ticket.set({ ticketId: next.ticketId, key: next.key, showing: (shown?.showing ?? 0) + 1 });
      }
    },
    /** A read for the showing `showing` answered; a failed read keeps what it shows and says why. */
    answered: (showing: number, answer: HistoryAnswer): void => {
      if (ticket.get()?.showing !== showing) {
        return;
      }

      const now = answered();

      read.set('error' in answer ? { showing, view: now?.view ?? null, categories: now?.categories ?? [], error: answer.error } : { showing, view: answer.view, categories: answer.categories, error: null });
    },

    /** Hides a chip's category, or shows it again. */
    chip: (category: string): void => change((now) => ({ ...now, hidden: now.hidden.includes(category) ? now.hidden.filter((one) => one !== category) : [...now.hidden, category] })),
    /** Shows or hides the filter chips on a narrow pane. */
    chips: (): void => change((now) => ({ ...now, chips: !now.chips })),
    filter: (query: string): void => change((now) => ({ ...now, query })),
    /** Opens or closes a group, once the History is read. */
    section: (key: string, open: boolean): void => {
      if (view() != null) change((now) => ({ ...now, sections: { ...now.sections, [key]: open } }));
    },
    /** A run the operator opened or closed; one already so, as the drawing that set it, changes nothing. */
    run: (key: string, open: boolean): void => {
      if (ui() !== null && ui()!.runs.includes(key) !== open) change((now) => ({ ...now, runs: open ? [...now.runs, key] : now.runs.filter((one) => one !== key) }));
    },
    /** Expand all opens the groups and the runs (`expandable`); Collapse all closes them. */
    all: (open: boolean, head: HistoryHead, pinned: string | null, now: number): void => {
      const shown = view();

      if (shown !== null) {
        change((settings) => (open ? expandable(shown, settings, head, pinned, now) : { ...settings, sections: Object.fromEntries(shown.sections.map((section) => [section.key, false])), runs: [] }));
      }
    },
    /** Opens the States dialog at the state `id` of the group `section`, given the button that opened it, by selector. */
    showState: (section: string, id: string, opener: string): void => {
      if (view() != null) change((now) => ({ ...now, state: { section, id, opener } }));
    },
    /** The States dialog shows the state `id`. */
    pick: (id: string): void => change((now) => (now.state === null ? now : { ...now, state: { ...now.state, id } })),
    /**
     * The States dialog steps `step` states newer, or older when negative, kept at the oldest and the newest, among the states `historyStates`
     * gives for the pinned state and the head; true when it moved.
     */
    step: (step: number, pinned: StateView | null, head: HistoryHead): boolean => {
      const shown = view();
      const at = ui()?.state;

      if (shown === null || at == null) {
        return false;
      }

      const next = stateStep(historyStates(shown, at.section, pinned, head), at.id, step);

      if (next === null || next === at.id) {
        return false;
      }

      change((now) => ({ ...now, state: { ...at, id: next } }));
      return true;
    },
    /** Closes the States dialog; the button that opened it, by selector, or null while it was closed. */
    closeStates: (): string | null => {
      const at = ui()?.state ?? null;

      if (at !== null) change((now) => ({ ...now, state: null }));
      return at?.opener ?? null;
    },
  };
}

export type HistorySlice = ReturnType<typeof historySlice>;
