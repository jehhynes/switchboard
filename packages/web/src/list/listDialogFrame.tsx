// The frame of the list header's dialogs (architecture.md § Web page, Dialogs).
import type { ComponentChildren } from 'preact';
import { ModalFrame } from '../dialogs/modalFrame.js';

/** A dialog of the list's header; its X and backdrop send `list-dialog-cancel`. */
export function ListDialogFrame({ title, subtitle, children, buttons, wide, close }: { title: string; subtitle?: string | undefined; children: ComponentChildren; buttons?: ComponentChildren; wide?: 'server-log-dialog' | 'held-dialog' | 'pair-dialog' | undefined; close?: boolean | undefined }) {
  return (
    <ModalFrame title={title} subtitle={subtitle} titleId="list-dialog-title" dismiss="list-dialog-cancel" buttons={buttons} close={close} wide={wide}>
      {children}
    </ModalFrame>
  );
}
