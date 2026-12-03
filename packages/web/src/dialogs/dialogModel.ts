import type { PageAction } from '@switchboard/protocol';
import type { SnoozeChoice } from '@switchboard/core/snooze';


/** A dialog: Delete's or Stop session's question, Snooze…'s choices, a control's text (and choice) as an input dialog asks for it, or a drafted text the clipboard refused. */
export type Dialog =
  | { kind: 'input'; row: string; action: PageAction; input: NonNullable<PageAction['input']>; text: string; picked: string }
  | { kind: 'confirm'; row: string; action: PageAction }
  | { kind: 'snooze'; row: string; action: PageAction; title: string; choices: SnoozeChoice[]; picked: string; date: string; comment: string }
  | { kind: 'text'; title: string; text: string };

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

/** Whether an input dialog can go ahead: with a text, or with a choice changed from the one chosen at first. */
export function inputReady(dialog: Extract<Dialog, { kind: 'input' }>): boolean {
  return dialog.text.trim() !== '' || (dialog.input.choice !== null && dialog.picked !== dialog.input.choice.value);
}
