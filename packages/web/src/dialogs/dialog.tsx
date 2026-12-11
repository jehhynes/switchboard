// The dialog over the page: a control's form, drawn from its fields.
import type { ComponentChildren, VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { GrowingText } from './grow.js';
import type { PageForm, RowControl } from '@volant/shared/routes/workItemActionRoutes';
import type { SnoozeChoice } from '@volant/shared/list/snooze';
import { chosenTarget, firstSnoozeDay, formCleared, formReady, formSent, hasLine, hasMainText } from './dialogModel.js';
import { TILE_COLORS, isTileColor } from '@volant/shared/list/workLook';
import { IconPicker } from '../list/workIcon.js';
import type { FormDialog } from './dialogModel.js';
import { ModalFrame } from './modalFrame.js';

/** What a row dialog's controls do: Cancel, also its backdrop's, its action with what the form sends, and a field's entry. */
export interface DialogActions {
  /** The form as its owner holds it now, and whether its control runs: what a press goes ahead with, which may be newer than what was drawn. */
  current(): { readonly dialog: FormDialog | null; readonly acting: boolean };
  cancel(): void;
  go(sent: RowControl): void;
  /** The field at `index` holds `value`: a text, the chosen value, a wake field's day index or `date`, an icon or a colour, or a check box's `true` or `false`. */
  enter(index: number, value: string): void;
  /** A wake field's date picked, as `yyyy-mm-dd`, or cleared with ''. */
  pick(index: number, day: string): void;
}

/** Every row dialog's frame; its backdrop and Escape cancel it, and Ctrl+Enter runs `submit` where given. */
function Frame({ title, subtitle, children, buttons, cancel, submit, focus }: { title: string; subtitle?: string | undefined; children: ComponentChildren; buttons: ComponentChildren; cancel: () => void; submit?: (() => void) | undefined; focus?: string | undefined }) {
  return (
    <ModalFrame title={title} subtitle={subtitle} titleId="dialog-title" dismiss={cancel} escape={cancel} submit={submit} focus={focus} buttons={buttons}>
      {children}
    </ModalFrame>
  );
}

/** The dialog over the page, or nothing: a form with Cancel, its action, and its clear button where it has one. */
export function renderDialog(dialog: FormDialog | null, acting: boolean, actions: DialogActions): VNode | null {
  return dialog === null ? null : <RowDialog dialog={dialog} acting={acting} actions={actions} />;
}

function RowDialog({ dialog, acting, actions }: { dialog: FormDialog; acting: boolean; actions: DialogActions }) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  const { form } = dialog;

  // A one-line box opens with its text selected, so typing replaces it.
  useLayoutEffect(() => {
    cancelButton.current?.closest('.dialog')?.querySelector<HTMLInputElement>('.dialog-line')?.select();
  }, []);
  // A form not given yet goes back to its text; a missing or early date, to its box.
  const go = (): void => {
    const now = actions.current();

    if (now.acting || now.dialog === null) {
      return;
    }

    const sent = formReady(now.dialog) ? formSent(now.dialog) : null;

    if (sent === null) {
      cancelButton.current?.closest('.dialog')?.querySelector<HTMLElement>(formReady(now.dialog) ? '.dialog-date' : '.dialog-input')?.focus();
      return;
    }

    actions.go(sent);
  };
  // Goes ahead with every field cleared but a check box (`formCleared`).
  const clear = (): void => {
    const now = actions.current();

    if (!now.acting && now.dialog !== null) {
      actions.go(formCleared(now.dialog.form));
    }
  };
  const cancel = (
    <button type="button" ref={cancelButton} class="dialog-button secondary" data-action="dialog-cancel" data-dismiss onClick={actions.cancel}>
      Cancel
    </button>
  );
  const buttons = (label: string, disabled: boolean, danger = false) => (
    <>
      {form.clear === null ? null : (
        <button type="button" class="dialog-button secondary dialog-clear" data-action="dialog-clear" disabled={acting} onClick={clear}>
          {form.clear}
        </button>
      )}
      {cancel}
      <button type="button" class={`dialog-button primary${danger ? ' danger' : ''}`} data-action="dialog-go" disabled={disabled} onClick={go}>
        {label}
      </button>
    </>
  );

  return (
    // Ctrl+Enter goes ahead in a form with a main text box, which takes several lines, and Enter too in a one-line box. A form starts in its
    // main text box; a confirmation starts on Cancel, so Enter cancels it.
    <Frame title={form.question} subtitle={form.subtitle ?? undefined} cancel={actions.cancel} submit={hasMainText(form) ? go : undefined} focus={hasMainText(form) ? '.dialog-input' : form.fields.length === 0 ? '.dialog-foot [data-dismiss]' : undefined} buttons={buttons(form.action, acting || !formReady(dialog), form.danger)}>
      {form.detail === null ? null : <p class="dialog-detail">{form.detail}</p>}
      {form.fields.map((field, index) => formField(dialog, field, index, actions, go))}
      {hasMainText(form) ? <p class="dialog-note keys">{hasLine(form) ? 'Enter' : 'Ctrl+Enter'} to {form.action.toLowerCase().replace(/…$/, '')}.</p> : null}
    </Frame>
  );
}

/**
 * A form's field, each input marked with its index: a choice's list, the main text box, a one-line main text box, which Enter sends with `go`,
 * with its label and note where it has them, an icon picker, a colour's swatches, a check box, or a wake time's days, a picked date and the
 * choice without one.
 */
function formField(dialog: FormDialog, field: PageForm['fields'][number], index: number, actions: DialogActions, go: () => void): VNode {
  const value = dialog.values[index]!;
  const at = String(index);

  if (field.kind === 'choice') {
    return (
      <label class="dialog-field">
        <span class="dialog-label">{field.label}</span>
        <select class="dialog-select" data-field={at} onInput={(event) => actions.enter(index, event.currentTarget.value)}>
          {field.values.map((one) => (
            <option value={one} selected={one === value}>
              {one}
            </option>
          ))}
        </select>
      </label>
    );
  }

  if (field.kind === 'handoff') {
    return handoffField(dialog, field, index, actions);
  }

  if (field.kind === 'text') {
    const box = <GrowingText class={`dialog-input${field.text === null ? '' : ' tall'}`} data-field={at} rows={field.text === null ? 3 : 6} aria-label={field.label ?? dialog.form.question} value={value} onInput={(event) => actions.enter(index, event.currentTarget.value)} />;

    return field.label === undefined ? (
      box
    ) : (
      <label class="dialog-field">
        <span class="dialog-label">{field.label}</span>
        {box}
      </label>
    );
  }

  if (field.kind === 'icon') {
    const color = dialog.form.fields.findIndex((one) => one.kind === 'color');
    const chosen = color === -1 ? '' : dialog.values[color]!;

    return <IconPicker label={field.label} value={value === '' ? null : value} shapes={field.shapes} color={isTileColor(chosen) ? chosen : null} choose={(name) => actions.enter(index, name ?? '')} />;
  }

  if (field.kind === 'color') {
    return (
      <div class="dialog-field">
        <span class="dialog-label" id={`field-${at}-label`}>
          {field.label}
        </span>
        <div class="color-swatches" role="radiogroup" aria-labelledby={`field-${at}-label`}>
          {TILE_COLORS.map((color) => (
            <button type="button" role="radio" class={`color-swatch tile-${color}${value === color ? ' on' : ''}`} data-field={at} data-color={color} aria-checked={value === color} aria-label={color} title={color} onClick={() => actions.enter(index, color)}></button>
          ))}
        </div>
      </div>
    );
  }

  if (field.kind === 'check') {
    return (
      <label class="dialog-check">
        <input type="checkbox" data-field={at} checked={value === 'true'} onChange={(event) => actions.enter(index, String(event.currentTarget.checked))} />
        <span>{field.label}</span>
      </label>
    );
  }

  if (field.kind === 'line' && field.label !== undefined) {
    return (
      <label class="dialog-field">
        <span class="dialog-label">{field.label}</span>
        {lineInput(dialog, field, index, actions, go)}
        {field.note === undefined ? null : <span class="dialog-hint">{field.note}</span>}
      </label>
    );
  }

  if (field.kind === 'line') {
    return lineInput(dialog, field, index, actions, go);
  }

  const first = firstSnoozeDay(dialog.days) ?? undefined;
  // The days, then a picked date, then the choice that wakes only when the operator ends it.
  const timed = dialog.days.map((choice, day) => ({ choice, day })).filter(({ choice }) => choice.until !== null);
  const open = dialog.days.map((choice, day) => ({ choice, day })).filter(({ choice }) => choice.until === null);
  const row = ({ choice, day }: { choice: SnoozeChoice; day: number }) => (
    <label class="dialog-choice">
      <input type="radio" name={`field-${at}`} data-field={at} value={String(day)} checked={value === String(day)} onChange={() => actions.enter(index, String(day))} />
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
          <input type="radio" name={`field-${at}`} data-field={at} value="date" checked={value === 'date'} onChange={() => actions.enter(index, 'date')} />
          <span class="dialog-choice-label">On</span>
          <input type="date" class="dialog-date" data-field={at} min={first} value={dialog.day} aria-label={`${dialog.form.question} end date`} onInput={(event) => actions.pick(index, event.currentTarget.value)} />
        </label>
        {open.map(row)}
      </div>
    </fieldset>
  );
}

/**
 * Continue on another provider…'s target: each model under its provider, and under them the conversation's size against the chosen model's
 * context window, in the error colour when it does not fit; while the server reads the conversation, or when it could not, what happened.
 */
function handoffField(dialog: FormDialog, field: Extract<PageForm['fields'][number], { kind: 'handoff' }>, index: number, actions: DialogActions): VNode {
  const state = dialog.handoff ?? 'loading';
  const targets = state !== 'loading' && 'targets' in state ? state.targets : [];
  const chosen = chosenTarget(dialog);
  const providers = [...new Map(targets.map((one) => [one.provider, one.providerLabel])).entries()];
  const size = state === 'loading' ? 'Reading the conversation…' : 'error' in state ? state.error : chosen === null ? 'No other provider is installed.' : chosen.text;
  const fails = state !== 'loading' && ('error' in state || chosen?.fits !== true);

  return (
    <div class="dialog-field">
      <label class="dialog-field handoff-target">
        <span class="dialog-label">{field.label}</span>
        <select class="dialog-select" data-field={String(index)} disabled={targets.length === 0} onInput={(event) => actions.enter(index, event.currentTarget.value)}>
          {providers.map(([provider, label]) => (
            <optgroup label={label}>
              {targets
                .filter((one) => one.provider === provider)
                .map((one) => (
                  <option value={one.id} selected={one.id === dialog.values[index]}>
                    {one.modelLabel}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      </label>
      <p class={`dialog-note handoff-size${fails ? ' fails' : ''}`} role="status">
        {size}
      </p>
    </div>
  );
}

/** A one-line main text box, named by its label or else the form's question, which Enter sends with `go`. */
function lineInput(dialog: FormDialog, field: Extract<PageForm['fields'][number], { kind: 'line' }>, index: number, actions: DialogActions, go: () => void): VNode {
  return (
    <input
      type="text"
      class="dialog-input dialog-line"
      data-field={String(index)}
      maxLength={field.max}
      aria-label={field.label ?? dialog.form.question}
      value={dialog.values[index]!}
      onInput={(event) => actions.enter(index, event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.isComposing) {
          event.preventDefault();
          go();
        }
      }}
    />
  );
}
