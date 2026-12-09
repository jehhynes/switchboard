// The frame of the list header's dialogs (architecture.md § Web page, Dialogs).
import type { ComponentChildren } from 'preact';
import { ModalFrame } from '../dialogs/modalFrame.js';

/**
 * A dialog of the list's header: its X, its backdrop and Escape run `dismiss`, unless `escape` handles Escape; `focus` names the control that
 * takes the focus as it opens.
 */
export function ListDialogFrame({ title, subtitle, children, buttons, wide, close, dismiss, escape, focus }: { title: string; subtitle?: string | undefined; children: ComponentChildren; buttons?: ComponentChildren; wide?: 'server-log-dialog' | 'held-dialog' | undefined; close?: boolean | undefined; dismiss: () => void; escape?: (() => void) | undefined; focus?: string | undefined }) {
  return (
    <ModalFrame title={title} subtitle={subtitle} titleId="list-dialog-title" dismiss={dismiss} escape={escape ?? dismiss} buttons={buttons} close={close} wide={wide} focus={focus}>
      {children}
    </ModalFrame>
  );
}
