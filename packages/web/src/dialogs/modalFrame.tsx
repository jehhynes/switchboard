// The frame every dialog over the page is drawn in (architecture.md § Web page, Dialogs): a title bar, a body that scrolls, and a footer of
// buttons, over a backdrop that dismisses it.
import type { ComponentChildren } from 'preact';

export interface ModalFrameProps {
  title: ComponentChildren;
  /** A line under the title naming what the dialog acts on, cut to one line, such as Snooze's work item. */
  subtitle?: string | undefined;
  /** The title's id, which names the dialog. */
  titleId: string;
  /** What dismisses the dialog: the `data-action` its page's click handler reads, or a handler. */
  dismiss: string | (() => void);
  /** The footer's buttons; none for a dialog the title bar's X closes. */
  buttons?: ComponentChildren | undefined;
  /** An X at the title bar's right, for a dialog whose footer has no Cancel or Close. */
  close?: boolean | undefined;
  /** A class for a dialog wider or laid out apart from the rest. */
  wide?: string | undefined;
  /** A class for the backdrop, as Settings' asks give theirs. */
  backdrop?: string | undefined;
  role?: 'dialog' | 'alertdialog';
  children?: ComponentChildren;
}

/** A dialog's frame: the title bar with its X where asked, the body, the footer, and a backdrop a press on which dismisses it. */
export function ModalFrame({ title, subtitle, titleId, dismiss, buttons, close = false, wide, backdrop, role = 'dialog', children }: ModalFrameProps) {
  const action = typeof dismiss === 'string' ? { 'data-action': dismiss } : {};

  return (
    <div class={`dialog-backdrop${backdrop === undefined ? '' : ` ${backdrop}`}`} {...action} onClick={typeof dismiss === 'string' ? undefined : (event) => event.target === event.currentTarget && dismiss()}>
      <div class={`dialog${wide === undefined ? '' : ` ${wide}`}`} role={role} aria-modal="true" aria-labelledby={titleId}>
        <div class="dialog-head">
          {subtitle === undefined ? (
            <h2 id={titleId} class="dialog-title" title={typeof title === 'string' ? title : undefined}>
              {title}
            </h2>
          ) : (
            <div class="dialog-titles">
              <h2 id={titleId} class="dialog-title">
                {title}
              </h2>
              <p class="dialog-subtitle" title={subtitle}>
                {subtitle}
              </p>
            </div>
          )}
          {close ? (
            <button type="button" class="icon dialog-close" {...action} onClick={typeof dismiss === 'string' ? undefined : dismiss} data-dismiss title="Close" aria-label="Close">
              <span class="codicon codicon-close" aria-hidden="true"></span>
            </button>
          ) : null}
        </div>
        <div class="dialog-body">{children}</div>
        {buttons === undefined ? null : <div class="dialog-foot">{buttons}</div>}
      </div>
    </div>
  );
}
