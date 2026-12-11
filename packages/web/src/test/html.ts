import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import type { ComponentChild } from 'preact';
import { HeaderActionsContext, RowMenuActionsContext } from '../conversation/header.js';
import type { HeaderActions, RowMenuActions } from '../conversation/header.js';
import { HistoryActionsContext } from '../history/history.js';
import type { HistoryActions } from '../history/history.js';
import { ListActionsContext } from '../list/list.js';
import type { ListActions } from '../list/list.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';

/** Handlers that do nothing, for a tree drawn only to read its markup. */
const NO_LINKS: MarkdownLinks = { openFile: () => {}, openWorktreeFile: () => {}, openArtifact: () => {}, openWebLink: () => false, openPicture: () => {} };
const NO_HEADER: HeaderActions = { back: () => {}, open: () => {}, openSession: () => {}, newSession: () => {}, history: () => {} };
const NO_ROW_MENU: RowMenuActions = { act: () => {}, command: () => {}, report: () => {}, history: () => {}, openLink: () => {} };
const NO_LIST: ListActions = { open: () => {}, questions: () => {}, poolRow: () => false, menu: () => {}, openLink: () => {}, group: () => {}, band: () => {} };
const NO_HISTORY: HistoryActions = { chip: () => {}, chips: () => {}, section: () => {}, all: () => {}, filter: () => {}, run: () => {}, showState: () => {}, step: () => {}, pick: () => {}, closeStates: () => {}, open: () => {} };

/** A tree inside the page's handler providers, each handler doing nothing, for a part drawn only to read or measure its markup. */
export function inertControls(tree: ComponentChild): ComponentChild {
  return h(MarkdownLinksContext.Provider, { value: NO_LINKS }, h(HeaderActionsContext.Provider, { value: NO_HEADER }, h(RowMenuActionsContext.Provider, { value: NO_ROW_MENU }, h(ListActionsContext.Provider, { value: NO_LIST }, h(HistoryActionsContext.Provider, { value: NO_HISTORY }, tree)))));
}

/** The HTML a Preact tree draws, for tests that read a part's markup; with `press`, after a click on the control it selects, as a menu's button. */
export function html(tree: ComponentChild, press?: string): string {
  const host = document.createElement('div');

  render(inertControls(tree), host);

  try {
    if (press !== undefined) act(() => host.querySelector<HTMLElement>(press)!.click());
    return host.innerHTML;
  } finally {
    // An open menu listens on the document until its component ends.
    render(null, host);
  }
}
