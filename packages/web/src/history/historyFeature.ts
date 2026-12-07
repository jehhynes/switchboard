// The History feature (architecture.md § Web page): its tab, its state in its slices (historySlice.ts), the server reads that keep it current
// while it shows (historyReads.ts), and the States dialog. The page reaches it only through what it returns.
import { h } from 'preact';
import type { Post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Answer } from '../connection/request.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { Documents } from '../documents/documents.js';
import type { List } from '../list/listFeature.js';
import type { ListSlice } from '../list/listSlice.js';
import { mount } from '../shell/island.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import { tabUrl } from '../shell/pageState.js';
import { withScroll } from '../shell/route.js';
import type { ScrollPlace } from '../shell/route.js';
import type { Moment, Shown } from '../shell/moments.js';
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
  tabs: Pick<TabCommands, 'choose' | 'show' | 'closeTab'>;
  selecting: Pick<SelectCommands, 'openSession'>;
  /** The features History's links open in, which the page builds after History. */
  parts(): { links: Pick<Links, 'openLink'>; documents: Pick<Documents, 'openFile'>; list: Pick<List, 'runCommand'> };
}

/** What the page's draw gives History until History's pane is a component of the page's tree. */
export interface HistoryPanes {
  /** The host the States dialog is drawn into. */
  statesHost: HTMLElement;
  /** The tab each draw shows, which only the draw knows. */
  shown: Moment<Shown>;
  /** The scroll places this tab kept (route.ts). */
  scrollPlaces(): Record<string, ScrollPlace>;
  /** Draws the Mermaid diagrams under an element. */
  drawDiagrams(element: HTMLElement): void;
  /** What a link in its Markdown opens. */
  links: MarkdownLinks;
}

/** The History feature: its tab kind, its part of a work item's kept tabs, and its commands. */
export function historyFeature({ store, post, signal, now }: HistoryPorts, owners: HistoryOwners, panes: HistoryPanes) {
  const { list, session, tabs } = owners;
  const history = historySlice(store);
  const reads = historyReads(history, post, signal);
  /** The History body each pane last brought back to its kept place, so it is placed once each time it shows. */
  const placed = new WeakMap<HTMLElement, HTMLElement>();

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

  /** History's place: its body's scroll top in the pane that shows it. */
  const keep = (places: Record<string, ScrollPlace>, w: number, pane: HTMLElement): Record<string, ScrollPlace> => {
    const body = pane.querySelector<HTMLElement>('.hist-body');

    // Only a body brought back to its place: one still loading would keep the top in place of the operator's place.
    return body === null || placed.get(pane) !== body ? places : withScroll(places, `${w} history`, { id: null, offset: 0, pinned: false, top: body.scrollTop });
  };
  const place = (pane: HTMLElement): void => {
    const body = pane.querySelector<HTMLElement>('.hist-body');
    const w = session.scope()?.workItemId;

    // Not while the ticket's History loads: a body too short for the place would lose it. The state alone draws at once.
    if (body === null || w == null || (offered() && history.shown()?.view == null) || placed.get(pane) === body) {
      return;
    }

    placed.set(pane, body);

    const top = panes.scrollPlaces()[`${w} history`]?.top;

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
    all: (expand) => history.all(expand, head(), session.state()?.id ?? null, now()),
    filter: history.filter,
    run: history.run,
    showState: (at) => history.showState(at.section, at.id, at.opener),
    step: (step) => {
      const focused = document.activeElement;

      // A step button that reached the end is disabled, and Back to latest goes, so the focus moves to the picker.
      if (history.step(step, session.state(), head()) && ((focused instanceof HTMLButtonElement && focused.disabled) || step === Infinity)) {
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

  const kind: TabKind = historyKind(
    { open, unread: () => session.state()?.unread === true },
    {
      draw: (pane) =>
        h(HistoryPane, {
          ...drawn(),
          offered: offered(),
          local: owners.connection.local(),
          drawn: () => {
            panes.drawDiagrams(pane);
            place(pane);
          },
        }),
      classes: () => ['history-pane'],
      leave: (pane) => void placed.delete(pane),
      keep,
    },
    history.setFor,
    tabs,
  );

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

  // Each draw follows whether the History tab shows, so its ticket's History is read only then, and its States dialog shows only then.
  panes.shown.subscribe(({ tab }) => {
    const shows = tab === kind.id;

    reads.follow(shows ? (list.row()?.history ?? null) : null);
    mount(panes.statesHost, shows && offered() ? h(MarkdownLinksContext.Provider, { value: panes.links }, h(HistoryStates, drawn())) : null);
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
