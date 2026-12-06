// The History feature (architecture.md § Web page): its tab, its open state, the server reads that keep it current while it shows, and the States
// dialog. It owns the `history` slice; the page composes it from the inputs below and reaches it only through what it returns.
import { cloneElement, h } from 'preact';
import type { ComponentChild } from 'preact';
import type { PageRow, ScopeView, StateView } from '@switchboard/protocol';
import type { SourceIcon } from '@switchboard/core';
import { TICKET_HISTORY } from '@switchboard/protocol/viewRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { PageFeature } from '../shell/feature.js';
import { mount } from '../shell/island.js';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';
import { tabUrl } from '../shell/pageState.js';
import { withScroll } from '../shell/route.js';
import type { ScrollPlace, TabSetPart } from '../shell/route.js';
import type { Store } from '../shell/store.js';
import type { TabKind } from '../tabs/tabs.js';
import { EMPTY_HISTORY_UI, expandable, historyStates, needsYou, renderHistory, renderStatesDialog, stateStep } from './history.js';
import type { HistoryHead, HistoryOpen, HistoryUi } from './history.js';
import { historyKind } from './historyTab.js';

/** How often an open History reads the server again, so its times stay current. */
const HISTORY_REFRESH_MS = 30_000;
/** How soon after a list change, or a new pinned state, an open History reads the server again. */
const HISTORY_CHANGE_MS = 1_000;

/** What the History feature reads from the page and asks of it. */
export interface HistoryInputs {
  store: Store;
  /** Posts a page command with the page key (call.ts). */
  post: Post<Answer>;
  /** The page's root, whose History controls and fields the feature follows, and its States dialog's host. */
  root: HTMLElement;
  statesHost: HTMLElement;
  /** What a link in its Markdown opens. */
  links: MarkdownLinks;
  /** Ends the feature's listeners, reads and timers with the page. */
  signal: AbortSignal;
  /** The open work item's row, its scope and the session state the page pins; null for none. */
  row(): PageRow | null;
  scope(): ScopeView | null;
  /** The source kinds' declared logos by kind (list.tsx `sourceIcons`). */
  icons(): Readonly<Record<string, SourceIcon>>;
  state(): StateView | null;
  now(): number;
  /** Whether this is this computer's page, which can open a folder in VS Code. */
  local(): boolean;
  /** The work item opened last (tabs.ts `opened`): each new one starts with History closed. */
  opened: { item(): number | null; subscribe(listener: (item: number | null, left: number | null) => void): () => void };
  draw(): void;
  drawPane(pane: HTMLElement, tree: ComponentChild): void;
  drawDiagrams(pane: HTMLElement): void;
  /** The scroll places this tab kept (route.ts). */
  scrollPlaces(): Record<string, ScrollPlace>;
  /** Chooses the kind's tab, as a press on it does. */
  choose(kind: TabKind): void;
  /** Shows the kind's tab, asked for from a menu, and gives it the focus. */
  show(kind: TabKind): void;
  /** Runs a row menu's control once its work item shows (`forRow`). */
  forRow(key: string, run: () => void, opens: boolean): void;
  closeMenus(): void;
  /** Closes a tab by its ID, through its kind (`closeDoc`). */
  closeTab(id: string, focused: boolean): void;
  openLink(url: string, label: string): void;
  openFile(path: string): void;
  /** Shows a session of a work item in the conversation, read-only when earlier. */
  openSession(workItemId: number, sessionId: string): void;
  /** Opens the work item's folder in VS Code. */
  openFolder(): void;
}

/** The History feature as the page registers it (`PageFeature`), with its tab kind. */
export interface History extends PageFeature {
  readonly kind: TabKind;
  /** `history: true` in the work item's kept tabs while History is open for it; absent while closed. */
  readonly tabs: TabSetPart;
  /**
   * Follows whether the History tab shows, on each draw: while it does, the open work item's ticket's History is read at once, every
   * `HISTORY_REFRESH_MS` and soon after a list change, and its States dialog shows; another ticket's starts at Loading…, and the same
   * ticket's keeps what it showed until the read answers. Hidden, it reads nothing, and an answer on its way is dropped.
   */
  follow(shown: string | null): void;
  /** A stream event the page applied: a list change or a new pinned state reads an open History again soon. */
  event(type: string, before: StateView | null): void;
  /** A `hello` showed the work item `shownItem`: History a row's menu chose for it before its `hello` opens now that its kept tabs are back. */
  hello(shownItem: number | null): void;
  /** A row menu's History: the row's work item's History tab; the header's menu names the open work item, a row's in the list opens its row first. */
  openForRow(row: string): void;
  /** The header's History for a work item open without a row in the list. */
  openHere(): void;
}

export function historyFeature(inputs: HistoryInputs): History {
  /**
   * The History slice: the work item whose History tab is open on this device, opened only on request, closed by its close mark, and kept in
   * the work item's `TabSet`, so it stays open for that work item on this device until closed.
   */
  const openFor = inputs.store.own<'history', number | null>('history', null);
  /** The History the History tab shows, the open work item's ticket's, or null before it first shows. */
  let shown: HistoryOpen | null = null;
  /** Whether the History tab shows, so the feature reads the server for it. */
  let live = false;
  /** Each ticket's settings, which last while the page is open. */
  const uis = new Map<number, HistoryUi>();
  let tick: ReturnType<typeof setInterval> | null = null;
  let change: ReturnType<typeof setTimeout> | null = null;
  // Each read of the server, so an answer that a later read overtook is dropped.
  let reads = 0;
  /** The work item whose History a row's menu chose before its `hello` came, to open once its kept tabs are back. */
  let onHello: number | null = null;
  /** The button that opened the States dialog, as a selector, which takes the focus back when it closes. */
  let stateOpener: string | null = null;
  /** The History body each pane last brought back to its kept place, so it is placed once each time it shows. */
  const placed = new WeakMap<HTMLElement, HTMLElement>();

  const setFor = (workItemId: number | null): void => openFor.set(workItemId);
  /** Whether the History tab shows: open for the open work item. */
  const open = (): boolean => openFor.get() !== null && openFor.get() === inputs.scope()?.workItemId;
  /** Whether the open work item's row offers its ticket's History, which the History tab reads under the state. */
  const offered = (): boolean => (inputs.row()?.history ?? null) !== null;

  /** The head History shows before its ticket's History loads: the open work item's row and scope (`HistoryHead`). */
  const head = (): HistoryHead => {
    const row = inputs.row();
    const scope = inputs.scope();

    return {
      key: row?.history?.key ?? row?.ticket ?? '',
      title: scope?.title ?? row?.title ?? '',
      sourceKind: row?.sourceKind ?? null,
      sourceIcon: row === null ? undefined : inputs.icons()[row.sourceKind],
      playbook: row === null || row.playbook === '' ? null : row.playbook,
      status: row?.mark?.title ?? null,
      needsYou: needsYou(row),
      workItemId: scope?.workItemId ?? row?.workItemId ?? null,
      sessionId: scope?.sessionId ?? null,
    };
  };
  /** The operator changed the open History's chips, filter, groups, runs or States dialog: kept for the ticket while the page is open. */
  const setUi = (ui: HistoryUi): void => {
    if (shown !== null) {
      shown.ui = ui;
      uis.set(shown.ticketId, ui);
    }
  };

  /** Reads the shown History from the server; a failed read keeps what it shows and says why. */
  const read = async (): Promise<void> => {
    const asked = shown;

    if (asked === null || !live) {
      return;
    }

    const at = ++reads;
    const answer = await call(inputs.post, TICKET_HISTORY, { ticketId: asked.ticketId });

    if (shown !== asked || at !== reads) {
      return;
    }

    if ('value' in answer) {
      asked.view = answer.value.view;
      asked.categories = answer.value.categories;
      asked.error = null;
    } else {
      asked.error = String(answer.failed.body['error'] ?? `The server did not answer (status ${answer.failed.status}).`);
    }

    inputs.draw();
  };
  const stop = (): void => {
    live = false;
    reads++;
    clearInterval(tick ?? undefined);
    clearTimeout(change ?? undefined);
    tick = null;
    change = null;
  };

  /** History's place: its body's scroll top in the pane that shows it. */
  const keep = (places: Record<string, ScrollPlace>, w: number, pane: HTMLElement): Record<string, ScrollPlace> => {
    const body = pane.querySelector<HTMLElement>('.hist-body');

    // Only a body brought back to its place: one still loading would keep the top in place of the operator's place.
    return body === null || placed.get(pane) !== body ? places : withScroll(places, `${w} history`, { id: null, offset: 0, pinned: false, top: body.scrollTop });
  };
  const place = (pane: HTMLElement): void => {
    const body = pane.querySelector<HTMLElement>('.hist-body');
    const w = inputs.scope()?.workItemId;

    // Not while the ticket's History loads: a body too short for the place would lose it. The state alone draws at once.
    if (body === null || w == null || (offered() && shown?.view == null) || placed.get(pane) === body) {
      return;
    }

    placed.set(pane, body);

    const top = inputs.scrollPlaces()[`${w} history`]?.top;

    if (top !== undefined) {
      body.scrollTop = top;
    }
  };

  const kind: TabKind = historyKind({
    open: () => open(),
    unread: () => inputs.state()?.unread === true,
    draw: (pane) => {
      // The view's controls run on the view itself.
      inputs.drawPane(pane, cloneElement(renderHistory(offered() ? shown : null, inputs.state(), inputs.now(), head(), inputs.local()), { onClick: (event: MouseEvent) => void press(event.target as HTMLElement) }));
      inputs.drawDiagrams(pane);
      place(pane);
    },
    leave: (pane) => void placed.delete(pane),
    keep,
    openFor: (workItemId) => setFor(workItemId),
    close: () => setFor(null),
    closeTab: (focused) => inputs.closeTab(kind.id, focused),
    choose: () => inputs.choose(kind),
  });

  /** Opens the open work item's History tab, selects it and gives it the focus. */
  const openTab = (): void => {
    setFor(inputs.scope()?.workItemId ?? null);
    inputs.show(kind);
  };

  /** The States dialog shows the state `id`. */
  const showState = (id: string): void => {
    const now = shown;

    if (now?.ui.state != null) {
      setUi({ ...now.ui, state: { ...now.ui.state, id } });
      inputs.draw();
    }
  };
  /** The States dialog steps `step` states newer, or older when negative, kept at the oldest and the newest. */
  const stepState = (step: number): void => {
    const now = shown;
    const at = now?.ui.state;

    if (now?.view == null || at == null) {
      return;
    }

    const next = stateStep(historyStates(now.view, at.section, inputs.state(), head()), at.id, step);
    const focused = document.activeElement;

    if (next !== null && next !== at.id) {
      showState(next);
      // A step button that reached the end is disabled, so the focus moves to the picker.
      if (focused instanceof HTMLButtonElement && focused.disabled) {
        inputs.root.querySelector<HTMLElement>('.hist-state-pick')?.focus();
      }
    }
  };
  const closeStates = (): void => {
    const now = shown;

    if (now?.ui.state != null) {
      setUi({ ...now.ui, state: null });
      inputs.draw();
      (stateOpener === null ? null : inputs.root.querySelector<HTMLElement>(stateOpener))?.focus();
      stateOpener = null;
    }
  };

  // Each new work item opens with History closed, until asked for or its kept tabs open it; before the page's own `opened` listener puts its tabs out.
  inputs.opened.subscribe(() => setFor(null));
  inputs.signal.addEventListener('abort', stop);
  inputs.root.addEventListener(
    'input',
    (event) => {
      const field = event.target as HTMLInputElement;
      const now = shown;

      if (now !== null && field.classList?.contains('hist-filter')) {
        setUi({ ...now.ui, query: field.value });
        inputs.draw();
      } else if (now?.ui.state != null && field.classList?.contains('hist-state-pick')) {
        showState(field.value);
      }
    },
    { signal: inputs.signal },
  );
  // A section or run the operator opened or closed stays so across redraws.
  inputs.root.addEventListener(
    'toggle',
    (event) => {
      const details = event.target as HTMLDetailsElement;
      const section = details.dataset?.['section'];
      const run = details.dataset?.['run'];
      const now = shown;

      if (now === null || !(details instanceof HTMLDetailsElement) || details.closest('.history-view') === null) {
        return;
      }

      // Drawn again, so the next drawing compares against what the page shows, and Expand all opens a run the operator closed.
      if (section !== undefined && (now.ui.sections[section] ?? null) !== details.open) {
        setUi({ ...now.ui, sections: { ...now.ui.sections, [section]: details.open } });
        inputs.draw();
      } else if (run !== undefined && now.ui.runs.includes(run) !== details.open) {
        setUi({ ...now.ui, runs: details.open ? [...now.ui.runs, run] : now.ui.runs.filter((one) => one !== run) });
        inputs.draw();
      }
    },
    { capture: true, signal: inputs.signal },
  );

  /** Runs a press on a History control, in its view or its States dialog; true when it was one. */
  const press = (target: HTMLElement): boolean => {
    const button = target.closest<HTMLElement>('[data-action]');
    const now = shown;

    switch (button?.dataset['action']) {
      case 'history-chip':
        if (now !== null) {
          const category = button.dataset['category'] ?? '';
          const hidden = now.ui.hidden.includes(category) ? now.ui.hidden.filter((one) => one !== category) : [...now.ui.hidden, category];

          setUi({ ...now.ui, hidden });
          inputs.draw();
        }

        return true;
      case 'history-chips':
        if (now !== null) {
          setUi({ ...now.ui, chips: !now.ui.chips });
          inputs.draw();
        }

        return true;
      case 'history-section':
        if (now?.view != null) {
          const section = button.dataset['section'] ?? '';

          setUi({ ...now.ui, sections: { ...now.ui.sections, [section]: button.getAttribute('aria-expanded') !== 'true' } });
          inputs.draw();
        }

        return true;
      case 'history-all':
        if (now?.view != null) {
          // Expand all opens the groups and the runs; Collapse all closes them.
          setUi(
            button.dataset['all'] === 'open'
              ? expandable(now.view, now.ui, head(), inputs.state()?.id ?? null, inputs.now())
              : { ...now.ui, sections: Object.fromEntries(now.view.sections.map((section) => [section.key, false])), runs: [] },
          );
          inputs.draw();
        }

        return true;
      case 'history-state':
        if (now?.view != null) {
          const entryKey = button.closest<HTMLElement>('[data-entry]')?.dataset['entry'];

          // Closing the dialog gives the focus back to the button that opened it.
          stateOpener = entryKey === undefined ? '.hist-now [data-action="history-state"]' : `.hist-entry[data-entry=${JSON.stringify(entryKey)}] [data-action="history-state"]`;
          setUi({ ...now.ui, state: { section: button.dataset['section'] ?? '', id: button.dataset['state'] ?? '' } });
          inputs.draw();
          inputs.root.querySelector<HTMLElement>('.hist-state-pick')?.focus();
        }

        return true;
      case 'history-state-step':
        stepState(Number(button.dataset['step']));
        return true;
      case 'history-state-latest':
        stepState(Infinity);
        inputs.root.querySelector<HTMLElement>('.hist-state-pick')?.focus();
        return true;
      case 'history-state-close':
        // A press on the dialog itself is not one on its backdrop.
        if (!button.classList.contains('dialog-backdrop') || target === button) {
          closeStates();
        }

        return true;
      case 'history-open': {
        const url = tabUrl(button.dataset['url'] ?? '');

        if (url !== null) {
          inputs.openLink(url, button.dataset['label'] ?? '');
        }

        return true;
      }
      case 'history-file':
        inputs.openFile(button.dataset['path'] ?? '');
        return true;
      case 'history-folder':
        inputs.openFolder();
        return true;
      case 'history-session':
        inputs.openSession(Number(button.dataset['workItem']), button.dataset['session'] ?? '');
        return true;
      default:
        return false;
    }
  };
  /** The States dialog's keys: Escape closes it, and Left and Right step older and newer except in its picker. */
  const statesKey = (event: KeyboardEvent): void => {
    if (shown?.ui.state == null || inputs.root.querySelector('.hist-state-dialog') === null || event.defaultPrevented) {
      return;
    }

    if (event.key === 'Escape') {
      closeStates();
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !(event.target instanceof HTMLSelectElement) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      stepState(event.key === 'ArrowLeft' ? -1 : 1);
      event.preventDefault();
    }
  };

  inputs.statesHost.addEventListener('click', (event) => void press(event.target as HTMLElement), { signal: inputs.signal });
  inputs.statesHost.addEventListener('keydown', statesKey, { signal: inputs.signal });

  return {
    kind,
    tabs: {
      valid: (set) => set['history'] === undefined || typeof set['history'] === 'boolean',
      keep: () => (kind.shows() ? { history: true } : {}),
      restore: (set, workItemId) => setFor(set['history'] === true ? workItemId : null),
    },
    follow: (shownTab) => {
      const shows = shownTab === kind.id;
      const ticket = shows ? (inputs.row()?.history ?? null) : null;

      if (ticket === null) {
        if (live) {
          stop();
        }
      } else {
        if (shown?.ticketId !== ticket.ticketId) {
          shown = { ticketId: ticket.ticketId, key: ticket.key, view: null, categories: [], error: null, ui: uis.get(ticket.ticketId) ?? { ...EMPTY_HISTORY_UI } };
          reads++;
          live = false;
        }

        if (!live) {
          live = true;
          tick ??= setInterval(() => void read(), HISTORY_REFRESH_MS);
          void read();
        }
      }

      const dialog = shows && offered() ? renderStatesDialog(shown, inputs.state(), inputs.now(), head()) : null;

      mount(inputs.statesHost, dialog === null ? null : h(MarkdownLinksContext.Provider, { value: inputs.links }, dialog));
    },
    event: (type, before) => {
      // A new pinned state moves the one before it into the timeline, which the next read brings.
      if ((type === 'list' || (type === 'state' && inputs.state()?.id !== before?.id)) && live && change === null) {
        change = setTimeout(() => {
          change = null;
          void read();
        }, HISTORY_CHANGE_MS);
      }
    },
    hello: (shownItem) => {
      if (onHello === null) {
        return;
      }

      const asked = onHello;

      onHello = null;

      if (asked === shownItem) {
        queueMicrotask(() => inputs.scope()?.workItemId === asked && openTab());
      }
    },
    openForRow: (row) =>
      inputs.forRow(
        row,
        () => {
          inputs.closeMenus();
          const w = inputs.scope()?.workItemId;

          // A row's menu runs this once its work item's scope comes; its `hello` then puts its kept tabs back, so History opens after that.
          if (w != null && w !== inputs.opened.item()) {
            onHello = w;
            inputs.draw();
          } else {
            openTab();
          }
        },
        true,
      ),
    openHere: () => {
      inputs.closeMenus();
      openTab();
    },
  };
}
