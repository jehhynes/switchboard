// The History feature (architecture.md § Web page): its tab, its state in its slices (historySlice.ts), the server reads that keep it current
// while it shows (historyReads.ts), and the States dialog. The page reaches it only through what it returns.
import { createPortal, h } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import type { Post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Answer } from '../connection/request.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { Documents } from '../documents/documents.js';
import type { List } from '../list/listFeature.js';
import type { ListSlice } from '../list/listSlice.js';
import type { Layers } from '../shell/layers.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import { tabUrl } from '../tabs/linkTab.js';
import { usePanePlace, useScrollPlace } from '../shell/panes.js';
import type { SelectCommands } from '../shell/selectCommands.js';
import type { Store } from '../shell/store.js';
import type { Links } from '../tabs/linksFeature.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { opened as openedSlice, TabKind } from '../tabs/tabs.js';
import type { TabSetPart } from '../tabs/tabSets.js';
import { needsYou } from './history.js';
import type { HistoryActions, HistoryHead } from './history.js';
import { HistoryPane, HistoryStates } from './historyPane.js';
import type { HistoryDrawn } from './historyPane.js';
import { historyReads } from './historyReads.js';
import { historySlice } from './historySlice.js';
import { historyKind } from './historyTab.js';

/** What History takes from the page's environment. */
export interface HistoryPorts {
  store: Store;
  post: Post<Answer>;
  /** Ends its reads, timers and subscriptions with the page. */
  signal: AbortSignal;
  now(): number;
}

/** The owners whose selectors History reads and whose commands it calls, each passed whole. */
export interface HistoryOwners {
  /** The open work item's row, which offers its ticket's History, and the source icons; a change of the list moves the timeline. */
  list: Pick<ListSlice, 'row' | 'icons' | 'subscribe'>;
  /** The open work item's scope and the state the page pins; a new pinned state moves the timeline. */
  session: Pick<SessionSlice, 'scope' | 'state' | 'subscribe'>;
  /** Whether this is this computer's page, which can open a folder in VS Code. */
  connection: Pick<ConnectionSlice, 'local'>;
  /** The work item opened last (tabs.ts `opened`): each new one starts with History closed. */
  opened: Pick<ReturnType<typeof openedSlice>, 'item' | 'subscribe'>;
  tabs: Pick<TabCommands, 'choose' | 'show' | 'closeTab' | 'showing'>;
  selecting: Pick<SelectCommands, 'openSession'>;
  /** The features History's links open in, which the page builds after History. */
  parts(): { links: Pick<Links, 'openLink'>; documents: Pick<Documents, 'openFile'>; list: Pick<List, 'runCommand'> };
}

/** Where History draws outside its pane. */
export interface HistoryPanes {
  /** The host the States dialog is drawn into. */
  statesHost: HTMLElement;
  /** The page's layers, which take in the States dialog once it is drawn or removed. */
  layers: Pick<Layers, 'sync'>;
  /** What a link in its Markdown opens. */
  links: MarkdownLinks;
}

/** The History feature: its tab kind, its part of a work item's kept tabs, and its commands. */
export function historyFeature({ store, post, signal, now }: HistoryPorts, owners: HistoryOwners, panes: HistoryPanes) {
  const { list, session, tabs } = owners;
  const history = historySlice(store);
  const reads = historyReads(history, post, signal);

  /** Whether the History tab shows: open for the open work item. */
  const open = (): boolean => history.openFor() !== null && history.openFor() === session.scope()?.workItemId;
  /** Whether the open work item's row offers its ticket's History, which the History tab reads under the state. */
  const offered = (): boolean => (list.row()?.history ?? null) !== null;

  /** The head History shows before its ticket's History loads: the open work item's row and scope (`HistoryHead`). */
  const head = (): HistoryHead => {
    const row = list.row();
    const scope = session.scope();

    return {
      key: row?.history?.key ?? row?.ticket ?? '',
      title: scope?.title ?? row?.title ?? '',
      sourceKind: row?.sourceKind ?? null,
      sourceIcon: row === null ? undefined : list.icons()[row.sourceKind],
      playbook: row === null || row.playbook === '' ? null : row.playbook,
      status: row?.mark?.title ?? null,
      needsYou: needsYou(row),
      workItemId: scope?.workItemId ?? row?.workItemId ?? null,
      sessionId: scope?.sessionId ?? null,
    };
  };

  /** The States dialog's picker takes the focus. */
  const focusPicker = (): void => document.querySelector<HTMLElement>('.hist-state-pick')?.focus();
  /** Where a step or closing the States dialog moves the focus, once the pane has drawn the dialog as it changed and the layers took it in. */
  let focusNext: (() => void) | null = null;
  const settleFocus = (): void => {
    const run = focusNext;

    focusNext = null;
    run?.();
  };

  const actions: HistoryActions = {
    chip: history.chip,
    chips: history.chips,
    section: history.section,
    all: (expand) => history.all(expand, head(), session.state()?.id ?? null, now()),
    filter: history.filter,
    run: history.run,
    showState: (at) => history.showState(at.section, at.id, at.opener),
    step: (step) => {
      const focused = document.activeElement;

      // A step button that reached the end is disabled once drawn, and Back to latest goes, so the focus moves to the picker.
      if (history.step(step, session.state(), head())) {
        focusNext = () => {
          if (step === Infinity || (focused instanceof HTMLButtonElement && focused.disabled)) focusPicker();
        };
      }
    },
    pick: history.pick,
    closeStates: () => {
      const opener = history.closeStates();

      // Closing the dialog gives the focus back to the button that opened it, once the page under the dialog is no longer inert.
      if (opener !== null) focusNext = () => document.querySelector<HTMLElement>(opener)?.focus();
    },
    open: (target) => {
      switch (target.kind) {
        case 'url': {
          const url = tabUrl(target.url);

          if (url !== null) owners.parts().links.openLink(url, target.label);
          return;
        }
        case 'file':
          owners.parts().documents.openFile(target.path);
          return;
        case 'folder':
          void owners.parts().list.runCommand();
          return;
        case 'session':
          void owners.selecting.openSession(target.workItemId, target.sessionId);
      }
    },
  };
  const drawn = (): HistoryDrawn => ({ open: history.shown(), head: head(), state: session.state(), now: now(), actions });

  /**
   * The History tab's pane, which keeps its body's place: not while the ticket's History loads, as a body too short for the place would lose it;
   * the state alone draws at once.
   */
  const Pane = ({ workItemId }: { workItemId: number | null }) => {
    const { box } = usePanePlace();

    useScrollPlace(workItemId === null ? null : `${workItemId} history`, () => box.querySelector<HTMLElement>('.hist-body'), !(offered() && history.shown()?.view == null));
    // While the page shows the History tab, not under the phone's list, its ticket's History is read and its States dialog shows, in its own
    // host; the page's layers take the dialog in after each draw of the page.
    const shows = tabs.showing() === kind;

    useLayoutEffect(() => {
      reads.follow(shows ? (list.row()?.history ?? null) : null);
      panes.layers.sync();
      settleFocus();
    });
    useLayoutEffect(
      () => () => {
        reads.follow(null);
        focusNext = null;
      },
      [],
    );
    return [
      h(HistoryPane, { ...drawn(), offered: offered(), local: owners.connection.local() }),
      createPortal(shows && offered() ? h(MarkdownLinksContext.Provider, { value: panes.links }, h(HistoryStates, drawn())) : null, panes.statesHost),
    ];
  };
  const kind: TabKind = historyKind({ open, unread: () => session.state()?.unread === true }, { Pane, classes: () => ['history-pane'] }, history.setFor, tabs);

  /** Opens the open work item's History tab, selects it and gives it the focus. */
  const openTab = (): void => {
    history.setFor(session.scope()?.workItemId ?? null);
    tabs.show(kind, true);
  };

  // Each new work item opens with History closed, until asked for or its kept tabs open it; before the page's own `opened` listener puts its
  // tabs out. History a row's menu chose before the work item's `hello` opens once its kept tabs and the route's tab are back.
  owners.opened.subscribe((item) => {
    const asked = history.waiting();

    history.setFor(null);
    history.wait(null);

    if (asked !== null && asked === item) {
      queueMicrotask(() => session.scope()?.workItemId === asked && openTab());
    }
  });

  // A change of the list or a new pinned state reads an open History again soon: the new state moves the one before it into the timeline.
  const stops = [list.subscribe(() => reads.changed()), session.subscribe((next, before) => next.state?.id !== before.state?.id && reads.changed())];

  signal.addEventListener('abort', () => stops.forEach((stop) => stop()));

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
      const w = session.scope()?.workItemId;

      if (w != null && w !== owners.opened.item()) {
        history.wait(w);
      } else {
        openTab();
      }
    },
    /** The reads and the operator's settings of History, which the page draws again on each change of. */
    changes: history.changes,
  };
}

export type HistoryFeature = ReturnType<typeof historyFeature>;
