// The work item actions (architecture.md § Web page): one descriptor per action, which offers it on a row, parses what the page sends with it
// and runs it. The composition root registers them in menu order.
import { registry } from '@switchboard/core/registry';
import type { Registry } from '@switchboard/core/registry';
import { REFUSAL } from '@switchboard/core/route';
import type { RowOperatorEvent } from '../read-model/rows.js';
import type { Why } from '../routes/commandResult.js';
import type { PoolView, WorkItemView } from '../read-model/snapshot.js';

/**
 * The row an action is offered on, as the list shows it now: a work item's, with Ready for review's IDs in list order when it is in that group,
 * or a pool ticket's; `ticket` is the ticket's key as the row shows it.
 */
export type ActionRow = { item: WorkItemView; order: number[] | null; ticket: string } | { pool: PoolView; ticket: string };

/** The groups of the row menu an offer goes in; the row's main action goes first, in its own group. */
export type ActionGroup = 'work' | 'state' | 'notes' | 'order' | 'asking';

export interface InputChoice {
  field: string;
  label: string;
  value: string;
  values: string[];
}

/**
 * The text the page asks for before it runs an action, set as the action's `field`, with the label of the button that goes ahead and `text` in
 * the box at first; with `choice`, the page also offers `values`, `value` selected, and sets a changed choice as `choice.field`.
 */
export interface ActionForm {
  question: string;
  detail: string;
  field: string;
  action: string;
  text?: string;
  choice?: InputChoice;
}

/** An action as one row offers it. */
export interface ActionOffer {
  label: string;
  /** Its codicon's name. */
  icon: string;
  /** What the page takes it for, such as `snooze`, whose wake time it asks for, or `delete`, whose button it draws as destructive. */
  action: string;
  group: ActionGroup;
  /** The row's main action, shown as its button, unless it asks first. */
  main: boolean;
  /** A question the page asks before it runs the action, with its detail and the label of the button that goes ahead. */
  confirm?: { question: string; detail: string; action: string };
  input?: ActionForm;
}

/** What the page sends with an action: Snooze's wake time and comment, and the text and choice its form asks for. */
export interface PageActionExtra {
  until: number | null;
  comment: string | null;
  text?: string | null;
  choice?: string | null;
}

/** What an action runs with: the flow, which takes an operator event and answers why not, or null. */
export interface ActionPorts {
  send(event: RowOperatorEvent): Why;
}

/** A work item action: its offer on a row, the input it takes from what the page sent, and what it runs. */
export interface WorkAction<I> {
  offer(row: ActionRow): ActionOffer | null;
  /** The input from what the page sent with the action, read against the offer it answers, or why not. */
  input(sent: PageActionExtra, offer: ActionOffer): { value: I } | { refused: string };
  run(input: I, row: ActionRow, ports: ActionPorts): Why;
}

/** A work item action as its module lists it, with the ID the page runs it by; its label is presentation. */
export interface WorkActionEntry {
  id: string;
  action: WorkAction<unknown>;
}

/** The registered work item actions, in menu order; each composition root builds its own. */
export type WorkActions = Registry<WorkAction<unknown>>;

/** An entry for `action` under `id`; its input reaches only its own `run`. */
export function workAction<I>(id: string, action: WorkAction<I>): WorkActionEntry {
  return { id, action: action as WorkAction<unknown> };
}

/** The actions of `entries`, in their order. */
export function workActionRegistry(entries: readonly WorkActionEntry[]): WorkActions {
  const actions = registry<WorkAction<unknown>>();

  for (const { id, action } of entries) {
    actions.add(id, action);
  }

  return actions;
}

/** The actions `row` offers, in registration order, each with its ID. */
export function offersOn(actions: WorkActions, row: ActionRow): (ActionOffer & { id: string })[] {
  return actions.all().flatMap(([id, action]) => {
    const offer = action.offer(row);

    return offer === null ? [] : [{ id, ...offer }];
  });
}

/** Why the server runs no action the row does not offer now. */
const NOT_OFFERED = 'This work item can no longer do that.';

/**
 * Runs the action `id` on `row` as it is now with what the page sent: 409 `not-offered` when the row does not offer it now, why not when the
 * input does not do, else the action's answer.
 */
export function runAction(actions: WorkActions, row: ActionRow, id: string, sent: PageActionExtra, ports: ActionPorts): Why {
  const action = actions.get(id);
  const offer = action?.offer(row) ?? null;

  if (action === undefined || offer === null) {
    return { error: NOT_OFFERED, code: REFUSAL.notOffered };
  }

  const input = action.input(sent, offer);

  return 'refused' in input ? input.refused : action.run(input.value, row, ports);
}
