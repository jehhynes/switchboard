import { describe, expect, it } from 'vitest';
import type { PageAction, PageForm } from '@volant/shared/routes/workItemActionRoutes';
import { formCleared, formDialog, formReady, formSent } from '../dialogModel.js';
import { customizeForm, mainText, pageForm, snoozeForm } from '../../test/pageFixtures.js';

describe("a control's form", () => {
  // Monday 5 October 2026, 9:54: Tomorrow wakes on Tuesday at 6am.
  const now = new Date(2026, 9, 5, 9, 54).getTime();
  const open = (form: PageForm) => {
    const action: PageAction = { id: 'acme-hold', label: 'Hold…', icon: 'clock', group: 'state', form };

    return formDialog('item:1', action, form, now);
  };

  it('sends the wake time picked from the days, a picked date at 6am, or none for Never', () => {
    let dialog = open(snoozeForm('Fix it'));

    // It starts on the first day.
    expect(dialog.values).toEqual(['0']);
    expect(formReady(dialog)).toBe(true);
    expect(formSent(dialog)).toEqual({ until: new Date(2026, 9, 6, 6).getTime() });

    dialog = { ...dialog, values: ['date'], day: '2026-10-20' };
    expect(formSent(dialog)).toEqual({ until: new Date(2026, 9, 20, 6).getTime() });

    dialog = { ...dialog, values: [String(dialog.days.findIndex((day) => day.label === 'Never'))] };
    expect(formSent(dialog)).toEqual({ until: null });
  });

  it('sends nothing for a picked date that is missing or before the first day it can wake on', () => {
    const dialog = { ...open(snoozeForm('Fix it')), values: ['date'] };

    expect(formSent(dialog)).toBeNull();
    expect(formSent({ ...dialog, day: '2026-10-05' })).toBeNull();
    expect(formSent({ ...dialog, day: '2026-10-06' })).toEqual({ until: new Date(2026, 9, 6, 6).getTime() });
  });

  it('goes ahead once a text is typed or the choice changed, and sends the trimmed text with a changed choice only', () => {
    const choice = { kind: 'choice' as const, key: 'choice' as const, label: 'Shelf', value: 'top', values: ['top', 'bottom'] };
    let dialog = open(pageForm('Hold', 'Hold', { fields: [choice, mainText()] }));

    expect(dialog.values).toEqual(['top', '']);
    expect(formReady(dialog)).toBe(false);
    dialog = { ...dialog, values: ['top', '  '] };
    expect(formReady(dialog)).toBe(false);
    dialog = { ...dialog, values: ['bottom', ''] };
    expect(formReady(dialog)).toBe(true);
    expect(formSent(dialog)).toEqual({ choice: 'bottom', text: '' });
    dialog = { ...dialog, values: ['top', ' Waits for the vendor '] };
    expect(formReady(dialog)).toBe(true);
    expect(formSent(dialog)).toEqual({ text: 'Waits for the vendor' });
  });

  it('starts a one-line box on its text, goes ahead once it is not blank, and sends it trimmed', () => {
    let dialog = open(pageForm('Label', 'Save', { fields: [{ kind: 'line', key: 'text', text: 'Fix it', max: 120 }] }));

    expect(dialog.values).toEqual(['Fix it']);
    expect(formReady(dialog)).toBe(true);
    dialog = { ...dialog, values: ['  '] };
    expect(formReady(dialog)).toBe(false);
    dialog = { ...dialog, values: [' Inbox badge '] };
    expect(formSent(dialog)).toEqual({ text: 'Inbox badge' });
  });

  it("starts Customize's fields on the work item's look, goes ahead once one changed, sends each, and resets all but the pin", () => {
    let dialog = open(customizeForm('Badge', { ticketTitle: 'Fix it', icon: 'rocket', color: 'green', pinned: true }));

    expect(dialog.values).toEqual(['Badge', 'rocket', 'green', 'true']);
    expect(formReady(dialog)).toBe(false);
    // Spaces around the name change nothing.
    dialog = { ...dialog, values: [' Badge ', 'rocket', 'green', 'true'] };
    expect(formReady(dialog)).toBe(false);

    for (const values of [['Inbox', 'rocket', 'green', 'true'], ['Badge', '', 'green', 'true'], ['Badge', 'rocket', 'teal', 'true'], ['Badge', 'rocket', 'green', 'false'], ['', 'rocket', 'green', 'true']]) {
      expect(formReady({ ...dialog, values }), values.join()).toBe(true);
    }

    dialog = { ...dialog, values: [' Inbox ', '', 'teal', 'false'] };
    expect(formSent(dialog)).toEqual({ text: 'Inbox', icon: null, color: 'teal', pinned: false });
    // Only the fields changed go, so an unchanged name, even a ticket's title too long to be a name, is left as it is.
    dialog = { ...dialog, values: [' Badge ', 'rocket', 'teal', 'true'] };
    expect(formSent(dialog)).toEqual({ color: 'teal' });
    const long = open(customizeForm('x'.repeat(150)));

    expect(formSent({ ...long, values: ['x'.repeat(150), 'bug', '', 'true'] })).toEqual({ icon: 'bug', pinned: true });
    expect(formCleared(dialog.form)).toEqual({ text: '', icon: null, color: null });

    // A work item with no look starts with no icon, no colour and no pin.
    expect(open(customizeForm('Fix it')).values).toEqual(['Fix it', '', '', 'false']);
  });

  it('starts a main text box on the text the form gives, and goes ahead with a confirmation at once', () => {
    expect(open(pageForm('Hold', 'Hold', { fields: [mainText('Keep it')] })).values).toEqual(['Keep it']);
    const confirmation = open(pageForm('Hold it?', 'Hold', { detail: 'It waits.' }));

    expect(formReady(confirmation)).toBe(true);
    expect(formSent(confirmation)).toEqual({});
    expect(confirmation.days).toEqual([]);
  });
});
