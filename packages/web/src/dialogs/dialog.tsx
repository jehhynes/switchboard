// The dialog over the page (architecture.md § Web page): Delete's or Stop session's question, Snooze…'s choices, a control's text as an input
// dialog asks for it, or a drafted text the clipboard refused.
import type { ComponentChildren, VNode } from 'preact';
import { GrowingText } from './grow.js';
import { firstSnoozeDay, inputReady } from '../tabs/render.js';
import type { Dialog } from '../tabs/render.js';
import { ModalFrame } from './modalFrame.js';

/** The row actions whose question asks before something that cannot be undone, so their button is drawn in the danger colour. */
const DESTRUCTIVE: ReadonlySet<string> = new Set(['delete', 'stop']);

/** Every row dialog's frame; its backdrop and X send `dialog-cancel`. */
function Frame({ title, subtitle, children, buttons, close }: { title: string; subtitle?: string | undefined; children: ComponentChildren; buttons: ComponentChildren; close?: boolean | undefined }) {
  return (
    <ModalFrame title={title} subtitle={subtitle} titleId="dialog-title" dismiss="dialog-cancel" buttons={buttons} close={close}>
      {children}
    </ModalFrame>
  );
}

/** The dialog over the page, or nothing: a question with Cancel and its action, Snooze…'s choices, date and comment, or a text to copy. */
export function renderDialog(dialog: Dialog | null, acting: boolean): VNode | null {
  if (dialog === null) {
    return null;
  }

  const cancel = (
    <button type="button" class="dialog-button secondary" data-action="dialog-cancel" data-dismiss>
      Cancel
    </button>
  );
  const go = (label: string, disabled: boolean, danger = false) => (
    <>
      {cancel}
      <button type="button" class={`dialog-button primary${danger ? ' danger' : ''}`} data-action="dialog-go" disabled={disabled}>
        {label}
      </button>
    </>
  );

  if (dialog.kind === 'confirm') {
    return (
      <Frame title={dialog.action.confirm?.question ?? dialog.action.label} buttons={go(dialog.action.confirm?.action ?? dialog.action.label, acting, DESTRUCTIVE.has(dialog.action.action))}>
        <p class="dialog-detail">{dialog.action.confirm?.detail ?? ''}</p>
      </Frame>
    );
  }

  if (dialog.kind === 'input') {
    const { input } = dialog;

    return (
      <Frame title={input.question} buttons={go(input.action, acting || !inputReady(dialog))}>
        <p class="dialog-detail">{input.detail}</p>
        {input.choice === null ? null : (
          <label class="dialog-field">
            <span class="dialog-label">{input.choice.label}</span>
            <select class="dialog-select">
              {input.choice.values.map((value) => (
                <option value={value} selected={value === dialog.picked}>
                  {value}
                </option>
              ))}
            </select>
          </label>
        )}
        <GrowingText class={`dialog-input${input.text === null ? '' : ' tall'}`} rows={input.text === null ? 3 : 6} aria-label={input.question} value={dialog.text} />
        <p class="dialog-note keys">Ctrl+Enter to {input.action.toLowerCase().replace(/…$/, '')}.</p>
      </Frame>
    );
  }

  if (dialog.kind === 'text') {
    return (
      <Frame
        title={dialog.title}
        close
        buttons={
          <button type="button" class="dialog-button primary" data-action="dialog-cancel" data-dismiss>
            Close
          </button>
        }
      >
        <p class="dialog-detail">The browser did not allow the clipboard. Select the text and copy it.</p>
        <GrowingText class="dialog-text" rows={6} readonly value={dialog.text} />
      </Frame>
    );
  }

  const first = firstSnoozeDay(dialog.choices);
  // The timed choices, then a picked date, then the snooze that only Unsnooze ends.
  const timed = dialog.choices.map((choice, index) => ({ choice, index })).filter(({ choice }) => choice.until !== null);
  const open = dialog.choices.map((choice, index) => ({ choice, index })).filter(({ choice }) => choice.until === null);
  const row = ({ choice, index }: { choice: (typeof dialog.choices)[number]; index: number }) => (
    <label class="dialog-choice">
      <input type="radio" name="snooze" value={String(index)} checked={dialog.picked === String(index)} />
      <span class="dialog-choice-label">{choice.label}</span>
      {choice.description === '' ? null : <span class="dialog-choice-detail">{choice.description}</span>}
    </label>
  );

  return (
    <Frame title="Snooze" subtitle={dialog.title} buttons={go('Snooze', acting)}>
      <fieldset class="dialog-field">
        <legend class="dialog-label">Wake on</legend>
        <div class="dialog-card">
          {timed.map(row)}
          <label class="dialog-choice">
            <input type="radio" name="snooze" value="date" disabled={first === null} checked={dialog.picked === 'date'} />
            <span class="dialog-choice-label">On</span>
            <input type="date" class="snooze-date" disabled={first === null} min={first ?? undefined} value={dialog.date} aria-label="Snooze end date" />
          </label>
          {open.map(row)}
        </div>
      </fieldset>
      <label class="dialog-field">
        <span class="dialog-label">Comment</span>
        <GrowingText class="snooze-comment" rows={2} placeholder="Optional, such as what it waits for" value={dialog.comment} />
      </label>
    </Frame>
  );
}
