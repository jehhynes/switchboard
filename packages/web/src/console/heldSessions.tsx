import type { HeldView } from '@switchboard/core/heldRoutes';
import { HELD_LIST, HELD_OPEN, HELD_STOP } from '@switchboard/core/heldRoutes';
import { ListDialogFrame as Frame } from '../list/listDialogFrame.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
export type HeldSessionsDialog = { kind: 'held'; rows: HeldRow[] | null; busy: boolean; refreshing: boolean; listError: string | null; error: string | null; result: string | null; stopping: HeldRow | null };


/** A session in the server's read model (PRD R94). */
/** A row of Held sessions, as the server lists it. */
export type HeldRow = HeldView;


export function HeldDialog({ dialog }: { dialog: HeldSessionsDialog }) {
  const stopping = dialog.stopping;
  return <Frame title="Held sessions" wide="held-dialog" close buttons={<button type="button" class="dialog-button secondary" data-action="list-held-refresh" disabled={dialog.busy}>Refresh</button>}>
    <p class="dialog-detail">Sessions Switchboard keeps running in the background, with or without a work item. Stop ends a session's process.</p>
    {dialog.error === null ? null : <p class="dialog-error" role="alert">{dialog.error}</p>}
    {dialog.listError === null ? null : <p class="dialog-error" role="alert">{dialog.listError}</p>}
    {dialog.result === null ? null : <p role="status">{dialog.result}</p>}
    {stopping === null ? null : <div class="held-confirm" role="group" aria-label="Confirm Stop">
      <h3 class="dialog-title">{stopping.orphan ? `Stop held session ${stopping.session}?` : `Stop the held session of ${stopping.item}?`}</h3>
      <p class="dialog-detail">{`Session ${stopping.session} in ${stopping.cwd}. Its process ends and anything it is doing stops.`}</p>
      <div class="dialog-buttons"><button type="button" class="dialog-button secondary" data-action="list-held-cancel" disabled={dialog.busy}>Cancel</button><button type="button" class="dialog-button primary danger" data-action="list-held-confirm" disabled={dialog.busy}>Stop</button></div>
    </div>}
    {dialog.rows === null ? (dialog.listError === null ? <p class="dialog-detail" role="status">Loading…</p> : null) : dialog.rows.length === 0 ? <p class="dialog-detail">No held sessions. They appear here while they run.</p> : <div class="held-rows">
      {dialog.rows.map((row) => <section class="held-row" key={row.session} aria-label={`${row.item}: ${row.session}`}>
        <dl>{[['Work item', row.item], ['Switchboard ID', row.session], ['Claude ID', row.nativeSessionId], ['Folder', row.cwd], ['State', row.state], ['Idle', row.idle], ['Memory', row.memory], ['Terminals', String(row.clients)]].map(([label, value]) => <div key={label}><dt>{label}</dt><dd title={value}>{value}</dd></div>)}</dl>
        <div class="dialog-buttons"><button type="button" class="dialog-button secondary" data-action="list-held-open" data-id={row.session} disabled={dialog.busy || row.terminal === null}>Open in terminal</button><button type="button" class="dialog-button secondary" data-action="list-held-stop" data-id={row.session} disabled={dialog.busy || row.exited}>Stop</button></div>
      </section>)}
    </div>}
  </Frame>;
}
export function heldSessions(current: () => HeldSessionsDialog | null, show: (dialog: HeldSessionsDialog) => void, closeMenu: () => void, post: Post, redraw: () => void, dialogHost: HTMLElement) {
  let heldTimer: ReturnType<typeof setTimeout> | null = null;
  let heldRead = 0;
  const refreshHeld = async (dialog: HeldSessionsDialog): Promise<void> => {
    if (dialog.busy || dialog.refreshing || current() !== dialog) return;
    if (heldTimer !== null) clearTimeout(heldTimer);
    dialog.refreshing = true;
    const read = ++heldRead;
    const answer = await call(post, HELD_LIST, {});
    dialog.refreshing = false;
    if (current() !== dialog) return;
    if (read !== heldRead) {
      void refreshHeld(dialog);
      return;
    }
    if ('value' in answer) {
      dialog.rows = answer.value.held;
      dialog.listError = null;
    } else dialog.listError = String(answer.failed.body['error'] ?? 'Held sessions could not be listed.');
    redraw();
    heldTimer = setTimeout(() => { if (dialog.stopping === null) void refreshHeld(dialog); }, 5000);
  };
  const heldAction = async (command: 'held-stop' | 'held-open', id: string): Promise<void> => {
    const dialog = current();
    if (dialog?.kind !== 'held' || dialog.busy) return;
    heldRead++;
    dialog.busy = true;
    dialog.error = null;
    dialog.result = null;
    redraw();
    const answer = command === 'held-stop' ? await call(post, HELD_STOP, { id }) : await call(post, HELD_OPEN, { id });
    if (current() !== dialog) return;
    dialog.busy = false;
    if ('failed' in answer) dialog.error = String(answer.failed.body['error'] ?? 'The server did not answer.');
    else dialog.result = command === 'held-stop' ? `Stopped held session ${id}.` : 'Opening terminal…';
    dialog.stopping = null;
    redraw();
    await refreshHeld(dialog);
  };
  /** Held sessions' dialog, from More actions or a notice's Review. */
  const openHeld = (): void => {
    closeMenu();
    const dialog: HeldSessionsDialog = { kind: 'held', rows: null, busy: false, refreshing: false, listError: null, error: null, result: null, stopping: null };
    show(dialog);
    redraw();
    void refreshHeld(dialog);
    dialogHost.querySelector<HTMLElement>('.dialog-close')?.focus();
  };

  const click = (held: HeldSessionsDialog, action: string, button: HTMLElement): void => {
      if (action === 'list-held-refresh') { held.error = null; void refreshHeld(held); }
      else if (action === 'list-held-open') void heldAction('held-open', button!.dataset['id'] ?? '');
      else if (action === 'list-held-confirm' && held.stopping !== null) void heldAction('held-stop', held.stopping.session);
      else if (action === 'list-held-cancel') { held.stopping = null; void refreshHeld(held); }
      else if (action === 'list-held-stop' && !held.busy) {
        held.stopping = held.rows?.find((row) => row.session === button!.dataset['id'] && !row.exited) ?? null;
        redraw();
        dialogHost.querySelector<HTMLElement>('[data-action="list-held-cancel"]')?.focus();
      }
  };
  const close = (): void => { if (heldTimer !== null) clearTimeout(heldTimer); };
  return { openHeld, click, close };
}
