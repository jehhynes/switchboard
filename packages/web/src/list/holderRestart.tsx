// Restart held sessions (architecture.md § Restarting the holder), from the holder notice's Restart and resume: the `holderRestart` slice, which
// holds whether the restart is on its way and why the server refused it, its commands, and the dialog. Only this module writes the slice.
import type { NoticeAction, PageHeader } from '@switchboard/shared/routes/listHeaderRoutes';
import { HOLDER_RESTART } from '@switchboard/shared/routes/heldRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import { ListDialogFrame as Frame } from './listDialogFrame.js';

/** The holder notice's Restart and resume, with what it asks first, while the server offers it; null otherwise. */
export function holderRestart(header: PageHeader | null): Extract<NoticeAction, { kind: 'holder-restart' }> | null {
  for (const notice of header?.notices ?? []) {
    if (notice.action?.kind === 'holder-restart') {
      return notice.action;
    }
  }

  return null;
}

interface Restart {
  readonly busy: boolean;
  readonly error: string | null;
}

const READY: Restart = { busy: false, error: null };

/** Adds the holderRestart slice to the store; `dialogs` shows the dialog. */
export function restartHolder(store: Store, post: Post, dialogs: HeaderDialog) {
  const slice = store.own<'holderRestart', Restart>('holderRestart', READY);

  return {
    get: (): Restart => slice.get(),
    subscribe: slice.subscribe,
    open: (): void => {
      slice.set(READY);
      dialogs.open('holder');
    },
    /** Closes the dialog, unless the restart is on its way. */
    close: (): void => {
      if (!slice.get().busy) dialogs.close();
    },
    /** Restart and resume: posts the detail the dialog showed; the dialog closes once the server takes it, and keeps its refusal. */
    go: async (detail: string): Promise<void> => {
      if (slice.get().busy) return;
      slice.set({ busy: true, error: null });

      const answer = await call(post, HOLDER_RESTART, { detail });

      slice.set({ busy: false, error: 'value' in answer ? null : String(answer.failed.body['error'] ?? 'The server did not answer.') });

      if ('value' in answer && dialogs.shown() === 'holder') {
        dialogs.close();
      }
    },
  };
}

export type RestartHolder = ReturnType<typeof restartHolder>;

/** The dialog: the server's question with its action, which follows each list, so a restart begun elsewhere leaves nothing to confirm but its progress. */
export function RestartHolderDialog({ restart, header }: { restart: RestartHolder; header: PageHeader | null }) {
  const { busy, error } = restart.get();
  const confirm = holderRestart(header)?.confirm ?? null;
  const dismiss = (): void => restart.close();
  const refusal = error === null ? null : <p class="dialog-error" role="alert">{error}</p>;

  return confirm === null ? (
    <Frame title="Restart held sessions" close dismiss={dismiss} focus=".dialog-button">
      <p class="dialog-detail">{header?.notices.find((one) => one.id === 'holder-restarting')?.text ?? 'Held sessions run the installed build.'}</p>
      {refusal}
    </Frame>
  ) : (
    <Frame
      title={confirm.question}
      dismiss={dismiss}
      focus=".dialog-button"
      buttons={
        <>
          <button type="button" class="dialog-button secondary" data-action="list-dialog-cancel" data-dismiss disabled={busy} onClick={dismiss}>
            Cancel
          </button>
          <button type="button" class="dialog-button primary" data-action="list-dialog-go" disabled={busy} onClick={() => void restart.go(confirm.detail)}>
            {confirm.action}
          </button>
        </>
      }
    >
      <p class="dialog-detail">{confirm.detail}</p>
      {refusal}
    </Frame>
  );
}
