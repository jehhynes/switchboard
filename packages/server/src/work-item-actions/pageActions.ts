import type { ListRow } from '../read-model/listView.js';
import type { RowOperatorEvent } from '../read-model/rows.js';
import { CONTROL_GLYPHS } from '../read-model/rows.js';
import { REFUSAL } from '@switchboard/core/route';
import type { RefusalCode } from '@switchboard/core/route';
import type { ControlName, RowActionId } from '@switchboard/core/rowRoutes';


/** The server's row actions the page may run through `row-action`, each on one work item. */
export const PAGE_ACTIONS = ['start', 'pick', 'retriage-pool', 'approve', 'retry', 'stop', 'mark-done', 'reopen', 'snooze', 'restore', 'comment', 'move', 'reset-position', 'delete'] as const;
export type PageActionType = (typeof PAGE_ACTIONS)[number];

/** The groups of the row menu (`MenuOf`), in its order, with a separator between them; what the row opens comes before `asking`. */
export type PageActionGroup = 'main' | 'work' | 'state' | 'notes' | 'order' | 'asking';

/** The text a control asks for before it runs, without the action fields it fills, which stay in the server: the row's input dialog. */
export interface PageInput {
  question: string;
  detail: string;
  /** The label of the button that goes ahead. */
  action: string;
  /** The text the box starts with, such as Start with prompt…'s prompt; null for an empty box. */
  text: string | null;
  /** A choice beside the text, such as Start with guidance…'s playbook, `value` chosen at first; null for none. */
  choice: { label: string; value: string; values: string[] } | null;
}

/**
 * One control the page offers: its ID, which names it in `row-action`, its label, the action it runs, its codicon, its group in the row menu,
 * what the page asks first, and the text it asks for.
 */
export interface PageAction {
  id: RowActionId;
  label: string;
  action: PageActionType;
  icon: string;
  group: PageActionGroup;
  confirm: { question: string; detail: string; action: string } | null;
  input: PageInput | null;
}

/** The state controls, which change what the work item waits for (`StateActions`). */
const STATE_ACTIONS = new Set<string>(['mark-done', 'reopen', 'snooze', 'restore']);
/** The order controls of a Ready for review row (`OrderActions`). */
const ORDER_ACTIONS = new Set<string>(['move', 'reset-position']);
/** Each control glyph's codicon name, for the page, which draws codicons by name. */
const CONTROL_ICONS = new Map<string, string>(Object.entries(CONTROL_GLYPHS).map(([name, glyph]) => [glyph, name]));

/**
 * The page's controls for a list row: the server's row controls whose action is in `PAGE_ACTIONS`, grouped and ordered as the row menu: the row's
 * main control, its work, its state, its notes (Add comment…), its order in Ready for review, then the controls that ask first. Stop session asks first on
 * the page, as Delete does.
 */
export function pageActions(row: Pick<ListRow, 'controls' | 'main' | 'ticket'>): PageAction[] {
  const offered = row.controls.filter((control) => (PAGE_ACTIONS as readonly string[]).includes(String(control.action['type'])));
  const main = offered.find((control) => control.label === row.main && control.confirm === undefined);
  const groupOf = (control: ListRow['controls'][number]): PageActionGroup => {
    const type = String(control.action['type']);

    return control === main ? 'main' : control.confirm !== undefined ? 'asking' : STATE_ACTIONS.has(type) ? 'state' : ORDER_ACTIONS.has(type) ? 'order' : type === 'comment' ? 'notes' : 'work';
  };
  const order: PageActionGroup[] = ['main', 'work', 'state', 'notes', 'order', 'asking'];

  return offered
    .map((control) => {
      const action = String(control.action['type']) as PageActionType;
      const confirm = control.confirm ?? (action === 'stop' ? { question: `Stop the session for ${row.ticket}?`, detail: "Switchboard stops the session's process. The work item then waits for you: as Stopped by you, or for your approval if one was pending.", action: 'Stop session' } : null);
      const input = control.input === undefined ? null : { question: control.input.question, detail: control.input.detail, action: control.input.action, text: control.input.text ?? null, choice: control.input.choice === undefined ? null : { label: control.input.choice.label, value: control.input.choice.value, values: [...control.input.choice.values] } };

      return { id: control.id, label: control.label, action, icon: CONTROL_ICONS.get(control.glyph) ?? 'circle-outline', group: groupOf(control), confirm, input };
    })
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
}

/** What the page sends with a control: Snooze's wake time and comment, and the text and choice a control with an input asks for. */
export interface PageActionExtra {
  until: number | null;
  comment: string | null;
  text?: string | null;
  choice?: string | null;
}

/** Why the server runs no control the row does not offer now. */
const NOT_OFFERED = 'This work item can no longer do that.';

/**
 * The action `row-action` posts for a work item's list row, by the control's ID: the server's own
 * control's action, never the page's, with Snooze's `until` and `comment`, and an input's text and changed choice set as the fields the server's
 * control names; why not when the row does not offer it now (`not-offered`) or the answer does not do (a text or a changed choice is needed,
 * and a choice must be one offered).
 */
export function pageActionEvent(row: Pick<ListRow, 'controls' | 'main' | 'ticket'>, name: ControlName, extra: PageActionExtra): { event: RowOperatorEvent } | { refused: string; code?: RefusalCode } {
  const offered = pageActions(row).find((one) => one.id === name.id);

  if (offered === undefined) {
    return { refused: NOT_OFFERED, code: REFUSAL.notOffered };
  }

  const control = row.controls.find((one) => one.id === offered.id)!;

  if (control.action.type === 'snooze') {
    return { event: { ...control.action, until: extra.until, ...(extra.comment === null ? {} : { comment: extra.comment }) } };
  }

  const input = control.input;

  if (input === undefined) {
    return { event: { ...control.action } };
  }

  const text = (extra.text ?? '').trim();
  const choice = input.choice === undefined || extra.choice == null || extra.choice === input.choice.value ? null : extra.choice;

  if (choice !== null && !input.choice!.values.includes(choice)) {
    return { refused: `Choose one of the offered ${input.choice!.label.toLowerCase()}s.` };
  }

  if (text === '' && choice === null) {
    return { refused: `Type the ${input.field === 'text' ? 'comment' : input.field} first.` };
  }

  return { event: { ...control.action, [input.field]: text, ...(choice === null ? {} : { [input.choice!.field]: choice }) } };
}
