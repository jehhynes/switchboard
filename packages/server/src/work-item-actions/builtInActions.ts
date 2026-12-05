// The built-in work item actions, each an operator event the flow runs (PRD R27), in the row menu's order.
import { activeSession, groupOf, ownPrompt, retries } from '@switchboard/core/group';
import { deleteConfirm, isStoppableSession, waitsInTerminal } from '../read-model/rows.js';
import type { ControlIcon, RowOperatorEvent } from '../read-model/rows.js';
import { workAction } from './workActions.js';
import type { RowControl } from '@switchboard/core/rowRoutes';
import type { ActionForm, ActionOffer, ActionRow, FormField, WorkActionEntry } from './workActions.js';

/** The fields an action's input sets on its event. */
type Fields = Record<string, string | number | null>;

/** An offer before the row's main action is marked; its icon is one the font has. */
type Offered = Omit<ActionOffer, 'main' | 'icon'> & { icon: ControlIcon };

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
 * The fields the page sent for the offer's form, each read by its key and set as its event's field: a trimmed text, a labelled one only when
 * not blank, a choice changed from the first, and a wake time. Why not when the choice is not one offered, or when no field is given: every
 * text blank and every choice unchanged. An action without a form takes nothing.
 */
function formInput(sent: RowControl, offer: ActionOffer): { value: Fields } | { refused: string } {
  const fields = offer.form?.fields ?? [];
  const value: Fields = {};
  let given = fields.length === 0;

  for (const field of fields) {
    if (field.kind === 'wake') {
      value[field.sets] = sent[field.key] ?? null;
      given = true;
    } else if (field.kind === 'choice') {
      const choice = sent[field.key] ?? null;

      if (choice !== null && choice !== field.value) {
        if (!field.values.includes(choice)) {
          return { refused: `Choose one of the offered ${field.label.toLowerCase()}s.` };
        }

        value[field.sets] = choice;
        given = true;
      }
    } else {
      const text = (sent[field.key] ?? '').trim();

      if (text !== '' || field.label === null) {
        value[field.sets] = text;
      }

      given ||= text !== '';
    }
  }

  if (!given) {
    const named = fields.find((field) => field.kind === 'text')?.sets ?? 'text';

    return { refused: `Type the ${named === 'text' ? 'comment' : named} first.` };
  }

  return { value };
}

/** A form that asks `question` and goes ahead with `action`, with no subtitle, detail or fields unless given. */
const form = (asks: Pick<ActionForm, 'question' | 'action'> & Partial<ActionForm>): ActionForm => ({ subtitle: null, detail: null, danger: false, fields: [], ...asks });

/** A form's main text box, sent as `text`, set as `sets` and holding `text` at first. */
const mainText = (sets: string, text: string | null = null): FormField => ({ kind: 'text', key: 'text', sets, label: null, text, placeholder: null });

/** An action that sends the flow `event` of the row it is offered on, with the fields its input sets; `offer` gives what the row shows. */
function flowAction(id: string, offer: (row: ActionRow) => Offered | null, event: (row: ActionRow) => RowOperatorEvent): WorkActionEntry {
  return workAction<Fields>(id, {
    offer: (row) => {
      const offered = offer(row);

      return offered === null ? null : { ...offered, main: mainOf(row) === id };
    },
    input: formInput,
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
  const choice: FormField[] = playbook !== null && playbooks.length > 1 ? [{ kind: 'choice', key: 'choice', sets: 'playbook', label: 'Playbook', value: playbook, values: playbooks }] : [];

  return form({ question: 'Start with guidance', detail: "Switchboard adds your guidance to the end of the session's prompt.", action: 'Start', fields: [...choice, mainText('guidance')] });
}

/** Snooze…'s form over the ticket's title: the wake time and a comment, which the snoozed row shows (PRD R49). */
const snoozeForm = (title: string): ActionForm =>
  form({ question: 'Snooze', subtitle: title, action: 'Snooze', fields: [{ kind: 'wake', key: 'until', sets: 'until', label: 'Wake on' }, { kind: 'text', key: 'comment', sets: 'comment', label: 'Comment', text: null, placeholder: 'Optional, such as what it waits for' }] });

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
        return item.status === 'unstarted' && ownPrompt(item) === null ? { label: 'Start with guidance…', icon: 'comment', group: 'work', form: guidance(item.playbook, item.playbookChoices) } : null;
      }

      return picks(row) && 'pool' in row ? { label: 'Start with guidance…', icon: 'comment', group: 'work', form: guidance(row.pool.triage?.playbook ?? null, row.pool.playbookChoices) } : null;
    },
    startEvent,
  ),
  // Start, after the operator reads and edits the prompt of an ad-hoc or task work item, which later starts keep (PRD R77).
  flowAction(
    'start-with-prompt',
    (row) => {
      const item = itemOf(row);
      const prompt = item?.status === 'unstarted' ? ownPrompt(item) : null;

      return prompt === null ? null : { label: 'Start with prompt…', icon: 'edit', group: 'work', form: form({ question: 'Start with prompt', detail: 'The session runs this prompt. Switchboard keeps your changes for later starts.', action: 'Start', fields: [mainText('prompt', prompt)] }) };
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
      // A session a message resumes is one Switchboard reaches in every state, so Stop ends it while it starts or after a release too, and an
      // ended session while the server resumes it.
      const stops = item !== null && (isStoppableSession(session) || session?.view.messageResumes === true || (session === null && ((item.leftovers?.length ?? 0) > 0 || item.resuming === true)));

      return stops ? { label: 'Stop session', icon: 'debug-stop', group: 'work', form: form({ question: `Stop the session for ${row.ticket}?`, detail: "Switchboard stops the session's process. The work item then waits for you: as Stopped by you, or for your approval if one was pending.", action: 'Stop session', danger: true }) } : null;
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
  flowAction('snooze', (row) => (snoozes(row) ? { label: 'Snooze…', icon: 'clockface', group: 'state', form: snoozeForm(ticketOf(row).title) } : null), (row) => ({ type: 'snooze', ticketId: ticketOf(row).id })),
  flowAction('unsnooze', (row) => (snoozes(row) && ticketOf(row).snoozed ? { label: 'Unsnooze', icon: 'debug-restart', group: 'state' } : null), (row) => ({ type: 'restore', ticketId: ticketOf(row).id })),
  // A note on the work item, which its row shows in a tooltip on line 2 (PRD R87).
  flowAction('comment', (row) => (itemOf(row) === null ? null : { label: 'Add comment…', icon: 'comment', group: 'notes', form: form({ question: 'Add comment', detail: 'Shown on the work item only; it is not sent to the ticket.', action: 'Add', fields: [mainText('text')] }) }), onItem('comment')),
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
      const heldStart = session?.state === 'starting' && session.view.held;

      return item === null || (session?.state === 'starting' && !heldStart) ? null : { label: 'Delete', icon: 'trash', group: 'asking', form: form({ ...deleteConfirm(item, heldStart || isStoppableSession(session), { labels: 'item' in row ? row.labels : {} }), danger: true }) };
    },
    onItem('delete'),
  ),
];
