import { describe, expect, it } from 'vitest';
import type { PageAction, PageForm } from '@switchboard/protocol';
import { formDialog, formReady, formSent } from '../dialogModel.js';
import { mainText, pageForm, snoozeForm } from '../../test/pageFixtures.js';

describe("a control's form (architecture.md § Web page, Dialogs)", () => {
  // Monday 5 October 2026, 9:54: Tomorrow wakes on Tuesday at 6am (PRD R49).
  const now = new Date(2026, 9, 5, 9, 54).getTime();
  const open = (form: PageForm) => {
    const action: PageAction = { id: 'acme-hold', label: 'Hold…', action: 'acme-hold', icon: 'clock', group: 'state', form };

    return formDialog('item:1', action, form, now);
  };

  it('sends the wake time picked from the days, a picked date at 6am, or none for Never, and the comment only when one is typed', () => {
    const dialog = open(snoozeForm('Fix it'));

    // It starts on the first day, with an empty comment.
    expect(dialog.values).toEqual(['0', '']);
    expect(formReady(dialog)).toBe(true);
    expect(formSent(dialog)).toEqual({ until: new Date(2026, 9, 6, 6).getTime() });

    dialog.values = ['date', '  after the release '];
    dialog.day = '2026-10-20';
    expect(formSent(dialog)).toEqual({ until: new Date(2026, 9, 20, 6).getTime(), comment: 'after the release' });

    dialog.values = [String(dialog.days.findIndex((day) => day.label === 'Never')), '   '];
    expect(formSent(dialog)).toEqual({ until: null });
  });

  it('sends nothing for a picked date that is missing or before the first day it can wake on', () => {
    const dialog = open(snoozeForm('Fix it'));

    dialog.values = ['date', ''];
    expect(formSent(dialog)).toBeNull();
    dialog.day = '2026-10-05';
    expect(formSent(dialog)).toBeNull();
    dialog.day = '2026-10-06';
    expect(formSent(dialog)).toEqual({ until: new Date(2026, 9, 6, 6).getTime() });
  });

  it('goes ahead once a text is typed or the choice changed, and sends the trimmed text with a changed choice only', () => {
    const choice = { kind: 'choice' as const, key: 'choice' as const, label: 'Shelf', value: 'top', values: ['top', 'bottom'] };
    const dialog = open(pageForm('Hold', 'Hold', { fields: [choice, mainText()] }));

    expect(dialog.values).toEqual(['top', '']);
    expect(formReady(dialog)).toBe(false);
    dialog.values = ['top', '  '];
    expect(formReady(dialog)).toBe(false);
    dialog.values = ['bottom', ''];
    expect(formReady(dialog)).toBe(true);
    expect(formSent(dialog)).toEqual({ choice: 'bottom', text: '' });
    dialog.values = ['top', ' Waits for the vendor '];
    expect(formReady(dialog)).toBe(true);
    expect(formSent(dialog)).toEqual({ text: 'Waits for the vendor' });
  });

  it('starts a main text box on the text the form gives, and goes ahead with a confirmation at once', () => {
    expect(open(pageForm('Hold', 'Hold', { fields: [mainText('Keep it')] })).values).toEqual(['Keep it']);
    const confirmation = open(pageForm('Hold it?', 'Hold', { detail: 'It waits.' }));

    expect(formReady(confirmation)).toBe(true);
    expect(formSent(confirmation)).toEqual({});
    expect(confirmation.days).toEqual([]);
  });
});
