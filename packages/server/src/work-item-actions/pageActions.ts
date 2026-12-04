import type { ActionGroup, ActionOffer } from './workActions.js';

/** The groups of the row menu (`MenuOf`), in its order, with a separator between them; what the row opens comes before `asking`. */
export type PageActionGroup = 'main' | ActionGroup;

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
 * One control the page offers: its ID, which names it in `row-action`, its label, what the page takes it for, its codicon, its group in the row
 * menu, what the page asks first, and the text it asks for.
 */
export interface PageAction {
  id: string;
  label: string;
  action: string;
  icon: string;
  group: PageActionGroup;
  confirm: { question: string; detail: string; action: string } | null;
  input: PageInput | null;
}

const ORDER: PageActionGroup[] = ['main', 'work', 'state', 'notes', 'order', 'asking'];

/**
 * The page's controls for a list row from the actions it offers, `controls`, in registration order: grouped and ordered as the row menu: the row's main action, unless it asks first,
 * then its work, its state, its notes (Add comment…), its order in Ready for review, then the controls that ask first; each group in the order
 * the actions are registered.
 */
export function pageActions(controls: readonly (ActionOffer & { id: string })[]): PageAction[] {
  const main = controls.find((offer) => offer.main && offer.confirm === undefined);

  return controls
    .map((offer): PageAction => {
      const input = offer.input === undefined ? null : { question: offer.input.question, detail: offer.input.detail, action: offer.input.action, text: offer.input.text ?? null, choice: offer.input.choice === undefined ? null : { label: offer.input.choice.label, value: offer.input.choice.value, values: [...offer.input.choice.values] } };

      return { id: offer.id, label: offer.label, action: offer.action, icon: offer.icon, group: offer === main ? 'main' : offer.group, confirm: offer.confirm ?? null, input };
    })
    .sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
}
