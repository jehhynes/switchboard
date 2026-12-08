// A row's controls (architecture.md § Web page, State): the form of the control the operator chose, what is entered in it, and whether a control
// runs on the server, which makes the others wait. Only this module writes the slice.
import type { PageAction } from '@switchboard/core/workItemActionRoutes';
import type { Route as Declared } from '@switchboard/core/route';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND } from '@switchboard/core/workItemActionRoutes';
import type { RowControl } from '@switchboard/core/workItemActionRoutes';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import { formDialog } from '../dialogs/dialogModel.js';
import type { FormDialog } from '../dialogs/dialogModel.js';
import type { Store } from '../shell/store.js';
import type { Toast } from '../shell/toast.js';
import type { ListSlice } from './listSlice.js';

export interface RowAction {
  /** The dialog over the page that asks before a control or picks a snooze, with what is entered in it; null with none. */
  readonly dialog: FormDialog | null;
  /** A control runs, so the row's controls wait. */
  readonly acting: boolean;
}

/** What the controls call on the server: a declared route with the page key, a new operation ID, and the clock for a snooze's days. */
export interface RowActionPorts {
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  newOp(): string;
  now(): number;
}

/**
 * Adds the slice to the store and gives its selectors and commands. `list` gives the rows and the selected work item's, `session` the scope a
 * control names, and `toast` shows why a control failed.
 */
export function rowActions(store: Store, ports: RowActionPorts, list: Pick<ListSlice, 'row' | 'rowByKey'>, session: Pick<SessionSlice, 'scope'>, toast: Pick<Toast, 'show' | 'clear'>) {
  const slice = store.own<'rowAction', RowAction>('rowAction', { dialog: null, acting: false });
  const showError = (text: string | null): void => (text === null ? toast.clear('warning') : toast.show(text, 'warning'));
  /** Sets the dialog's entries, while it is open. */
  const entered = (change: (dialog: FormDialog) => FormDialog): void => {
    const { dialog } = slice.get();
    const next = dialog === null ? null : change(dialog);

    if (next !== dialog) {
      slice.set({ ...slice.get(), dialog: next });
    }
  };
  /**
   * Runs a row's control, named by its ID: `row-action` on the selected work item, or `pool-action` on a pool ticket; the server checks again that
   * its row still offers it.
   */
  const run = async (key: string, { id, label }: PageAction, extra: RowControl): Promise<void> => {
    const row = list.rowByKey(key);

    slice.set({ ...slice.get(), acting: true });

    const answer =
      row === null
        ? { failed: { status: 409, body: { error: 'This work item is no longer in the list.' } } }
        : row.workItemId !== null
          ? await ports.callRoute(ROW_ACTION, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), workItemId: row.workItemId, id, ...extra })
          : await ports.callRoute(POOL_ACTION, { opId: ports.newOp(), ticketId: row.ticketId ?? -1, id, ...extra });

    slice.set({ dialog: null, acting: false });
    showError('failed' in answer ? String(answer.failed.body['error'] ?? `${label.replace(/…$/, '')} did not work (status ${answer.failed.status}).`) : null);
  };

  return {
    // ---- Selectors ----
    dialog: (): FormDialog | null => slice.get().dialog,
    acting: (): boolean => slice.get().acting,
    subscribe: slice.subscribe,

    // ---- Commands ----
    /**
     * A control of a row's menu, the header's for the open work item or a pool ticket's in the list: one with a form opens it, any other runs at
     * once. A work item's controls run only on the open one, as the server checks.
     */
    choose: (key: string, id: string): void => {
      const row = list.rowByKey(key);
      const action = row?.actions.find((one) => one.id === id);

      if (row === null || action === undefined || slice.get().acting || (row.workItemId !== null && row.workItemId !== list.row()?.workItemId)) {
        return;
      }

      if (action.form === null) {
        void run(key, action, {});
      } else {
        slice.set({ ...slice.get(), dialog: formDialog(key, action, action.form, ports.now()) });
      }
    },
    /** A row's VS Code control on the selected work item: the server opens its window in VS Code, or says why not. */
    runCommand: async (): Promise<void> => {
      const row = list.row();

      // The selected row is always a work item's.
      if (row === null || row.workItemId === null || slice.get().acting) {
        return;
      }

      slice.set({ ...slice.get(), acting: true });

      const answer = await ports.callRoute(ROW_COMMAND, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), workItemId: row.workItemId });

      slice.set({ ...slice.get(), acting: false });
      showError('value' in answer ? null : String(answer.failed.body['error'] ?? `Open in VS Code did not work (status ${answer.failed.status}).`));
    },
    /** Runs the dialog's control with what its form sends. */
    go: (sent: RowControl): void => {
      const { dialog, acting } = slice.get();

      if (dialog !== null && !acting) {
        void run(dialog.row, dialog.action, sent);
      }
    },
    /** Closes the dialog. */
    cancel: (): void => {
      if (slice.get().dialog !== null) slice.set({ ...slice.get(), dialog: null });
    },
    /** The dialog's field at `index` holds `value`. */
    enter: (index: number, value: string): void => entered((dialog) => (index in dialog.values ? { ...dialog, values: dialog.values.map((one, at) => (at === index ? value : one)) } : dialog)),
    /** A wake field's date picked, which chooses On, or cleared. */
    pick: (index: number, day: string): void => entered((dialog) => ({ ...dialog, day, values: day === '' ? dialog.values : dialog.values.map((one, at) => (at === index ? 'date' : one)) })),
  };
}

export type RowActions = ReturnType<typeof rowActions>;
