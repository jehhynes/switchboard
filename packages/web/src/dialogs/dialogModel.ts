import type { PageAction, PageForm, RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { HandoffPreview, HandoffTarget } from '@volant/shared/routes/handoffRoutes';
import { snoozeChoices } from '@volant/shared/list/snooze';
import type { SnoozeChoice } from '@volant/shared/list/snooze';

/** What a Continue on another provider… form knows of its targets: asked for, the server's answer, or why it did not answer. */
export type HandoffState = 'loading' | HandoffPreview | { readonly error: string };

/**
 * A dialog: a control's form, with what is entered in each field (a text, the chosen value, a wake field's choice: a day's index or `date`
 * for the picked `day`, the chosen handoff target's ID, an icon's or a colour's name or '' for none, or `true` or `false` for a check box) and
 * the days a wake field offers; `handoff`, for a form with a handoff field, its targets.
 */
export type FormDialog = {
  readonly row: string;
  readonly action: PageAction;
  readonly form: PageForm;
  readonly values: readonly string[];
  readonly day: string;
  readonly days: readonly Readonly<SnoozeChoice>[];
  readonly handoff?: HandoffState;
};

/** Whether the form chooses where to continue the conversation, which the page asks `handoff-preview` for and sends with `handoff`. */
export function hasHandoff(form: PageForm): boolean {
  return form.fields.some((field) => field.kind === 'handoff');
}

/** A field's value as its form gives it (`FormDialog`). */
function givenValue(field: PageForm['fields'][number]): string {
  switch (field.kind) {
    case 'text':
    case 'line':
      return field.text ?? '';
    case 'choice':
      return field.value;
    case 'wake':
      return '0';
    case 'icon':
    case 'color':
      return field.value ?? '';
    case 'check':
      return String(field.value);
    case 'handoff':
      return '';
  }
}

/** Whether a field holds other than its form gave, a text by its trimmed words. */
function changed(field: PageForm['fields'][number], value: string): boolean {
  return field.kind === 'text' || field.kind === 'line' ? value.trim() !== givenValue(field).trim() : value !== givenValue(field);
}

/** Whether the form sets a work item's look (an icon, a colour or a check box), which goes ahead once any field changed. */
function setsLook(form: PageForm): boolean {
  return form.fields.some((field) => field.kind === 'icon' || field.kind === 'color' || field.kind === 'check');
}

/**
 * The dialog for `action`'s form on the row `row` at `now`: each field as the form gives it, each wake time on its first day, and a handoff
 * field with no target until its preview answers.
 */
export function formDialog(row: string, action: PageAction, form: PageForm, now: number): FormDialog {
  const values = form.fields.map(givenValue);

  return { row, action, form, values, day: '', days: form.fields.some((field) => field.kind === 'wake') ? snoozeChoices(new Date(now)) : [], ...(hasHandoff(form) ? { handoff: 'loading' as const } : {}) };
}

/** The dialog with its handoff preview's answer: the target the server chose first, or why it did not answer. */
export function withHandoff(dialog: FormDialog, state: HandoffPreview | { error: string }): FormDialog {
  const index = dialog.form.fields.findIndex((field) => field.kind === 'handoff');
  const chosen = 'targets' in state ? (state.chosen ?? '') : '';

  return { ...dialog, handoff: state, values: dialog.values.map((value, at) => (at === index ? chosen : value)) };
}

/** The handoff target the dialog's field holds; null while its preview is asked for, failed, or holds none. */
export function chosenTarget(dialog: FormDialog): HandoffTarget | null {
  const index = dialog.form.fields.findIndex((field) => field.kind === 'handoff');
  const state = dialog.handoff;

  return index < 0 || state === undefined || state === 'loading' || !('targets' in state) ? null : (state.targets.find((one) => one.id === dialog.values[index]) ?? null);
}

/** Whether the form has a main text box, which its question names and Ctrl+Enter sends: one of several lines or of one line. */
export function hasMainText(form: PageForm): boolean {
  return form.fields.some((field) => field.kind === 'text' || field.kind === 'line');
}

/** Whether the form's main text box takes one line, which Enter sends. */
export function hasLine(form: PageForm): boolean {
  return form.fields.some((field) => field.kind === 'line');
}

/** The first day a snooze date can wake on: the day of the earliest timed choice, as `yyyy-mm-dd`; null with none. */
export function firstSnoozeDay(choices: readonly SnoozeChoice[]): string | null {
  const times = choices.flatMap((choice) => (choice.until === null ? [] : [choice.until]));

  if (times.length === 0) {
    return null;
  }

  const day = new Date(Math.min(...times));

  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

/** A snooze date's wake time: that day at the time of day the timed choices wake at, which is when a day starts. */
export function snoozeDateUntil(date: string, choices: readonly SnoozeChoice[]): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timed = choices.find((choice) => choice.until !== null);

  if (match === null || timed === undefined) {
    return null;
  }

  const wake = new Date(timed.until!);

  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), wake.getHours(), wake.getMinutes()).getTime();
}

/**
 * Whether a form can go ahead: one without fields at once, one with a handoff field once its chosen target fits, one that sets a look once a
 * field changed, else once a field is given: a text not blank, a changed choice, or a wake time.
 */
export function formReady(dialog: FormDialog): boolean {
  const { fields } = dialog.form;

  if (hasHandoff(dialog.form)) {
    return chosenTarget(dialog)?.fits === true;
  }

  if (setsLook(dialog.form)) {
    return fields.some((field, index) => changed(field, dialog.values[index]!));
  }

  return fields.length === 0 || fields.some((field, index) => (field.kind === 'text' || field.kind === 'line' ? dialog.values[index]!.trim() !== '' : field.kind === 'choice' ? dialog.values[index] !== field.value : true));
}

/**
 * What a form sends, each field by its key: a trimmed text, a changed choice, a wake time, the chosen handoff target, an icon or a colour or null
 * for none, and a check box, only those changed in a form that sets a look; null when a picked date is missing or before the first day it can
 * wake on.
 */
export function formSent(dialog: FormDialog): RowControl | null {
  const sent: RowControl = {};
  const look = setsLook(dialog.form);

  for (const [index, field] of dialog.form.fields.entries()) {
    const value = dialog.values[index]!;

    // A form that sets a look sends only the fields changed, so an unchanged ticket title in the name's box is not taken for a name.
    if (look && !changed(field, value)) {
      continue;
    }

    if (field.kind === 'wake') {
      const until = value === 'date' ? snoozeDateUntil(dialog.day, dialog.days) : (dialog.days[Number(value)]?.until ?? null);
      const first = firstSnoozeDay(dialog.days);

      if (value === 'date' && (until === null || first === null || dialog.day < first)) {
        return null;
      }

      sent[field.key] = until;
    } else if (field.kind === 'choice') {
      if (value !== field.value) {
        sent[field.key] = value;
      }
    } else if (field.kind === 'handoff') {
      sent[field.key] = value;
    } else if (field.kind === 'icon' || field.kind === 'color') {
      sent[field.key] = value === '' ? null : value;
    } else if (field.kind === 'check') {
      sent[field.key] = value === 'true';
    } else {
      sent[field.key] = value.trim();
    }
  }

  return sent;
}

/** What a form's clear button sends (`PageForm.clear`): the text box empty and no icon or colour; a check box stays as it is. */
export function formCleared(form: PageForm): RowControl {
  const sent: RowControl = {};

  for (const field of form.fields) {
    if (field.kind === 'text' || field.kind === 'line') {
      sent[field.key] = '';
    } else if (field.kind === 'icon' || field.kind === 'color') {
      sent[field.key] = null;
    }
  }

  return sent;
}
