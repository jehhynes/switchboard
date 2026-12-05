import type { ActionForm, ActionGroup, ActionOffer, FormField } from './workActions.js';

/** The groups of the row menu (`MenuOf`), in its order, with a separator between them; what the row opens comes before `asking`. */
export type PageActionGroup = 'main' | ActionGroup;

/** An action's form as the page draws it, without the event fields it sets, which stay in the server. */
export type PageForm = Omit<ActionForm, 'fields'> & { fields: Array<DistributiveOmit<FormField, 'sets'>> };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * One control the page offers: its ID, which names it in `row-action`, its label, its event's type, its codicon, its group in the row menu, and
 * the form it asks first.
 */
export interface PageAction {
  id: string;
  label: string;
  action: string;
  icon: string;
  group: PageActionGroup;
  form: PageForm | null;
}

const ORDER: PageActionGroup[] = ['main', 'work', 'state', 'notes', 'order', 'asking'];

/**
 * The page's controls for a list row from the actions it offers, `controls`, in registration order: grouped and ordered as the row menu: the row's main action, unless it asks first,
 * then its work, its state, its notes (Add comment…), its order in Ready for review, then the controls that ask first; each group in the order
 * the actions are registered.
 */
export function pageActions(controls: readonly (ActionOffer & { id: string })[]): PageAction[] {
  const main = controls.find((offer) => offer.main && offer.form?.fields.length !== 0); // a confirmation has no fields

  return controls
    .map((offer): PageAction => {
      const form = offer.form === undefined ? null : { ...offer.form, fields: offer.form.fields.map(({ sets: _sets, ...field }) => field) };

      return { id: offer.id, label: offer.label, action: offer.action, icon: offer.icon, group: offer === main ? 'main' : offer.group, form };
    })
    .sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
}

