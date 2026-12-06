import { h, render } from 'preact';
import type { ComponentChild } from 'preact';
import { HeaderActionsContext, RowMenuActionsContext } from '../conversation/header.js';
import type { HeaderActions, RowMenuActions } from '../conversation/header.js';
import { ListActionsContext } from '../list/list.js';
import type { ListActions } from '../list/list.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';

/** Handlers that do nothing, for a tree drawn only to read its markup. */
const NO_LINKS: MarkdownLinks = { openFile: () => {}, openWorktreeFile: () => {}, openArtifact: () => {}, openWebLink: () => false };
const NO_HEADER: HeaderActions = { back: () => {}, drawer: () => {}, picker: () => {}, actions: () => {}, open: () => {}, openSession: () => {}, newSession: () => {}, history: () => {} };
const NO_ROW_MENU: RowMenuActions = { act: () => {}, command: () => {}, report: () => {}, history: () => {}, openLink: () => {}, linkMenu: () => {} };
const NO_LIST: ListActions = { open: () => {}, questions: () => {}, poolRow: () => {}, openLink: () => {}, group: () => {}, band: () => {} };

/** A tree inside the page's handler providers, each handler doing nothing, for a part drawn only to read or measure its markup. */
export function inertControls(tree: ComponentChild): ComponentChild {
  return h(MarkdownLinksContext.Provider, { value: NO_LINKS }, h(HeaderActionsContext.Provider, { value: NO_HEADER }, h(RowMenuActionsContext.Provider, { value: NO_ROW_MENU }, h(ListActionsContext.Provider, { value: NO_LIST }, tree))));
}

/** The HTML a Preact tree draws, for tests that read a part's markup. */
export function html(tree: ComponentChild): string {
  const host = document.createElement('div');

  render(inertControls(tree), host);
  return host.innerHTML;
}
