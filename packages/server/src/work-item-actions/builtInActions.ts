// The built-in work item actions, each an operator event the flow runs (PRD R27), in the row menu's order.
import { activeSession, groupOf, ownPrompt, retries } from '@switchboard/core/group';
import { deleteConfirm, isStoppableSession, waitsInTerminal } from '../read-model/rows.js';
import type { ControlIcon, RowOperatorEvent } from '../read-model/rows.js';
import { workAction } from './workActions.js';
import type { ActionForm, ActionOffer, ActionRow, PageActionExtra, WorkAction, WorkActionEntry } from './workActions.js';

/** The fields an action's input sets on its event. */
type Fields = Record<string, string | number | null>;

/** An offer before the action's event names what the page takes it for and the row's main action is marked; its icon is one the font has. */
type Offered = Omit<ActionOffer, 'action' | 'main' | 'icon'> & { icon: ControlIcon };

/**
 * The row's main action, which it shows as its button, on a Blocked on you, Ready for review or Unstarted row: Start, or Start with prompt… for
 * an ad-hoc or task work item (PRD R77), Approve, or Retry; a pool ticket's Start once triage chose a playbook, or Triage again after a failed
 * triage (PRD R48). None while the session waits in its terminal, which the operator answers there (PRD R41, R70, R95).
 */
function mainOf(row: ActionRow): string | null {
  if ('pool' in row) {
    return row.pool.triage?.error != null ? 'triage-again' : row.pool.triage?.playbook != null ? 'start' : null;
  }

  const { item } = row;
  const group = groupOf(item);

  if (group === 'progress' || group === 'done' || (isStoppableSession(activeSession(item)) && waitsInTerminal(activeSession(item)))) {
    return null;
  }

  return item.status === 'unstarted' ? (ownPrompt(item) === null ? 'start' : 'start-with-prompt') : item.status === 'awaiting-approval' ? 'approve' : retries(item) ? 'retry' : null;
}

/**
 * The text an input form asks for, set as its field, and a changed choice as the choice's field; why not when neither is given or the choice is
 * not one offered. An action without a form takes nothing.
 */
function formInput(sent: PageActionExtra, offer: ActionOffer): { value: Fields } | { refused: string } {
  const form = offer.input;

  if (form === undefined) {
    return { value: {} };
  }

  const text = (sent.text ?? '').trim();
  const choice = form.choice === undefined || sent.choice == null || sent.choice === form.choice.value ? null : sent.choice;

  if (choice !== null && !form.choice!.values.includes(choice)) {
    return { refused: `Choose one of the offered ${form.choice!.label.toLowerCase()}s.` };
  }

  if (text === '' && choice === null) {
    return { refused: `Type the ${form.field === 'text' ? 'comment' : form.field} first.` };
  }

  return { value: { [form.field]: text, ...(choice === null ? {} : { [form.choice!.field]: choice }) } };
}

/** Snooze's wake time, or null for until the ticket changes, and its comment when there is one (PRD R49). */
function snoozeInput(sent: PageActionExtra): { value: Fields } {
  return { value: { until: sent.until, ...(sent.comment === null ? {} : { comment: sent.comment }) } };
}

/**
 * An action that sends the flow `event` of the row it is offered on, with the fields its input sets; `offer` gives what the row shows, and the
 * event's type is what the page takes it for.
 */
function flowAction(id: string, offer: (row: ActionRow) => Offered | null, event: (row: ActionRow) => RowOperatorEvent, input: WorkAction<Fields>['input'] = formInput): WorkActionEntry {
  return workAction<Fields>(id, {
    offer: (row) => {
      const offered = offer(row);

      return offered === null ? null : { ...offered, action: event(row).type, main: mainOf(row) === id };
    },
    input,
    run: (fields, row, ports) => ports.send({ ...event(row), ...fields } as RowOperatorEvent),
  });
}

/** The row's work item, or null on a pool ticket's row. */
const itemOf = (row: ActionRow) => ('item' in row ? row.item : null);

/** The ticket of the row. */
const ticketOf = (row: ActionRow) => ('item' in row ? row.item.ticket : row.pool.ticket);

/** A work item's event of `type`, which only a work item's row offers. */
const onItem =
  (type: 'approve' | 'stop' | 'retry' | 'mark-done' | 'reopen' | 'delete' | 'comment' | 'reset-position') =>
  (row: ActionRow): RowOperatorEvent =>
    ({ type, workItemId: itemOf(row)!.id }) as RowOperatorEvent;

/** Start on a work item, or a pool ticket's pick, which starts triage's playbook (PRD R48). */
const startEvent = (row: ActionRow): RowOperatorEvent => ('item' in row ? { type: 'start', workItemId: row.item.id } : { type: 'pick', ticketId: row.pool.ticket.id });

/** Start with guidance…'s form: guidance that the task session's prompt ends with (PRD R77), and the playbook when there is another to choose (PRD R35). */
function guidance(playbook: string | null, playbooks: string[]): ActionForm {
  const choice = playbook !== null && playbooks.length > 1 ? { choice: { field: 'playbook', label: 'Playbook', value: playbook, values: playbooks } } : {};

  return { question: 'Start with guidance', detail: "Switchboard adds your guidance to the end of the session's prompt.", field: 'guidance', action: 'Start', ...choice };
}

/** Whether a pool ticket's row offers Start: once triage chose a playbook, unless triage failed. */
const picks = (row: ActionRow): boolean => mainOf(row) === 'start' && 'pool' in row;

/** Whether the row offers Snooze…: a pool ticket's, or a work item's not done or snoozed. */
const snoozes = (row: ActionRow): boolean => 'pool' in row || row.item.status !== 'done' || row.item.ticket.snoozed;

/** Where a Ready for review row is in its group's list order, or -1 outside it. */
const placeOf = (row: ActionRow): { index: number; order: number[] } => ('item' in row && row.order !== null ? { index: row.order.indexOf(row.item.id), order: row.order } : { index: -1, order: [] });

/** A Move control's event: the work item placed after `after`, or first when null (PRD R73). */
const moveEvent = (after: (index: number, order: number[]) => number | null) => (row: ActionRow): RowOperatorEvent => {
  const { index, order } = placeOf(row);

  return { type: 'move', workItemId: itemOf(row)!.id, after: after(index, order) };
};

/** The built-in work item actions, in the row menu's order within each group. */
export const BUILT_IN_ACTIONS: readonly WorkActionEntry[] = [
  flowAction('start', (row) => (itemOf(row)?.status === 'unstarted' || picks(row) ? { label: 'Start', icon: 'play', group: 'work' } : null), startEvent),
  // Start, after the page asks for guidance, and for the playbook when there is another (PRD R35, R77).
  flowAction(
    'start-with-guidance',
    (row) => {
      const item = itemOf(row);

      if (item !== null) {
        return item.status === 'unstarted' && ownPrompt(item) === null ? { label: 'Start with guidance…', icon: 'comment', group: 'work', input: guidance(item.playbook, item.playbookChoices) } : null;
      }

      return picks(row) && 'pool' in row ? { label: 'Start with guidance…', icon: 'comment', group: 'work', input: guidance(row.pool.triage?.playbook ?? null, row.pool.playbookChoices) } : null;
    },
    startEvent,
  ),
  // Start, after the operator reads and edits the prompt of an ad-hoc or task work item, which later starts keep (PRD R77).
  flowAction(
    'start-with-prompt',
    (row) => {
      const item = itemOf(row);
      const prompt = item?.status === 'unstarted' ? ownPrompt(item) : null;

      return prompt === null ? null : { label: 'Start with prompt…', icon: 'edit', group: 'work', input: { question: 'Start with prompt', detail: 'The session runs this prompt. Switchboard keeps your changes for later starts.', field: 'prompt', action: 'Start', text: prompt } };
    },
    startEvent,
  ),
  flowAction('approve', (row) => (itemOf(row)?.status === 'awaiting-approval' ? { label: 'Approve', icon: 'check', group: 'work' } : null), onItem('approve')),
  // Processes an ended Code Mode session left can keep it from resuming, so Stop session ends them (PRD R95); the page asks first.
  flowAction(
    'stop',
    (row) => {
      const item = itemOf(row);
      const session = item === null ? null : activeSession(item);
      // A session a message resumes is one Switchboard reaches in every state, so Stop ends it while it starts or after a release too.
      const stops = item !== null && (isStoppableSession(session) || session?.view.messageResumes === true || (session === null && (item.leftovers?.length ?? 0) > 0));

      return stops ? { label: 'Stop session', icon: 'debug-stop', group: 'work', confirm: { question: `Stop the session for ${row.ticket}?`, detail: "Switchboard stops the session's process. The work item then waits for you: as Stopped by you, or for your approval if one was pending.", action: 'Stop session' } } : null;
    },
    onItem('stop'),
  ),
  // Retries from the step that failed, or setup that stopped at a usage limit (PRD R34, R111).
  flowAction(
    'retry',
    (row) => {
      const item = itemOf(row);

      return item !== null && retries(item) && activeSession(item) === null ? { label: 'Retry', icon: 'refresh', group: 'work' } : null;
    },
    onItem('retry'),
  ),
  // A pool ticket's triage again, after a failed triage (PRD R48).
  flowAction('triage-again', (row) => (mainOf(row) === 'triage-again' ? { label: 'Triage again', icon: 'search', group: 'work' } : null), (row) => ({ type: 'retriage-pool', ticketId: ticketOf(row).id })),
  flowAction('mark-done', (row) => (itemOf(row) !== null && itemOf(row)!.status !== 'done' ? { label: 'Mark done', icon: 'pass', group: 'state' } : null), onItem('mark-done')),
  flowAction('reopen', (row) => (itemOf(row)?.status === 'done' && itemOf(row)!.reopenable ? { label: 'Reopen', icon: 'issue-reopened', group: 'state' } : null), onItem('reopen')),
  // Snooze… asks for the wake time and a comment; Unsnooze shows while snoozed, so a snoozed ticket can take a new wake time without waking first (PRD R49).
  flowAction('snooze', (row) => (snoozes(row) ? { label: 'Snooze…', icon: 'clockface', group: 'state' } : null), (row) => ({ type: 'snooze', ticketId: ticketOf(row).id }), snoozeInput),
  flowAction('unsnooze', (row) => (snoozes(row) && ticketOf(row).snoozed ? { label: 'Unsnooze', icon: 'debug-restart', group: 'state' } : null), (row) => ({ type: 'restore', ticketId: ticketOf(row).id })),
  // A note on the work item, which its row shows in a tooltip on line 2 (PRD R87).
  flowAction('comment', (row) => (itemOf(row) === null ? null : { label: 'Add comment…', icon: 'comment', group: 'notes', input: { question: 'Add comment', detail: 'Shown on the work item only; it is not sent to the ticket.', field: 'text', action: 'Add' } }), onItem('comment')),
  // Ready for review's order, from the row's neighbours, and Reset position once the operator moved it (PRD R73).
  flowAction('move-to-top', (row) => (placeOf(row).index > 0 ? { label: 'Move to top', icon: 'arrow-circle-up', group: 'order' } : null), moveEvent(() => null)),
  flowAction('move-up', (row) => (placeOf(row).index > 0 ? { label: 'Move up', icon: 'arrow-up', group: 'order' } : null), moveEvent((index, order) => (index > 1 ? order[index - 2]! : null))),
  flowAction(
    'move-down',
    (row) => {
      const { index, order } = placeOf(row);

      return index >= 0 && index < order.length - 1 ? { label: 'Move down', icon: 'arrow-down', group: 'order' } : null;
    },
    moveEvent((index, order) => order[index + 1]!),
  ),
  flowAction('reset-position', (row) => (placeOf(row).index >= 0 && itemOf(row)!.orderAt !== null ? { label: 'Reset position', icon: 'discard', group: 'order' } : null), onItem('reset-position')),
  // A starting session has no short ID to stop yet, except one the server holds, which it ends once its start returns (PRD R120).
  flowAction(
    'delete',
    (row) => {
      const item = itemOf(row);
      const session = item === null ? null : activeSession(item);
      const heldStart = session?.state === 'starting' && session.view.noMessages === null;

      return item === null || (session?.state === 'starting' && !heldStart) ? null : { label: 'Delete', icon: 'trash', group: 'asking', confirm: deleteConfirm(item, heldStart || isStoppableSession(session)) };
    },
    onItem('delete'),
  ),
];
