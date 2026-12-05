// The dialog over the page (architecture.md § Web page): a control's form, drawn from its fields, or a drafted text the clipboard refused.
import type { ComponentChildren, VNode } from 'preact';
import { GrowingText } from './grow.js';
import type { PageForm } from '@switchboard/protocol';
import type { SnoozeChoice } from '@switchboard/core/snooze';
import { firstSnoozeDay, formReady, hasMainText } from './dialogModel.js';
import type { Dialog, FormDialog } from './dialogModel.js';
import { ModalFrame } from './modalFrame.js';

/** Every row dialog's frame; its backdrop and X send `dialog-cancel`. */
function Frame({ title, subtitle, children, buttons, close }: { title: string; subtitle?: string | undefined; children: ComponentChildren; buttons: ComponentChildren; close?: boolean | undefined }) {
  return (
    <ModalFrame title={title} subtitle={subtitle} titleId="dialog-title" dismiss="dialog-cancel" buttons={buttons} close={close}>
      {children}
    </ModalFrame>
  );
}

/** The dialog over the page, or nothing: a form with Cancel and its action, or a text to copy. */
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

  if (dialog.kind === 'form') {
    const { form } = dialog;

    return (
      <Frame title={form.question} subtitle={form.subtitle ?? undefined} buttons={go(form.action, acting || !formReady(dialog), form.danger)}>
        {form.detail === null ? null : <p class="dialog-detail">{form.detail}</p>}
        {form.fields.map((field, index) => formField(dialog, field, index))}
        {hasMainText(form) ? <p class="dialog-note keys">Ctrl+Enter to {form.action.toLowerCase().replace(/…$/, '')}.</p> : null}
      </Frame>
    );
  }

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

/**
 * A form's field, each input marked with its index: a choice's list, a main text box, a labelled text box, or a wake time's days, a picked date
 * and the choice without one.
 */
function formField(dialog: FormDialog, field: PageForm['fields'][number], index: number): VNode {
  const value = dialog.values[index]!;
  const at = String(index);

  if (field.kind === 'choice') {
    return (
      <label class="dialog-field">
        <span class="dialog-label">{field.label}</span>
        <select class="dialog-select" data-field={at}>
          {field.values.map((one) => (
            <option value={one} selected={one === value}>
              {one}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (field.kind === 'text') {
    return field.label === null ? (
      <GrowingText class={`dialog-input${field.text === null ? '' : ' tall'}`} data-field={at} rows={field.text === null ? 3 : 6} aria-label={dialog.form.question} value={value} />
    ) : (
      <label class="dialog-field">
        <span class="dialog-label">{field.label}</span>
        <GrowingText class="dialog-field-text" data-field={at} rows={2} placeholder={field.placeholder ?? undefined} value={value} />
      </label>
    );
  }

  const first = firstSnoozeDay(dialog.days) ?? undefined;
  // The days, then a picked date, then the choice that wakes only when the operator ends it.
  const timed = dialog.days.map((choice, day) => ({ choice, day })).filter(({ choice }) => choice.until !== null);
  const open = dialog.days.map((choice, day) => ({ choice, day })).filter(({ choice }) => choice.until === null);
  const row = ({ choice, day }: { choice: SnoozeChoice; day: number }) => (
    <label class="dialog-choice">
      <input type="radio" name={`field-${at}`} data-field={at} value={String(day)} checked={value === String(day)} />
      <span class="dialog-choice-label">{choice.label}</span>
      {choice.description === '' ? null : <span class="dialog-choice-detail">{choice.description}</span>}
    </label>
  );

  return (
    <fieldset class="dialog-field">
      <legend class="dialog-label">{field.label}</legend>
      <div class="dialog-card">
        {timed.map(row)}
        <label class="dialog-choice">
          <input type="radio" name={`field-${at}`} data-field={at} value="date" checked={value === 'date'} />
          <span class="dialog-choice-label">On</span>
          <input type="date" class="dialog-date" data-field={at} min={first} value={dialog.day} aria-label={`${dialog.form.question} end date`} />
        </label>
        {open.map(row)}
      </div>
    </fieldset>
  );
}
