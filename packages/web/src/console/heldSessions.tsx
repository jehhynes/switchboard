// Held sessions (PRD R94), from More actions or a notice's Review: the `held` slice, which holds what the dialog lists and asks, its commands, and
// the dialog. Only this module writes the slice.
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { HeldView } from '@switchboard/shared/routes/heldRoutes';
import { HELD_LIST, HELD_STOP } from '@switchboard/shared/routes/heldRoutes';
import { ListDialogFrame as Frame } from '../list/listDialogFrame.js';
import type { HeaderDialog } from '../list/headerDialog.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Store } from '../shell/store.js';

/** A row of Held sessions, as the server lists it. */
export type HeldRow = Readonly<HeldView>;

/** What the dialog shows: the rows, null while they load; the Stop it asks to confirm; and the outcome of the last read and Stop. */
interface Held {
  readonly rows: readonly HeldRow[] | null;
  readonly busy: boolean;
  readonly listError: string | null;
  readonly error: string | null;
  readonly result: string | null;
  readonly stopping: HeldRow | null;
}

const LOADING: Held = { rows: null, busy: false, listError: null, error: null, result: null, stopping: null };

/** How long after a read the dialog reads the list again while no Stop waits to be confirmed. */
const HELD_REFRESH_MS = 5000;

/** Adds the held slice to the store; `dialogs` shows the dialog, and `signal` ends its timer with the page. */
export function heldSessions(store: Store, post: Post, dialogs: HeaderDialog, signal: AbortSignal) {
  const slice = store.own<'held', Held>('held', LOADING);
  const update = (change: Partial<Held>): void => slice.set({ ...slice.get(), ...change });
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Each opening of the dialog, so an answer for one closed since changes nothing.
  let sheet = 0;
  // Each read of the list, so a read that a Stop or a later read overtook is asked again.
  let read = 0;
  let refreshing: number | null = null;
  const stopTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const live = (opened: number): boolean => !signal.aborted && opened === sheet && dialogs.shown() === 'held';

  signal.addEventListener('abort', stopTimer);

  const refresh = async (): Promise<void> => {
    const opened = sheet;

    if (slice.get().busy || refreshing === opened || !live(opened)) return;
    stopTimer();
    refreshing = opened;

    const asked = ++read;
    const answer = await call(post, HELD_LIST, {});

    if (refreshing === opened) refreshing = null;
    if (!live(opened)) return;

    if (asked !== read) {
      void refresh();
      return;
    }

    update('value' in answer ? { rows: answer.value.held, listError: null } : { listError: String(answer.failed.body['error'] ?? 'Held sessions could not be listed.') });
    timer = setTimeout(() => {
      if (slice.get().stopping === null) void refresh();
    }, HELD_REFRESH_MS);
  };

  return {
    get: (): Held => slice.get(),
    subscribe: slice.subscribe,
    /** Opens the dialog, which lists the held sessions at once and every `HELD_REFRESH_MS` after. */
    open: (): void => {
      sheet++;
      refreshing = null;
      stopTimer();
      slice.set(LOADING);
      dialogs.open('held');
      void refresh();
    },
    close: (): void => {
      stopTimer();
      dialogs.close();
    },
    /** Refresh: reads the list again, clearing a Stop's refusal. */
    refresh: (): void => {
      update({ error: null });
      void refresh();
    },
    /** A row's Stop, which asks first. */
    ask: (row: HeldRow): void => {
      if (!slice.get().busy) update({ stopping: row });
    },
    /** Cancel takes the question away and reads the list again. */
    cancel: (): void => {
      update({ stopping: null });
      void refresh();
    },
    /** Stop confirmed: the server ends the session's process; the outcome shows, then the list is read again. */
    stop: async (): Promise<void> => {
      const opened = sheet;
      const { busy, stopping } = slice.get();

      if (busy || stopping === null || !live(opened)) return;

      read++;
      update({ busy: true, error: null, result: null });

      const answer = await call(post, HELD_STOP, { id: stopping.session });

      if (!live(opened)) return;

      update({ busy: false, stopping: null, ...('failed' in answer ? { error: String(answer.failed.body['error'] ?? 'The server did not answer.') } : { result: `Stopped held session ${stopping.session}.` }) });
      await refresh();
    },
  };
}

export type HeldSessions = ReturnType<typeof heldSessions>;

/** The dialog: each held session with its Stop, and the question that confirms one. */
export function HeldDialog({ held }: { held: HeldSessions }) {
  const dialog = held.get();
  const stopping = dialog.stopping;
  const cancel = useRef<HTMLButtonElement>(null);

  // The question takes the focus as it shows.
  useLayoutEffect(() => {
    if (stopping !== null) cancel.current?.focus();
  }, [stopping]);

  return <Frame title="Held sessions" wide="held-dialog" close dismiss={() => held.close()} focus=".dialog-close" buttons={<button type="button" class="dialog-button secondary" data-action="list-held-refresh" disabled={dialog.busy} onClick={() => held.refresh()}>Refresh</button>}>
    <p class="dialog-detail">Sessions Switchboard keeps running in the background, with or without a work item. Stop ends a session's process.</p>
    {dialog.error === null ? null : <p class="dialog-error" role="alert">{dialog.error}</p>}
    {dialog.listError === null ? null : <p class="dialog-error" role="alert">{dialog.listError}</p>}
    {dialog.result === null ? null : <p role="status">{dialog.result}</p>}
    {stopping === null ? null : <div class="held-confirm" role="group" aria-label="Confirm Stop">
      <h3 class="dialog-title">{stopping.orphan ? `Stop held session ${stopping.session}?` : `Stop the held session of ${stopping.item}?`}</h3>
      <p class="dialog-detail">{`Session ${stopping.session} in ${stopping.cwd}. Its process ends and anything it is doing stops.`}</p>
      <div class="dialog-buttons"><button ref={cancel} type="button" class="dialog-button secondary" data-action="list-held-cancel" disabled={dialog.busy} onClick={() => held.cancel()}>Cancel</button><button type="button" class="dialog-button primary danger" data-action="list-held-confirm" disabled={dialog.busy} onClick={() => void held.stop()}>Stop</button></div>
    </div>}
    {dialog.rows === null ? (dialog.listError === null ? <p class="dialog-detail" role="status">Loading…</p> : null) : dialog.rows.length === 0 ? <p class="dialog-detail">No held sessions. They appear here while they run.</p> : <div class="held-rows">
      {dialog.rows.map((row) => <section class="held-row" key={row.session} aria-label={`${row.item}: ${row.session}`}>
        <dl>{[['Work item', row.item], ['Switchboard ID', row.session], ['Agent ID', row.nativeSessionId], ['Folder', row.cwd], ['State', row.state], ['Idle', row.idle], ['Memory', row.memory], ['Terminals', String(row.clients)]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd title={value}>{value}</dd></div>)}</dl>
        <div class="dialog-buttons"><button type="button" class="dialog-button secondary" data-action="list-held-stop" data-id={row.session} disabled={dialog.busy || row.exited} onClick={() => held.ask(row)}>Stop</button></div>
      </section>)}
    </div>}
  </Frame>;
}
