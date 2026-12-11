// The built-in work item actions, each an operator event the flow runs, in the row menu's order.
import { activeSession, groupOf, ownPrompt, retries, retryOffered } from '@volant/domain/list/group';
import { shownTitle } from '@volant/domain/model';
import { MAX_NAME_CHARS } from '@volant/domain/transitions/operatorActions';
import { NO_ITEM_SESSION } from '@volant/domain/transitions/workItemCommands';
import { workIconShapes } from '../read-model/workIcons.js';
import type { WorkItemView } from '../read-model/snapshot.js';
import { deleteConfirm, isStoppableSession, waitsInTerminal } from '../read-model/rows.js';
import type { ControlIcon, RowOperatorEvent } from '../read-model/rows.js';
import { workAction } from './workActions.js';
import type { RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { ActionForm, ActionOffer, ActionRow, FormField, WorkActionEntry } from './workActions.js';

/** The fields an action's input sets on its event. */
type Fields = Record<string, string | number | null>;

/** An offer before the row's main action is marked; its icon is one the font has. */
type Offered = Omit<ActionOffer, 'main' | 'icon'> & { icon: ControlIcon };

/**
 * The row's main action, which it shows as its button, on a Blocked on you, Ready for review or Unstarted row: Start, or Start with prompt… for
 * an ad-hoc or task work item, Approve, or Retry; a pool ticket's Start once triage chose a playbook, or Triage again after a failed
 * triage. None while the session waits in its terminal, which the operator answers there.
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
 * The fields the page sent for the offer's form, each read by its key and set as its event's field: a trimmed text, a choice changed from the
 * first, and a wake time. Why not when the choice is not one offered, or when no field is given: every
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
    } else if (field.kind === 'text' || field.kind === 'line') {
      const text = (sent[field.key] ?? '').trim();

      value[field.sets] = text;
      given ||= text !== '';
    }
  }

  if (!given) {
    const named = fields.find((field) => field.kind === 'text')?.sets;
    const choice = fields.find((field) => field.kind === 'choice');

    return { refused: named === undefined && choice?.kind === 'choice' ? `Choose another ${choice.label.toLowerCase()}.` : `Type the ${named === undefined || named === 'text' ? 'comment' : named} first.` };
  }

  return { value };
}

/** A form that asks `question` and goes ahead with `action`, with no subtitle, detail or fields unless given. */
const form = (asks: Pick<ActionForm, 'question' | 'action'> & Partial<ActionForm>): ActionForm => ({ subtitle: null, detail: null, danger: false, clear: null, fields: [], ...asks });

/** A form's main text box, sent as `text`, set as `sets` and holding `text` at first. */
const mainText = (sets: string, text: string | null = null): FormField => ({ kind: 'text', key: 'text', sets, text });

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
  (type: 'approve' | 'stop' | 'retry' | 'mark-done' | 'reopen' | 'delete' | 'comment') =>
  (row: ActionRow): RowOperatorEvent =>
    ({ type, workItemId: itemOf(row)!.id }) as RowOperatorEvent;

/** Start on a work item, or a pool ticket's pick, which starts triage's playbook. */
const startEvent = (row: ActionRow): RowOperatorEvent => ('item' in row ? { type: 'start', workItemId: row.item.id } : { type: 'pick', ticketId: row.pool.ticket.id });

/** Start with guidance…'s form: guidance that the task session's prompt ends with, and the playbook when there is another to choose. */
function guidance(playbook: string | null, playbooks: string[]): ActionForm {
  const choice: FormField[] = playbook !== null && playbooks.length > 1 ? [{ kind: 'choice', key: 'choice', sets: 'playbook', label: 'Playbook', value: playbook, values: playbooks }] : [];

  return form({ question: 'Start with guidance', detail: "Volant Code adds your guidance to the end of the session's prompt.", action: 'Start', fields: [...choice, mainText('guidance')] });
}

/**
 * Retry in…'s form, for a setup that Retry runs again with no worktree linked while another provider is registered: the provider, by its label,
 * starting at the latest session's; null when not offered.
 */
function retryInForm(item: WorkItemView): ActionForm | null {
  const labels = Object.values(item.providerLabels);

  if (!retryOffered(item) || item.sessions.at(-1)?.kind !== 'setup' || item.worktree !== null || item.interactive === true || labels.length < 2) {
    return null;
  }

  return form({
    question: 'Retry worktree setup in another provider',
    detail: "Worktree setup starts now in the provider you choose. The task session that follows runs in the playbook's provider.",
    action: 'Retry',
    fields: [{ kind: 'choice', key: 'choice', sets: 'provider', label: 'Provider', value: item.providerLabels[item.latestProvider] ?? item.latestProvider, values: labels }],
  });
}

/**
 * Whether the work item offers Continue on another provider…: a session of it started, another provider is registered, and a new session may
 * start, as New session in this work item… allows: not while it is triaging, queued, setting up or awaiting approval, and a done one only when it
 * can be reopened.
 */
function continues(item: WorkItemView): boolean {
  return item.sessions.some((one) => one.nativeSessionId !== null) && Object.keys(item.providerLabels).length > 1 && !NO_ITEM_SESSION.has(item.status) && (item.status !== 'done' || item.reopenable);
}

/** Continue on another provider…'s form: the provider and model, which the page fills from `handoff-preview`, and a note for the new session. */
const CONTINUE_FORM: ActionForm = form({
  question: 'Continue on another provider',
  detail: "Volant Code writes the work item's user and assistant messages to a file in its artifact folder, stops its session as Stop does, and starts a session on the provider you choose that reads the file first. Tool calls, tool results and attached files are left out.",
  action: 'Continue',
  fields: [
    { kind: 'handoff', key: 'choice', sets: 'target', label: 'Continue on' },
    { kind: 'text', key: 'text', sets: 'note', text: null, label: 'Note for the new session (optional)' },
  ],
});

/** Snooze…'s form over the ticket's title: the wake time, which the snoozed row shows. */
const snoozeForm = (title: string): ActionForm => form({ question: 'Snooze', subtitle: title, action: 'Snooze', fields: [{ kind: 'wake', key: 'until', sets: 'until', label: 'Snooze until' }] });

/** Whether a pool ticket's row offers Start: once triage chose a playbook, unless triage failed. */
const picks = (row: ActionRow): boolean => mainOf(row) === 'start' && 'pool' in row;

/**
 * Customize…'s form: the work item's shown title in a one-line box, with the ticket's title under it while it has a name, its icon, its tile's
 * colour and its pin; Reset while it has a name, an icon or a colour.
 */
function customizeForm(item: WorkItemView): ActionForm {
  const named = item.name != null;

  return form({
    question: 'Customize work item',
    action: 'Save',
    clear: named || item.icon != null || item.color != null ? 'Reset' : null,
    fields: [
      { kind: 'line', key: 'text', sets: 'name', label: 'Name', text: shownTitle(item, item.ticket), max: MAX_NAME_CHARS, ...(named ? { note: `Ticket title: ${item.ticket.title}` } : {}) },
      { kind: 'icon', key: 'icon', sets: 'icon', label: 'Icon', value: item.icon ?? null, shapes: item.icon == null ? null : workIconShapes(item.icon) },
      { kind: 'color', key: 'color', sets: 'color', label: 'Colour', value: item.color ?? null },
      { kind: 'check', key: 'pinned', sets: 'pinned', label: 'Pin to the side bar', value: item.pinnedAt != null },
    ],
  });
}

/** What Customize… sends: each field the page sent, a blank name, no icon or no colour clearing it; a field left out stays as it is. */
type Customized = Omit<Extract<RowOperatorEvent, { type: 'customize' }>, 'type' | 'workItemId'>;

/** Pin or Unpin on a work item's row, as its pin is now. */
const pinAction = (id: 'pin' | 'unpin'): WorkActionEntry =>
  workAction<null>(id, {
    offer: (row) => {
      const item = itemOf(row);

      return item === null || (item.pinnedAt != null) !== (id === 'unpin') ? null : { label: id === 'pin' ? 'Pin' : 'Unpin', icon: id === 'pin' ? 'pin' : 'pinned', group: 'notes', main: false };
    },
    input: () => ({ value: null }),
    run: (_, row, ports) => ports.send({ type: 'customize', workItemId: itemOf(row)!.id, pinned: id === 'pin' }),
  });

/** Whether the row offers Snooze…: a pool ticket's, or a work item's not done or snoozed. */
const snoozes = (row: ActionRow): boolean => 'pool' in row || row.item.status !== 'done' || row.item.ticket.snoozed;

/** The built-in work item actions, in the row menu's order within each group. */
export const BUILT_IN_ACTIONS: readonly WorkActionEntry[] = [
  flowAction('start', (row) => (itemOf(row)?.status === 'unstarted' || picks(row) ? { label: 'Start', icon: 'play', group: 'work' } : null), startEvent),
  // Start, after the page asks for guidance, and for the playbook when there is another.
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
  // Start, after the operator reads and edits the prompt of an ad-hoc or task work item, which later starts keep.
  flowAction(
    'start-with-prompt',
    (row) => {
      const item = itemOf(row);
      const prompt = item?.status === 'unstarted' ? ownPrompt(item) : null;

      return prompt === null ? null : { label: 'Start with prompt…', icon: 'edit', group: 'work', form: form({ question: 'Start with prompt', detail: 'The session runs this prompt. Volant Code keeps your changes for later starts.', action: 'Start', fields: [mainText('prompt', prompt)] }) };
    },
    startEvent,
  ),
  flowAction('approve', (row) => (itemOf(row)?.status === 'awaiting-approval' ? { label: 'Approve', icon: 'check', group: 'work' } : null), onItem('approve')),
  // Processes an ended Code Mode session left can keep it from resuming, so Stop session ends them; the page asks first.
  flowAction(
    'stop',
    (row) => {
      const item = itemOf(row);
      const session = item === null ? null : activeSession(item);
      // A session a message resumes is one Volant Code reaches in every state, so Stop ends it after a release too; a held session while it
      // starts, since its stop waits for the start and ends what it started; and an ended session while the server resumes it.
      const starting = session?.state === 'starting' && session.view.held;
      const stops = item !== null && (isStoppableSession(session) || starting || session?.view.messageResumes === true || (session === null && ((item.leftovers?.length ?? 0) > 0 || item.resuming === true)));

      return stops ? { label: 'Stop session', icon: 'debug-stop', group: 'work', form: form({ question: `Stop the session for ${row.ticket}?`, detail: "Volant Code stops the session's process. The work item then waits for you: as Stopped by you, or for your approval if one was pending.", action: 'Stop session', danger: true }) } : null;
    },
    onItem('stop'),
  ),
  // Retries from the step that failed, or setup that stopped before it finished, as at a usage limit.
  flowAction(
    'retry',
    (row) => {
      const item = itemOf(row);

      return item !== null && retryOffered(item) ? { label: 'Retry', icon: 'refresh', group: 'work' } : null;
    },
    onItem('retry'),
  ),
  // Retries setup in another provider, as when its own is at a usage limit; the task session that follows runs in the playbook's.
  workAction<Fields>('retry-in', {
    offer: (row) => {
      const item = itemOf(row);
      const form = item === null ? null : retryInForm(item);

      return form === null ? null : { label: 'Retry in…', icon: 'refresh', group: 'work', main: false, form };
    },
    input: formInput,
    run: (fields, row, ports) => {
      const item = itemOf(row)!;
      const provider = Object.entries(item.providerLabels).find(([, label]) => label === fields['provider'])?.[0];

      return ports.send({ type: 'retry', workItemId: item.id, ...(provider === undefined ? {} : { provider }) });
    },
  }),
  // Continues the work item's conversation in another provider, as when its own is at a usage limit: the page's dialog sizes the conversation
  // against each provider and model (`handoff-preview`) and sends the form to `handoff`, which stops the session and starts the new one.
  workAction<null>('continue', {
    offer: (row) => {
      const item = itemOf(row);

      return item === null || !continues(item) ? null : { label: 'Continue on another provider…', icon: 'arrow-swap', group: 'work', main: false, form: CONTINUE_FORM };
    },
    input: () => ({ value: null }),
    run: () => 'Continue on another provider… runs from its dialog.',
  }),
  // A pool ticket's triage again, after a failed triage.
  flowAction('triage-again', (row) => (mainOf(row) === 'triage-again' ? { label: 'Triage again', icon: 'search', group: 'work' } : null), (row) => ({ type: 'retriage-pool', ticketId: ticketOf(row).id })),
  flowAction('mark-done', (row) => (itemOf(row) !== null && itemOf(row)!.status !== 'done' ? { label: 'Mark done', icon: 'pass', group: 'state' } : null), onItem('mark-done')),
  flowAction('reopen', (row) => (itemOf(row)?.status === 'done' && itemOf(row)!.reopenable ? { label: 'Reopen', icon: 'issue-reopened', group: 'state' } : null), onItem('reopen')),
  // Snooze… asks for the wake time; Unsnooze shows while snoozed, so a snoozed ticket can take a new wake time without waking first.
  flowAction('snooze', (row) => (snoozes(row) ? { label: 'Snooze…', icon: 'clockface', group: 'state', form: snoozeForm('item' in row ? shownTitle(row.item, row.item.ticket) : row.pool.ticket.title) } : null), (row) => ({ type: 'snooze', ticketId: ticketOf(row).id })),
  flowAction('unsnooze', (row) => (snoozes(row) && ticketOf(row).snoozed ? { label: 'Unsnooze', icon: 'debug-restart', group: 'state' } : null), (row) => ({ type: 'restore', ticketId: ticketOf(row).id })),
  // The work item's name, which it shows in place of its ticket's title, its icon, its tile's colour and its pin to the side bar.
  workAction<Customized>('customize', {
    offer: (row) => {
      const item = itemOf(row);

      return item === null ? null : { label: 'Customize…', icon: 'edit', group: 'notes', main: false, form: customizeForm(item) };
    },
    input: (sent) => ({
      value: {
        ...(sent.text === undefined ? {} : { name: sent.text?.trim() || null }),
        ...(sent.icon === undefined ? {} : { icon: sent.icon || null }),
        ...(sent.color === undefined ? {} : { color: sent.color || null }),
        ...(sent.pinned == null ? {} : { pinned: sent.pinned }),
      },
    }),
    run: (customized, row, ports) => ports.send({ type: 'customize', workItemId: itemOf(row)!.id, ...customized }),
  }),
  pinAction('pin'),
  pinAction('unpin'),
  // A note on the work item, which its row shows in a tooltip on line 2.
  flowAction('comment', (row) => (itemOf(row) === null ? null : { label: 'Add comment…', icon: 'comment', group: 'notes', form: form({ question: 'Add comment', detail: 'Shown on the work item only; it is not sent to the ticket.', action: 'Add', fields: [mainText('text')] }) }), onItem('comment')),
  // A starting session has no short ID to stop yet, except one the server holds, which it ends once its start returns.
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
