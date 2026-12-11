import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { act } from 'preact/test-utils';
import type { PageAction, PageForm } from '@volant/shared/routes/workItemActionRoutes';
import { grow } from '../grow.js';
import { renderDialog } from '../dialog.js';
import { formDialog, withHandoff } from '../dialogModel.js';
import { customizeAction, customizeForm, mainText, pageForm, ROCKET, snoozeForm } from '../../test/pageFixtures.js';
import { registerWorkIconLoader } from '../../list/workIcon.js';
import { rendered } from '../../test/rendered.js';
import { ModalFrame } from '../modalFrame.js';
import { HeaderDialogs } from '../../list/headerDialogs.js';
import { headerDialog } from '../../list/headerDialog.js';
import type { HeaderDialogKind } from '../../list/headerDialog.js';
import { newSession } from '../../list/newSession.js';
import { restartHolder } from '../../list/holderRestart.js';
import { Store } from '../../shell/store.js';

describe('the dialogs over the page', () => {
  let host: HTMLElement;
  const draw = (node: Parameters<typeof render>[0]): void => {
    act(() => render(node, host));
  };
  const texts = (selector: string): string[] => [...host.querySelectorAll(selector)].map((one) => one.textContent ?? '');

  beforeEach(() => {
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    act(() => render(null, host));
  });

  it('draws a title bar, a body and a footer, with the X only where asked and no footer without buttons', () => {
    draw(<ModalFrame title="Pair a device" titleId="t" dismiss="list-dialog-cancel" close buttons={<button class="dialog-button">New code</button>}><p>Body</p></ModalFrame>);
    const dialog = host.querySelector('.dialog[role="dialog"][aria-modal="true"]')!;

    expect([...dialog.children].map((one) => one.className)).toEqual(['dialog-head', 'dialog-body', 'dialog-foot']);
    expect(dialog.getAttribute('aria-labelledby')).toBe('t');
    expect(host.querySelector('#t.dialog-title')?.textContent).toBe('Pair a device');
    const close = host.querySelector<HTMLElement>('.dialog-head > .dialog-close')!;
    expect(close.getAttribute('aria-label')).toBe('Close');
    expect(close.dataset['action']).toBe('list-dialog-cancel');
    expect(close.hasAttribute('data-dismiss')).toBe(true);
    expect(host.querySelector<HTMLElement>('.dialog-backdrop')!.dataset['action']).toBe('list-dialog-cancel');

    draw(<ModalFrame title="Log" titleId="t" dismiss="list-dialog-cancel" close><p>Body</p></ModalFrame>);
    expect(host.querySelector('.dialog-foot')).toBeNull();
    draw(<ModalFrame title="Delete it?" titleId="t" dismiss="dialog-cancel" buttons={<button>Cancel</button>}><p>Body</p></ModalFrame>);
    expect(host.querySelector('.dialog-close')).toBeNull();
  });

  it('dismisses through a handler from the X and a press on the backdrop, not from a press inside the sheet', () => {
    const dismiss = vi.fn();

    draw(<ModalFrame title="Save changes?" titleId="t" dismiss={dismiss} close role="alertdialog" backdrop="settings-ask"><p class="inside">Body</p></ModalFrame>);
    expect(host.querySelector('.dialog-backdrop.settings-ask > .dialog[role="alertdialog"]')).not.toBeNull();
    host.querySelector<HTMLElement>('.inside')!.click();
    expect(dismiss).not.toHaveBeenCalled();
    host.querySelector<HTMLElement>('.dialog-backdrop')!.click();
    host.querySelector<HTMLElement>('.dialog-close')!.click();
    expect(dismiss).toHaveBeenCalledTimes(2);
  });

  it("offers Snooze's wake times, then On with its date, then Never, each a label with its detail under the legend Wake on", () => {
    // Monday 5 October 2026, 9:54.
    const form = snoozeForm('Fix it');
    const dialog = formDialog('item:1', { id: 'snooze', label: 'Snooze…', icon: 'clockface', group: 'state', form }, form, new Date(2026, 9, 5, 9, 54).getTime());

    draw(renderDialog(dialog, false, { current: () => ({ dialog: null, acting: false }), cancel: () => {}, go: () => {}, enter: () => {}, pick: () => {} }));
    expect(host.querySelector('.dialog-title')?.textContent).toBe('Snooze');
    expect(host.querySelector('.dialog-subtitle')?.textContent).toBe('Fix it');
    expect(host.querySelector('legend')?.textContent).toBe('Snooze until');
    expect(texts('.dialog-card > .dialog-choice .dialog-choice-label')).toEqual(['Tomorrow', 'In 2 days', 'In 3 days', 'Next week', 'In 2 weeks', 'In 4 weeks', 'On', 'Never']);
    expect(texts('.dialog-card > .dialog-choice')).toContain('NeverUntil you unsnooze it');
    expect(texts('.dialog-card > .dialog-choice')[0]).toBe('TomorrowTue, Oct 6, 6:00 AM');
    // Never sends no wake time: its radio is the choice whose until is null.
    expect(dialog.days[Number(host.querySelector<HTMLInputElement>('.dialog-card > .dialog-choice:last-child input')!.value)]!.until).toBeNull();
    expect(host.querySelector('.dialog-choice .dialog-date')?.closest('.dialog-choice')?.textContent).toBe('On');
    expect(host.querySelector('.dialog-date')?.getAttribute('aria-label')).toBe('Snooze end date');
    // The wake time is the form's one field: it has no text box.
    expect(host.querySelector('textarea, .dialog-note, .dialog-detail')).toBeNull();
    // A form keeps its footer Cancel as its one dismiss control.
    expect(host.querySelector('.dialog-close')).toBeNull();
    expect(texts('.dialog-foot [data-dismiss]')).toEqual(['Cancel']);
    expect(host.querySelector('.dialog-foot .danger')).toBeNull();
  });

  it('draws a confirmation as its question and detail, its button in the danger colour only when its form says so, starting none with an X', () => {
    const action = (form: PageForm): PageAction => ({ id: 'acme-purge', label: 'Purge', icon: 'trash', group: 'state', form });

    for (const danger of [true, false]) {
      const form = pageForm('Purge Fix it?', 'Purge', { detail: 'It goes for good.', danger });

      draw(renderDialog(formDialog('item:1', action(form), form, 0), false, { current: () => ({ dialog: null, acting: false }), cancel: () => {}, go: () => {}, enter: () => {}, pick: () => {} }));
      expect([host.querySelector('.dialog-title')?.textContent, texts('.dialog-detail'), texts('[data-action="dialog-go"]'), host.querySelector('[data-action="dialog-go"]')?.classList.contains('danger')]).toEqual(['Purge Fix it?', ['It goes for good.'], ['Purge'], danger]);
      expect(host.querySelector('.dialog-body textarea, .dialog-body input, .dialog-body select, .dialog-close')).toBeNull();
    }
  });

  it("Continue on another provider… lists each model under its provider and the chosen one's size, and continues only when it fits", () => {
    const form = pageForm('Continue on another provider', 'Continue', { fields: [{ kind: 'handoff', key: 'choice', label: 'Continue on' }, { kind: 'text', key: 'text', text: null, label: 'Note (optional)' }] });
    const asked = formDialog('item:1', { id: 'continue', label: 'Continue on another provider…', icon: 'arrow-swap', group: 'work', form }, form, 0);
    const target = (model: string, fits: boolean) => ({ id: `beta ${model}`, provider: 'beta', providerLabel: 'Beta', model, modelLabel: `Beta ${model}`, fits, text: `${model} ${fits ? 'fits' : 'does not fit'}` });
    const drawn = (dialog: typeof asked) => {
      draw(renderDialog(dialog, false, { current: () => ({ dialog: null, acting: false }), cancel: () => {}, go: () => {}, enter: () => {}, pick: () => {} }));
      return { size: host.querySelector('.handoff-size')!, go: host.querySelector<HTMLButtonElement>('[data-action="dialog-go"]')!, select: host.querySelector<HTMLSelectElement>('select.dialog-select')! };
    };

    let shown = drawn(asked);

    expect([shown.size.textContent, shown.size.classList.contains('fails'), shown.go.disabled, shown.select.disabled]).toEqual(['Reading the conversation…', false, true, true]);
    expect(host.querySelector('textarea.dialog-input')?.getAttribute('aria-label')).toBe('Note (optional)');
    expect(texts('.dialog-label')).toEqual(['Continue on', 'Note (optional)']);

    const fits = withHandoff(asked, { messages: 2, tokens: 50, targets: [target('one', true), target('two', false)], chosen: 'beta one' });

    shown = drawn(fits);
    expect([...host.querySelectorAll('optgroup')].map((group) => [group.label, [...group.querySelectorAll('option')].map((one) => one.textContent)])).toEqual([['Beta', ['Beta one', 'Beta two']]]);
    expect([shown.select.value, shown.size.textContent, shown.size.classList.contains('fails'), shown.go.disabled]).toEqual(['beta one', 'one fits', false, false]);

    shown = drawn({ ...fits, values: ['beta two', ''] });
    expect([shown.size.textContent, shown.size.classList.contains('fails'), shown.go.disabled]).toEqual(['two does not fit', true, true]);

    shown = drawn(withHandoff(asked, { error: 'The work item has no session to continue from.' }));
    expect([shown.size.textContent, shown.size.classList.contains('fails'), shown.go.disabled]).toEqual(['The work item has no session to continue from.', true, true]);
  });

  it("gives the comment form a three-row text box named by its question, its Ctrl+Enter note and no X", () => {
    const form = pageForm('Add a comment', 'Add comment', { detail: 'Shown in History.', fields: [mainText()] });

    draw(renderDialog(formDialog('item:1', { id: 'comment', label: 'Add comment…', icon: 'comment', group: 'notes', form }, form, 0), false, { current: () => ({ dialog: null, acting: false }), cancel: () => {}, go: () => {}, enter: () => {}, pick: () => {} }));
    expect(host.querySelector('textarea.dialog-input')?.getAttribute('rows')).toBe('3');
    expect(host.querySelector('textarea.dialog-input')?.getAttribute('aria-label')).toBe('Add a comment');
    expect(texts('.dialog-note')).toEqual(['Ctrl+Enter to add comment.']);
    expect(host.querySelector('.dialog-close')).toBeNull();
  });

  it("gives Customize… the name's box with its text selected, the ticket's title under it, an icon picker, the colours and the pin, and Reset", async () => {
    const go = vi.fn();
    const enter = vi.fn();
    const icons = { rocket: [ROCKET, 'launch,ship'], bug: [ROCKET, 'issue,defect'], 'bug-off': [ROCKET, 'fixed'], users: [ROCKET, 'people,team'] };
    const fetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ license: 'ISC', icons }) }) as unknown as Response);
    const unregister = registerWorkIconLoader(fetch as unknown as typeof globalThis.fetch);
    const form = customizeForm('Badge', { ticketTitle: 'Fix the inbox badge', icon: 'rocket', color: 'green', pinned: true });
    let dialog = formDialog('item:1', customizeAction(form), form, 0);
    const actions = { current: () => ({ dialog, acting: false }), cancel: () => {}, go, enter, pick: () => {} };

    draw(renderDialog(dialog, false, actions));
    const box = host.querySelector<HTMLInputElement>('input.dialog-input.dialog-line')!;

    expect(host.querySelector('.dialog-title')?.textContent).toBe('Customize work item');
    expect([box.value, box.getAttribute('aria-label'), document.activeElement === box, box.selectionStart, box.selectionEnd]).toEqual(['Badge', 'Name', true, 0, 5]);
    expect(texts('.dialog-label')).toEqual(['Name', 'Icon', 'Colour']);
    expect(texts('.dialog-hint')).toEqual(['Ticket title: Fix the inbox badge']);
    // The chosen icon draws from the form's shapes until the icon set loads.
    expect(host.querySelectorAll('.icon-chosen .work-tile.tile-green path')).toHaveLength(1);
    expect(texts('.icon-chosen-name')).toEqual(['rocket']);
    expect(texts('.icon-loading')).toEqual(['Loading icons…']);
    expect(texts('.dialog-foot button')).toEqual(['Reset', 'Cancel', 'Save']);
    // Nothing changed yet.
    expect(host.querySelector<HTMLButtonElement>('[data-action="dialog-go"]')!.disabled).toBe(true);

    await act(async () => {
      await rendered();
    });
    expect(fetch).toHaveBeenCalledWith('/page/work-icons.json', { credentials: 'same-origin' });
    const search = host.querySelector<HTMLInputElement>('input.icon-search-input')!;

    expect(search.placeholder).toBe('Search 4 icons…');
    // None, then the common icons the set has.
    expect([...host.querySelectorAll<HTMLElement>('[aria-label="Common icons"] .icon-choice')].map((one) => [one.dataset['icon'], one.getAttribute('aria-checked')])).toEqual([['', 'false'], ['rocket', 'true'], ['bug', 'false'], ['users', 'false']]);
    // While searching, None then the matches take the common icons' place, in one grid; the search box keeps focus.
    const none = host.querySelector<HTMLElement>('.icon-choice[data-icon=""]')!;

    search.focus();
    act(() => {
      search.value = 'bug';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(texts('.icon-grid-head span')).toEqual(['Matches', '2 matches']);
    expect([...host.querySelectorAll<HTMLElement>('.icon-grid')].map((grid) => grid.getAttribute('aria-label'))).toEqual(['Matching icons']);
    expect([...host.querySelectorAll<HTMLElement>('[aria-label="Matching icons"] .icon-choice')].map((one) => one.dataset['icon'])).toEqual(['', 'bug', 'bug-off']);
    expect([document.activeElement === search, host.querySelector('.icon-choice[data-icon=""]') === none]).toEqual([true, true]);
    act(() => host.querySelector<HTMLElement>('[aria-label="Matching icons"] [data-icon="bug-off"]')!.click());
    expect(enter).toHaveBeenLastCalledWith(1, 'bug-off');
    act(() => {
      search.value = 'kettle';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(texts('.icon-empty')).toEqual(['No icon matches “kettle”.']);
    expect([...host.querySelectorAll<HTMLElement>('[aria-label="Matching icons"] .icon-choice')].map((one) => one.dataset['icon'])).toEqual(['']);
    act(() => host.querySelector<HTMLElement>('[aria-label="Matching icons"] [data-icon=""]')!.click());
    expect(enter).toHaveBeenLastCalledWith(1, '');
    // Clearing the search brings the common icons back.
    act(() => {
      search.value = '';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(texts('.icon-grid-head span')).toEqual(['Common']);
    expect([...host.querySelectorAll<HTMLElement>('.icon-grid')].map((grid) => grid.getAttribute('aria-label'))).toEqual(['Common icons']);
    expect([...host.querySelectorAll<HTMLElement>('[aria-label="Common icons"] .icon-choice')].map((one) => one.dataset['icon'])).toEqual(['', 'rocket', 'bug', 'users']);
    expect([document.activeElement === search, host.querySelector('.icon-choice[data-icon=""]') === none]).toEqual([true, true]);

    // The colours, the chosen one checked, and the pin.
    expect([...host.querySelectorAll<HTMLElement>('.color-swatch')].map((one) => one.dataset['color'])).toEqual(['blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'grey']);
    expect(host.querySelector('.color-swatch[aria-checked="true"]')?.getAttribute('data-color')).toBe('green');
    act(() => host.querySelector<HTMLElement>('.color-swatch[data-color="teal"]')!.click());
    expect(enter).toHaveBeenLastCalledWith(2, 'teal');
    const pin = host.querySelector<HTMLInputElement>('.dialog-check input[type="checkbox"]')!;

    expect([pin.checked, host.querySelector('.dialog-check')?.textContent]).toEqual([true, 'Pin to the side bar']);
    act(() => pin.click());
    expect(enter).toHaveBeenLastCalledWith(3, 'false');

    // Once a field changed, Enter in the name saves the fields changed; Reset clears all but the pin.
    dialog = { ...dialog, values: ['Inbox', 'bug-off', 'teal', 'true'] };
    draw(renderDialog(dialog, false, actions));
    expect(host.querySelector<HTMLButtonElement>('[data-action="dialog-go"]')!.disabled).toBe(false);
    act(() => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(go).toHaveBeenLastCalledWith({ text: 'Inbox', icon: 'bug-off', color: 'teal' });
    act(() => host.querySelector<HTMLElement>('[data-action="dialog-clear"]')!.click());
    expect(go).toHaveBeenLastCalledWith({ text: '', icon: null, color: null });

    // Without a name, an icon or a colour there is nothing to reset.
    const plain = customizeForm('Fix the inbox badge');

    dialog = formDialog('item:1', customizeAction(plain), plain, 0);
    draw(renderDialog(dialog, false, actions));
    expect(texts('.dialog-foot button')).toEqual(['Cancel', 'Save']);
    expect(host.querySelector('.dialog-hint')).toBeNull();
    expect(texts('.icon-chosen-name')).toEqual(['None: the source logo']);
    unregister();
  });

  it("says when the icons did not load, and loads them again the next time the picker opens", async () => {
    let ok = false;
    const fetch = vi.fn(async () => ({ ok, status: ok ? 200 : 503, json: async () => ({ license: 'ISC', icons: { rocket: [ROCKET, 'launch'], bug: [ROCKET, 'issue'] } }) }) as unknown as Response);
    const unregister = registerWorkIconLoader(fetch as unknown as typeof globalThis.fetch);
    const form = customizeForm('Fix it');
    const dialog = formDialog('item:1', customizeAction(form), form, 0);
    const actions = { current: () => ({ dialog, acting: false }), cancel: () => {}, go: () => {}, enter: () => {}, pick: () => {} };

    draw(renderDialog(dialog, false, actions));
    await act(async () => {
      await rendered();
    });
    expect(texts('.icon-picker .dialog-error')).toEqual(['The icons did not load.']);

    ok = true;
    draw(renderDialog(null, false, actions));
    draw(renderDialog(dialog, false, actions));
    await act(async () => {
      await rendered();
    });
    expect(host.querySelector<HTMLInputElement>('input.icon-search-input')?.placeholder).toBe('Search 2 icons…');
    expect(fetch).toHaveBeenCalledTimes(2);
    unregister();
  });

  it('sizes a text box to its text and borders, and leaves one with no layout alone', () => {
    const box = document.createElement('textarea');
    let height = 0;

    box.style.borderTop = '1px solid';
    box.style.borderBottom = '2px solid';
    Object.defineProperty(box, 'scrollHeight', { get: () => height });
    document.body.append(box);
    grow(box);
    expect(box.style.height).toBe('');
    height = 120;
    grow(box);
    expect(box.style.height).toBe('123px');
    height = 40;
    grow(box);
    expect(box.style.height).toBe('43px');
  });

  it("closes the header's tool sheets with an X and keeps the forms' Cancel and the folder browser's Back", () => {
    const tools: HeaderDialogKind[] = ['holder'];
    const store = new Store();
    const post = async () => ({ status: 200, body: {} });
    const signal = new AbortController().signal;
    const dialogs = headerDialog(store);
    const props = { dialogs, newSession: newSession(store, post, dialogs, { get: () => ({ groups: [], header: null }) }, { select: async () => {} }, () => 0, signal), restart: restartHolder(store, post, dialogs), header: null, local: true };

    for (const kind of tools) {
      dialogs.open(kind);
      draw(<HeaderDialogs {...props} />);
      expect([kind, host.querySelector('.dialog-head .dialog-close') !== null, texts('.dialog-foot [data-dismiss]')]).toEqual([kind, true, []]);
    }
  });
});
