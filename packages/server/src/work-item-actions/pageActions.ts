import type { FormField as PageField, PageAction } from '@switchboard/protocol';
import type { ActionOffer, FormField } from './workActions.js';

const ORDER: PageAction['group'][] = ['main', 'work', 'state', 'notes', 'order', 'asking'];

/** A form's field as the page draws it: without the event field it sets, which stays in the server. */
function pageField({ sets: _sets, ...field }: FormField): PageField {
  return field;
}

/**
 * The page's controls for a list row from the actions it offers, `controls`, in registration order: grouped and ordered as the row menu: the row's main action, unless it asks first,
 * then its work, its state, its notes (Add comment…), its order in Ready for review, then the controls that ask first; each group in the order
 * the actions are registered.
 */
export function pageActions(controls: readonly (ActionOffer & { id: string })[]): PageAction[] {
  const main = controls.find((offer) => offer.main && offer.form?.fields.length !== 0); // a confirmation has no fields

  return controls
    .map((offer): PageAction => {
      const form = offer.form === undefined ? null : { ...offer.form, fields: offer.form.fields.map(pageField) };

      return { id: offer.id, label: offer.label, icon: offer.icon, group: offer === main ? 'main' : offer.group, form };
    })
    .sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
}
