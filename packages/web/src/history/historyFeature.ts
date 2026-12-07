// The History feature (architecture.md § Web page): its tab, its state in its slices (historySlice.ts), the server reads that keep it current
// while it shows (historyReads.ts), and the States dialog. The page reaches it only through what it returns.
import { h } from 'preact';
import type { PageRow, ScopeView, StateView } from '@switchboard/protocol';
import type { SourceIcon } from '@switchboard/core';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import { mount } from '../shell/island.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import { tabUrl } from '../shell/pageState.js';
import { withScroll } from '../shell/route.js';
import type { ScrollPlace } from '../shell/route.js';
import type { PageMoments } from '../shell/moments.js';
import type { Store } from '../shell/store.js';
import type { opened as openedSlice, TabKind } from '../tabs/tabs.js';
import type { TabSetPart } from '../tabs/tabSets.js';
import { needsYou } from './history.js';
import type { HistoryActions, HistoryHead } from './history.js';
import { HistoryPane, HistoryStates } from './historyPane.js';
import type { HistoryDrawn } from './historyPane.js';
import { historyReads } from './historyReads.js';
import { historySlice } from './historySlice.js';
import { historyKind } from './historyTab.js';

/** The page's facts History reads, which no slice holds yet, and the page's moments it acts at. */
export interface HistoryPage {
  /** The open work item's row, its scope and the session state the page pins; null for none. */
  row(): PageRow | null;
  scope(): ScopeView | null;
  state(): StateView | null;
  /** The source kinds' declared logos by kind (list.tsx `sourceIcons`). */
  icons(): Readonly<Record<string, SourceIcon>>;
  now(): number;
  /** Whether this is this computer's page, which can open a folder in VS Code. */
  local(): boolean;
  /** The scroll places this tab kept (route.ts). */
  scrollPlaces(): Record<string, ScrollPlace>;
  /** The work item opened last (tabs.ts `opened`): each new one starts with History closed. */
  opened: Pick<ReturnType<typeof openedSlice>, 'item' | 'subscribe'>;
  /** The tab each draw shows, and the stream's events. */
  moments: Pick<PageMoments, 'shown' | 'event'>;
}

/** What History asks of the tab choice and of the features its links open in, which export no commands yet. */
export interface HistoryCommands {
  /** Chooses the kind's tab, as a press on it does. */
  choose(kind: TabKind): void;
  /** Shows the kind's tab, asked for from a menu, and gives it the focus. */
  show(kind: TabKind): void;
  /** Closes a tab by its ID, through its kind (`closeDoc`). */
  closeTab(id: string, focused: boolean): void;
  openLink(url: string, label: string): void;
  openFile(path: string): void;
  /** Opens the work item's folder in VS Code. */
  openFolder(): void;
  /** Shows a session of a work item in the conversation, read-only when earlier. */
  openSession(workItemId: number, sessionId: string): void;
  /** Draws the Mermaid diagrams under an element. */
  drawDiagrams(element: HTMLElement): void;
  /** What a link in its Markdown opens. */
  links: MarkdownLinks;
}

/**
 * The History feature, which ends its reads and timers with `signal`: its tab kind, its part of a work item's kept tabs, and its commands. Its
 * States dialog is drawn into `statesHost`.
 */
export function historyFeature(store: Store, post: Post<Answer>, signal: AbortSignal, statesHost: HTMLElement, page: HistoryPage, commands: HistoryCommands) {
  const history = historySlice(store);
  const reads = historyReads(history, post, signal);
  /** The History body each pane last brought back to its kept place, so it is placed once each time it shows. */
  const placed = new WeakMap<HTMLElement, HTMLElement>();

  /** Whether the History tab shows: open for the open work item. */
  const open = (): boolean => history.openFor() !== null && history.openFor() === page.scope()?.workItemId;
  /** Whether the open work item's row offers its ticket's History, which the History tab reads under the state. */
  const offered = (): boolean => (page.row()?.history ?? null) !== null;

  /** The head History shows before its ticket's History loads: the open work item's row and scope (`HistoryHead`). */
  const head = (): HistoryHead => {
    const row = page.row();
    const scope = page.scope();

    return {
      key: row?.history?.key ?? row?.ticket ?? '',
      title: scope?.title ?? row?.title ?? '',
      sourceKind: row?.sourceKind ?? null,
      sourceIcon: row === null ? undefined : page.icons()[row.sourceKind],
      playbook: row === null || row.playbook === '' ? null : row.playbook,
      status: row?.mark?.title ?? null,
      needsYou: needsYou(row),
      workItemId: scope?.workItemId ?? row?.workItemId ?? null,
      sessionId: scope?.sessionId ?? null,
    };
  };

  /** History's place: its body's scroll top in the pane that shows it. */
  const keep = (places: Record<string, ScrollPlace>, w: number, pane: HTMLElement): Record<string, ScrollPlace> => {
    const body = pane.querySelector<HTMLElement>('.hist-body');

    // Only a body brought back to its place: one still loading would keep the top in place of the operator's place.
    return body === null || placed.get(pane) !== body ? places : withScroll(places, `${w} history`, { id: null, offset: 0, pinned: false, top: body.scrollTop });
  };
  const place = (pane: HTMLElement): void => {
    const body = pane.querySelector<HTMLElement>('.hist-body');
    const w = page.scope()?.workItemId;

    // Not while the ticket's History loads: a body too short for the place would lose it. The state alone draws at once.
    if (body === null || w == null || (offered() && history.shown()?.view == null) || placed.get(pane) === body) {
      return;
    }

    placed.set(pane, body);

    const top = page.scrollPlaces()[`${w} history`]?.top;

    if (top !== undefined) {
      body.scrollTop = top;
    }
  };
  /** The States dialog's picker takes the focus. */
  const focusPicker = (): void => document.querySelector<HTMLElement>('.hist-state-pick')?.focus();

  const actions: HistoryActions = {
    chip: history.chip,
    chips: history.chips,
    section: history.section,
    all: (expand) => history.all(expand, head(), page.state()?.id ?? null, page.now()),
    filter: history.filter,
    run: history.run,
    showState: (at) => history.showState(at.section, at.id, at.opener),
    step: (step) => {
      const focused = document.activeElement;

      // A step button that reached the end is disabled, and Back to latest goes, so the focus moves to the picker.
      if (history.step(step, page.state(), head()) && ((focused instanceof HTMLButtonElement && focused.disabled) || step === Infinity)) {
        focusPicker();
      }
    },
    pick: history.pick,
    closeStates: () => {
      const opener = history.closeStates();

      // Closing the dialog gives the focus back to the button that opened it.
      if (opener !== null) document.querySelector<HTMLElement>(opener)?.focus();
    },
    open: (target) => {
      switch (target.kind) {
        case 'url': {
          const url = tabUrl(target.url);

          if (url !== null) commands.openLink(url, target.label);
          return;
        }
        case 'file':
          commands.openFile(target.path);
          return;
        case 'folder':
          commands.openFolder();
          return;
        case 'session':
          commands.openSession(target.workItemId, target.sessionId);
      }
    },
  };
  const drawn = (): HistoryDrawn => ({ open: history.shown(), head: head(), state: page.state(), now: page.now(), actions });

  const kind: TabKind = historyKind(
    { open, unread: () => page.state()?.unread === true, closeTab: (focused) => commands.closeTab(kind.id, focused) },
    {
      draw: (pane) =>
        h(HistoryPane, {
          ...drawn(),
          offered: offered(),
          local: page.local(),
          drawn: () => {
            commands.drawDiagrams(pane);
            place(pane);
          },
        }),
      classes: () => ['history-pane'],
      leave: (pane) => void placed.delete(pane),
      keep,
    },
    history.setFor,
    () => commands.choose(kind),
  );

  /** Opens the open work item's History tab, selects it and gives it the focus. */
  const openTab = (): void => {
    history.setFor(page.scope()?.workItemId ?? null);
    commands.show(kind);
  };

  // Each new work item opens with History closed, until asked for or its kept tabs open it; before the page's own `opened` listener puts its
  // tabs out. History a row's menu chose before the work item's `hello` opens once its kept tabs and the route's tab are back.
  page.opened.subscribe((item) => {
    const asked = history.waiting();

    history.setFor(null);
    history.wait(null);

    if (asked !== null && asked === item) {
      queueMicrotask(() => page.scope()?.workItemId === asked && openTab());
    }
  });

  // Each draw follows whether the History tab shows, so its ticket's History is read only then, and its States dialog shows only then.
  page.moments.shown.subscribe(({ tab }) => {
    const shows = tab === kind.id;

    reads.follow(shows ? (page.row()?.history ?? null) : null);
    mount(statesHost, shows && offered() ? h(MarkdownLinksContext.Provider, { value: commands.links }, h(HistoryStates, drawn())) : null);
  });
  page.moments.event.subscribe(({ type, before }) => {
    // A list change or a new pinned state reads an open History again soon: the new state moves the one before it into the timeline.
    if (type === 'list' || (type === 'state' && page.state()?.id !== before?.id)) {
      reads.changed();
    }
  });

  return {
    kind,
    /** `history: true` in the work item's kept tabs while History is open for it; absent while closed. */
    tabs: {
      valid: (set) => set['history'] === undefined || typeof set['history'] === 'boolean',
      keep: () => (kind.shows() ? { history: true } : {}),
      restore: (set, workItemId) => history.setFor(set['history'] === true ? workItemId : null),
    } satisfies TabSetPart,
    /** Opens the open work item's History tab, as the header's menu does. */
    open: openTab,
    /** Opens the open work item's History tab, as a row's menu does once its work item shows: one whose `hello` has not come yet once its kept tabs are back. */
    openWithTabs: (): void => {
      const w = page.scope()?.workItemId;

      if (w != null && w !== page.opened.item()) {
        history.wait(w);
      } else {
        openTab();
      }
    },
    /** The reads and the operator's settings of History, which the page draws again on each change of. */
    changes: history.changes,
  };
}
