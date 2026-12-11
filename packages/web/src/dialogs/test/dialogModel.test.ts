import { describe, expect, it } from 'vitest';
import type { PageAction, PageForm } from '@volant/shared/routes/workItemActionRoutes';
import { formDialog, formReady, formSent } from '../dialogModel.js';
import { mainText, pageForm, renameForm, snoozeForm } from '../../test/pageFixtures.js';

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

  it('starts a one-line box on the name, goes ahead once it is not blank, and sends it trimmed', () => {
    let dialog = open(renameForm('Fix it'));

    expect(dialog.values).toEqual(['Fix it']);
    expect(formReady(dialog)).toBe(true);
    dialog = { ...dialog, values: ['  '] };
    expect(formReady(dialog)).toBe(false);
    dialog = { ...dialog, values: [' Inbox badge '] };
    expect(formSent(dialog)).toEqual({ text: 'Inbox badge' });
  });

  it('starts a main text box on the text the form gives, and goes ahead with a confirmation at once', () => {
    expect(open(pageForm('Hold', 'Hold', { fields: [mainText('Keep it')] })).values).toEqual(['Keep it']);
    const confirmation = open(pageForm('Hold it?', 'Hold', { detail: 'It waits.' }));

    expect(formReady(confirmation)).toBe(true);
    expect(formSent(confirmation)).toEqual({});
    expect(confirmation.days).toEqual([]);
  });
});
