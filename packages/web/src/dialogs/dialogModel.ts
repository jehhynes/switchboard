import type { PageAction, PageForm } from '@switchboard/protocol';
import type { RowControl } from '@switchboard/core/rowRoutes';
import { snoozeChoices } from '@switchboard/core/snooze';
import type { SnoozeChoice } from '@switchboard/core/snooze';

/**
 * A dialog: a control's form, with what is entered in each field (a text, the chosen value, or a date field's choice: a day's index or `date`
 * for the picked `day`) and the days a date field offers; or a drafted text the clipboard refused.
 */
export type Dialog =
  | { kind: 'form'; row: string; action: PageAction; form: PageForm; values: string[]; day: string; days: SnoozeChoice[] }
  | { kind: 'text'; title: string; text: string };

export type FormDialog = Extract<Dialog, { kind: 'form' }>;

/** The dialog for `action`'s form on the row `row` at `now`: each text as the form gives it, each choice as chosen, each date on its first day. */
export function formDialog(row: string, action: PageAction, form: PageForm, now: number): FormDialog {
  const values = form.fields.map((field) => (field.kind === 'text' ? (field.text ?? '') : field.kind === 'choice' ? field.value : '0'));

  return { kind: 'form', row, action, form, values, day: '', days: form.fields.some((field) => field.kind === 'date') ? snoozeChoices(new Date(now)) : [] };
}

/** Whether the form has a main text box, which its question names and Ctrl+Enter sends. */
export function hasMainText(form: PageForm): boolean {
  return form.fields.some((field) => field.kind === 'text' && field.label === null);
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

/** A snooze date's wake time: that day at the time of day the timed choices wake at, which is when a day starts (PRD R49). */
export function snoozeDateUntil(date: string, choices: readonly SnoozeChoice[]): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timed = choices.find((choice) => choice.until !== null);

  if (match === null || timed === undefined) {
    return null;
  }

  const wake = new Date(timed.until!);

  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), wake.getHours(), wake.getMinutes()).getTime();
}

/** Whether a form can go ahead: one without fields at once, else once a field is given: a text not blank, a changed choice, or a wake time. */
export function formReady(dialog: FormDialog): boolean {
  const { fields } = dialog.form;

  return fields.length === 0 || fields.some((field, index) => (field.kind === 'text' ? dialog.values[index]!.trim() !== '' : field.kind === 'choice' ? dialog.values[index] !== field.value : true));
}

/**
 * What a form sends, each field by its key: a trimmed text, a labelled one only when not blank, a changed choice, a wake time; null when a picked
 * date is missing or before the first day it can wake on.
 */
export function formSent(dialog: FormDialog): RowControl | null {
  const sent: RowControl = {};

  for (const [index, field] of dialog.form.fields.entries()) {
    const value = dialog.values[index]!;

    if (field.kind === 'date') {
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
    } else if (value.trim() !== '' || field.label === null) {
      sent[field.key] = value.trim();
    }
  }

  return sent;
}
