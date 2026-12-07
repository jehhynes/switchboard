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

interface Selection {
  /** The latest choice's identity; each choice takes the next, and a later one wins over an earlier one still waiting. */
  readonly choice: number;
  /** What the page asks the server to show; null before any choice. */
  readonly target: Target | null;
  /** What the server last took for this page key; null while unknown. */
  readonly bound: Target | null;
  /** The select on its way, with the page key it went on; one at a time. */
  readonly request: { readonly target: Target; readonly key: string } | null;
  readonly placeholder: Placeholder | null;
  /**
   * The latest choice that opens under the shown head (a conversation of its group, the shown one again or one of its sessions), until a
   * scope comes while no select is outstanding, or a refusal; null with none.
   */
  readonly underHead: number | null;
}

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
  const slice = store.own<'selection', Selection>('selection', { choice: 0, target: null, bound: null, request: null, placeholder: null, underHead: null });
  const update = (change: Partial<Selection>): void => slice.set({ ...slice.get(), ...change });

  /** Asks the server for the target, unless it took it already or a select is on its way; the answer asks again for a target chosen meanwhile. */
  const ask = (): void => {
    const now = slice.get();
    const key = deps.key();

    if (now.target === null || now.request !== null || key === null || same(now.bound, now.target)) {
      return;
    }

    const target = now.target;

    update({ request: { target, key } });
    void deps.send(target).then((answer) => {
      // An answer for a stream that has gone leaves the new stream's select alone.
      if (key !== deps.key()) {
        return;
      }

      const current = slice.get();
      let outcome: Answered = 'late';

      if (answer.status === 200) {
        outcome = 'taken';
        update({ request: null, bound: target });
      } else if (same(current.target, target) && current.placeholder?.workItemId === target.workItemId) {
        // The refusal replaces the view, for the work item asked for, until Try again or Back to the list; it is not asked again meanwhile.
        outcome = 'failed';
        update({ request: null, bound: target, placeholder: { workItemId: target.workItemId, error: answer.error } });
      } else if (same(current.target, target)) {
        // Another conversation or session of the shown work item's dropdown: the shown one stays.
        const shown = deps.shown();

        outcome = 'refused';
        update({ request: null, target: shown, bound: shown, underHead: null });
      } else {
        update({ request: null });
      }

      deps.answered(target, outcome, answer.error);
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
    wanted: (): number | null => slice.get().target?.workItemId ?? null,
    placeholder: (): Placeholder | null => slice.get().placeholder,
    /** The work item the list draws selected while its choice is pending: the one opening, else the latest choice under the shown head. */
    pending: (): number | null => slice.get().placeholder?.workItemId ?? slice.get().underHead,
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
        target,
        placeholder: placeholder ? { workItemId: target.workItemId, error: null } : null,
        underHead: placeholder ? null : target.workItemId,
        // Asked again after its open failed.
        bound: now.bound?.workItemId === target.workItemId && !same(deps.shown(), target) ? null : now.bound,
      });
    },
    /** Chooses a session of the shown work item, under the shown head. */
    chooseSession: (target: Target): void => update({ target, underHead: target.workItemId }),
    /**
     * Settles the choice: nothing is asked while the page shows what the server last took, or what it shows with nothing taken since; an answer
     * whose scope has not come yet is corrected by asking again.
     */
    settle: (): void => {
      const now = slice.get();

      if (now.target !== null && same(deps.shown(), now.target) && now.request === null && (now.bound === null || same(now.bound, now.target))) {
        update({ bound: now.target });
      } else {
        ask();
      }
    },
    ask,
    /** The route's work item at the start, opening under its own head once the stream opens. */
    start: (workItemId: number): void => update({ target: { workItemId, sessionId: null }, placeholder: { workItemId, error: null } }),
    /** Try again: the failed open is asked once more; false with none failed. */
    retry: (): boolean => {
      const now = slice.get();

      if (now.placeholder?.error == null) {
        return false;
      }

      update({ placeholder: { ...now.placeholder, error: null }, bound: null });
      ask();
      return true;
    },
    /** Back from an open that failed: the work item the server still shows is the page's again; answers it, null with none. */
    leave: (): number | null => {
      const shown = deps.shown();

      update({ placeholder: null, underHead: null, target: shown, bound: shown });
      return shown?.workItemId ?? null;
    },
    /** The server shows the work item's new current session, so the page asks for no earlier one again. */
    followCurrent: (): void => {
      const now = slice.get();

      update({ target: now.target && { ...now.target, sessionId: null }, bound: now.bound && { ...now.bound, sessionId: null } });
    },
    /** A new scope came: a pending choice ends with one that comes while no select is outstanding, its own or one the server showed itself. */
    scoped: (): void => {
      const now = slice.get();

      if (now.underHead !== null && now.request === null && same(now.bound, now.target)) {
        update({ underHead: null });
      }
    },
    /** A `hello` came: the work item being opened has come once it shows it. */
    hello: (workItemId: number | null): void => {
      const now = slice.get();

      if (now.placeholder !== null && now.placeholder.error === null && workItemId === now.placeholder.workItemId) {
        update({ placeholder: null });
      }
    },
    /** A new stream has a new key, unbound: nothing it took and no select on it yet. */
    rebind: (): void => update({ bound: null, request: null }),
  };
}

export type SelectionSlice = ReturnType<typeof selection>;
