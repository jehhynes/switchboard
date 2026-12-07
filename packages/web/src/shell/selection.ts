// The selection slice: opening a work item (architecture.md § Web page, Opening a work item). One operation holds the page's latest choice,
// the select request that asks the server for it, and how the choice shows until the server shows it. Only this module writes the slice.
import type { Store } from './store.js';

/** A work item and the session of it to show: an earlier one, read-only, or null for its current one. */
export interface Target {
  readonly workItemId: number;
  readonly sessionId: string | null;
}

/** A work item opening under its own head and a placeholder, until its `hello`, or why it could not be opened (opening.tsx). */
export interface Placeholder {
  readonly workItemId: number;
  readonly error: string | null;
}

/**
 * How the latest choice shows until the server shows it: as what the page shows; under the shown head (a conversation of its group, the
 * shown one again or one of its sessions), until a scope comes while no select is outstanding, or a refusal; or opening under its own head
 * and a placeholder until its `hello`, or with why it could not be opened.
 */
type Shows = { readonly as: 'shown' } | { readonly as: 'under-head' } | { readonly as: 'opening'; readonly error: string | null };

/** The page's latest choice: what it asks the server to show, and how that shows meanwhile. */
interface Chosen {
  readonly target: Target;
  readonly shows: Shows;
}

interface Selection {
  /** The latest choice's identity; each choice takes the next, and a later one wins over an earlier one still waiting. */
  readonly choice: number;
  /** The latest choice; null before any. */
  readonly chosen: Chosen | null;
  /** What the server last took for this page key; null while unknown. */
  readonly bound: Target | null;
  /** The select on its way, with the page key it went on; one at a time, whatever the choice does meanwhile. */
  readonly request: { readonly target: Target; readonly key: string } | null;
}

const SHOWN: Shows = { as: 'shown' };

/** How a select's answer ended: taken; refused, the placeholder showing why; refused under the shown head, which stays; or for an earlier choice. */
export type Answered = 'taken' | 'failed' | 'refused' | 'late';

export interface SelectionDeps {
  /** The page key of the stream; null before its `hello`. */
  key(): string | null;
  /** What the server shows the page: its scope's work item and earlier session; null with none. */
  shown(): Target | null;
  /** Sends `select` for the target, answering its status and the server's reason for a refusal. */
  send(target: Target): Promise<{ status: number; error: string }>;
  /** Runs after each answer for the current stream has changed the slice, before the next select is asked. */
  answered(target: Target, outcome: Answered, error: string): void;
}

const same = (a: Target | null, b: Target | null): boolean => a === b || (a !== null && b !== null && a.workItemId === b.workItemId && a.sessionId === b.sessionId);

/** Adds the selection slice to the store and gives its operations and selectors. One select at a time; the latest target wins, whatever order answers and scopes come in. */
export function selection(store: Store, deps: SelectionDeps) {
  const slice = store.own<'selection', Selection>('selection', { choice: 0, chosen: null, bound: null, request: null });
  const update = (change: Partial<Selection>): void => slice.set({ ...slice.get(), ...change });
  /** The latest choice's target; null before any. */
  const target = (): Target | null => slice.get().chosen?.target ?? null;
  /** What the server shows the page, as the page's choice shown with nothing pending; null with none. */
  const shownChoice = (shown: Target | null): Chosen | null => (shown === null ? null : { target: shown, shows: SHOWN });

  /** Asks the server for the target, unless it took it already or a select is on its way; the answer asks again for a target chosen meanwhile. */
  const ask = (): void => {
    const now = slice.get();
    const key = deps.key();
    const asked = target();

    if (asked === null || now.request !== null || key === null || same(now.bound, asked)) {
      return;
    }

    update({ request: { target: asked, key } });
    void deps.send(asked).then((answer) => {
      // An answer for a stream that has gone leaves the new stream's select alone.
      if (key !== deps.key()) {
        return;
      }

      const current = slice.get().chosen;
      let outcome: Answered = 'late';

      if (answer.status === 200) {
        outcome = 'taken';
        update({ request: null, bound: asked });
      } else if (current !== null && same(current.target, asked) && current.shows.as === 'opening') {
        // The refusal replaces the view, for the work item asked for, until Try again or Back to the list; it is not asked again meanwhile.
        outcome = 'failed';
        update({ request: null, bound: asked, chosen: { target: current.target, shows: { as: 'opening', error: answer.error } } });
      } else if (current !== null && same(current.target, asked)) {
        // Another conversation or session of the shown work item's dropdown: the shown one stays.
        const shown = deps.shown();

        outcome = 'refused';
        update({ request: null, chosen: shownChoice(shown), bound: shown });
      } else {
        update({ request: null });
      }

      deps.answered(asked, outcome, answer.error);
      ask();
    });
  };

  return {
    // ---- Selectors ----
    /** The latest choice's identity. */
    choice: (): number => slice.get().choice,
    /** Whether `choice` is still the latest. */
    latest: (choice: number): boolean => slice.get().choice === choice,
    /** The work item the page asks to show; null before any choice. */
    wanted: (): number | null => target()?.workItemId ?? null,
    /** The work item opening under its own head, with why it could not be opened; null with none. */
    placeholder: (): Placeholder | null => {
      const chosen = slice.get().chosen;

      return chosen?.shows.as === 'opening' ? { workItemId: chosen.target.workItemId, error: chosen.shows.error } : null;
    },
    /** The work item the list draws selected while its choice is pending: the one opening, or the latest choice under the shown head. */
    pending: (): number | null => {
      const chosen = slice.get().chosen;

      return chosen === null || chosen.shows.as === 'shown' ? null : chosen.target.workItemId;
    },
    subscribe: slice.subscribe,

    // ---- Operations ----
    /** Takes the next choice's identity, before the page waits to send what the last work item still owes. */
    next: (): number => {
      update({ choice: slice.get().choice + 1 });
      return slice.get().choice;
    },
    /** Chooses a work item and session; with `placeholder` it opens under its own head (opening.tsx), else under the shown head. */
    choose: (target: Target, placeholder: boolean): void => {
      const now = slice.get();

      update({
        chosen: { target, shows: placeholder ? { as: 'opening', error: null } : { as: 'under-head' } },
        // Asked again after its open failed.
        bound: now.bound?.workItemId === target.workItemId && !same(deps.shown(), target) ? null : now.bound,
      });
    },
    /** Chooses a session of the shown work item, under the shown head. */
    chooseSession: (target: Target): void => update({ chosen: { target, shows: { as: 'under-head' } } }),
    /**
     * Settles the choice: nothing is asked while the page shows what the server last took, or what it shows with nothing taken since; an answer
     * whose scope has not come yet is corrected by asking again.
     */
    settle: (): void => {
      const now = slice.get();
      const asked = target();

      if (asked !== null && same(deps.shown(), asked) && now.request === null && (now.bound === null || same(now.bound, asked))) {
        update({ bound: asked });
      } else {
        ask();
      }
    },
    ask,
    /** The route's work item at the start, opening under its own head once the stream opens. */
    start: (workItemId: number): void => update({ chosen: { target: { workItemId, sessionId: null }, shows: { as: 'opening', error: null } } }),
    /** Try again: the failed open is asked once more; false with none failed. */
    retry: (): boolean => {
      const chosen = slice.get().chosen;

      if (chosen === null || chosen.shows.as !== 'opening' || chosen.shows.error === null) {
        return false;
      }

      update({ chosen: { target: chosen.target, shows: { as: 'opening', error: null } }, bound: null });
      ask();
      return true;
    },
    /** Back from an open that failed: the work item the server still shows is the page's again; answers it, null with none. */
    leave: (): number | null => {
      const shown = deps.shown();

      update({ chosen: shownChoice(shown), bound: shown });
      return shown?.workItemId ?? null;
    },
    /** The server shows the work item's new current session, so the page asks for no earlier one again. */
    followCurrent: (): void => {
      const now = slice.get();

      update({ chosen: now.chosen && { ...now.chosen, target: { ...now.chosen.target, sessionId: null } }, bound: now.bound && { ...now.bound, sessionId: null } });
    },
    /** A new scope came: a pending choice ends with one that comes while no select is outstanding, its own or one the server showed itself. */
    scoped: (): void => {
      const now = slice.get();

      if (now.chosen?.shows.as === 'under-head' && now.request === null && same(now.bound, now.chosen.target)) {
        update({ chosen: { target: now.chosen.target, shows: SHOWN } });
      }
    },
    /** A `hello` came: the work item being opened has come once it shows it. */
    hello: (workItemId: number | null): void => {
      const chosen = slice.get().chosen;

      if (chosen?.shows.as === 'opening' && chosen.shows.error === null && workItemId === chosen.target.workItemId) {
        update({ chosen: { target: chosen.target, shows: SHOWN } });
      }
    },
    /** A new stream has a new key, unbound: nothing it took and no select on it yet. */
    rebind: (): void => update({ bound: null, request: null }),
  };
}

export type SelectionSlice = ReturnType<typeof selection>;
