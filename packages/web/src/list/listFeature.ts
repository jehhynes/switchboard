// The list (architecture.md § Web page): its header, groups and rows, the list's focus and Tab stop, each row's menu, its controls and their
// forms, the drag that reorders Ready for review, the drawer it is outside the phone's layout, and a pool ticket's view, which shows in the
// work item's place. The page composes it from the inputs below and reaches it through its hooks (`PageFeature`) and what it returns.
import type { PageAction, PageRow } from '@switchboard/protocol';
import type { Route as Declared } from '@switchboard/core/route';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_MOVE, ROW_OPEN } from '@switchboard/core/rowRoutes';
import type { RowControl } from '@switchboard/core/rowRoutes';
import type { VNode } from 'preact';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import { menuRows, renderPoolHead } from '../conversation/header.js';
import { renderDialog } from '../dialogs/dialog.js';
import { formDialog, formReady, formSent, hasMainText } from '../dialogs/dialogModel.js';
import { device } from '../shell/deviceStorage.js';
import type { PageFeature } from '../shell/feature.js';
import { mount } from '../shell/island.js';
import { isPhone } from '../shell/layout.js';
import { rowLink, selectedRow, tabUrl } from '../shell/pageState.js';
import type { PageState } from '../shell/pageState.js';
import type { PageUiState } from '../shell/pageUiState.js';
import { barFrame } from '../shell/shell.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Pool } from '../tabs/linksFeature.js';
import { renderPoolTabs } from '../tabs/strip.js';
import type { TabFit } from '../tabs/tabs.js';
import type { Readable } from '../shell/store.js';
import { listDrawer } from './drawer.js';
import { renderList, renderListPane, sourceIcons } from './list.js';
import type { ListHeader } from './listHeader.js';
import { bandOpen, GROUPS_KEY, rowKey } from './listState.js';
import { rowDrag } from './reorder.js';
import type { DragView } from './reorder.js';
import type { RowControlSlice } from './rowControl.js';

/** What the list reads and runs of the page. */
export interface ListInputs {
  /** The page's root, the list's host, the list's column and its sliver and backdrop, the conversation's head and pane, and the dialogs' hosts. */
  root: HTMLElement;
  list: HTMLElement;
  side: HTMLElement;
  sliver: HTMLElement;
  backdrop: HTMLElement;
  head: HTMLElement;
  panel: HTMLElement;
  dialogHost: HTMLElement;
  listDialog: HTMLElement;
  /** The list's header (listHeader.tsx): its sources, search, New session and More actions. */
  header: ListHeader;
  /** The pool ticket shown in the work item's place, which the link tabs own (linksFeature.ts). */
  pool: Pool;
  view: PageUiState;
  page(): PageState;
  selection: SelectionSlice;
  rowControl: RowControlSlice;
  /** Ends the list's listeners with the page. */
  signal: AbortSignal;
  now(): number;
  /** The work item the page shows or opens; null for none. */
  wanted(): number | null;
  /** Whether this is this computer's page, and whether it runs as the installed app. */
  local(): boolean;
  standalone(): boolean;
  settingsOpen(): boolean;
  /** Calls a declared route (call.ts) with the page key. */
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  newOp(): string;
  /** Shows what an action reports in the toast, or clears it. */
  showError(text: string | null): void;
  /** Opens a work item, `behind` a phone's list or a drawer for a control that acts in place. */
  select(workItemId: number, sessionId?: string | null, behind?: boolean): Promise<void>;
  /** Opens a row's web link: in its link tab, else the extension's tab group, else `otherwise` (`Links.openRowLink`). */
  openRowLink(key: string, row: PageRow, url: string, otherwise: () => void): void;
  openNewTab(url: string): void;
  /** Opens a report file of the open work item's. */
  openFile(path: string): void;
  /** Syncs the page's layers once the list's dialogs are drawn. */
  layered(): void;
  draw(): void;
  /** Draws before the next repaint. */
  drawSoon(): void;
}

/** The list as the page registers it (`PageFeature`), with what the page runs of it. */
export function listFeature(inputs: ListInputs) {
  const { root, list, head, panel, dialogHost, header, pool, view, page, selection, rowControl, signal, now, wanted, callRoute, newOp, showError, select, openRowLink, openFile, layered, draw, settingsOpen } = inputs;
  const drawer = listDrawer({ root, drawer: inputs.side, sliver: inputs.sliver, backdrop: inputs.backdrop, list, head, listDialog: inputs.listDialog, dialogHost, view, wanted, draw, signal });
  const localPage = inputs.local;
  const standalone = inputs.standalone;
  const openNewTab = inputs.openNewTab;
  /** A drag of a Ready for review row under way (reorder.ts), which the list draws. */
  let dragView: DragView | null = null;
  let listFocus: string | null = null;
  let rowMenuPoint: { x: number; y: number } | undefined;
  const listRowElement = (key: string): HTMLElement | undefined => [...list.querySelectorAll<HTMLElement>('.row')].find((one) => one.dataset['row'] === key);
  /** Pills clipped onto line 2's hidden wrap are not keyboard stops, nor are pills outside the list's Tab stop row (setListTabStop). */
  const fitListLinks = (): void => {
    for (const links of list.querySelectorAll<HTMLElement>('.row-links')) {
      const box = links.getBoundingClientRect();
      if (box.height === 0) continue;
      const stop = links.closest<HTMLElement>('.row')?.tabIndex === 0;
      for (const pill of links.querySelectorAll<HTMLElement>('.pill[data-action="open-link"]')) {
        const rect = pill.getBoundingClientRect();
        const index = stop && rect.top >= box.top - 0.5 && rect.bottom <= box.bottom + 0.5 && rect.left >= box.left - 0.5 && rect.right <= box.right + 0.5 ? 0 : -1;
        if (pill.tabIndex !== index) pill.tabIndex = index;
        if (pill.tabIndex === -1 && document.activeElement === pill) pill.closest<HTMLElement>('.row')?.focus({ preventScroll: true });
      }
    }
  };
  /** The list's one Tab stop, by `row:<key>`, `group:<key>` or `band:<key>`: the row or heading the focus was last on in the list. */
  let listStop: string | null = null;
  const stopId = (one: Element): string => (one.matches('.row') ? `row:${(one as HTMLElement).dataset['row']}` : one.matches('.group-head') ? `group:${(one as HTMLElement).dataset['group']}` : `band:${(one as HTMLElement).dataset['band']}`);
  /**
   * Makes one row or heading the list's Tab stop, so Tab passes the list in one press plus that row's pills (architecture.md § Web page,
   * Keyboard): the one the focus was last on, else the selected row, else the first. Moves no focus.
   */
  const setListTabStop = (): void => {
    const stops = [...list.querySelectorAll<HTMLElement>('.row, .group-head, .band-head')];
    const stop = stops.find((one) => stopId(one) === listStop) ?? stops.find((one) => one.matches('.row.selected')) ?? stops[0];
    // Set only where it changes, so a redraw that changes nothing writes nothing.
    const set = (one: HTMLElement, index: number): void => { if (one.tabIndex !== index) one.tabIndex = index; };
    for (const one of stops) set(one, one === stop ? 0 : -1);
    for (const pill of list.querySelectorAll<HTMLElement>('.pill[data-action="open-link"], .row-head .questions')) set(pill, pill.closest('.row') === stop ? 0 : -1);
    fitListLinks();
  };
  window.addEventListener('resize', fitListLinks, { signal });
  // A web font that loads after a draw changes which pills fit, as icons or whole.
  document.fonts?.addEventListener('loadingdone', fitListLinks, { signal });
  const listResized = typeof ResizeObserver === 'function' ? new ResizeObserver(fitListLinks) : null;
  listResized?.observe(list);
  signal.addEventListener('abort', () => listResized?.disconnect());
  /** The row whose menu is open, while the list still has that row. */
  const rowMenu = (): { row: string; rows: VNode[]; point?: { x: number; y: number } } | null => {
    const row = view.rowMenu === null ? undefined : page().groups.flatMap((group) => group.rows).find((one) => rowKey(one) === view.rowMenu);

    return row === undefined ? null : { row: rowKey(row), rows: menuRows(row, view), ...(rowMenuPoint === undefined ? {} : { point: rowMenuPoint }) };
  };
  /** Keeps a group's open or closed choice for the next load; a page whose storage refuses keeps it until it reloads. */
  const keepGroup = (group: string, open: boolean): void => {
    const read = device.readJson(GROUPS_KEY);
    const kept = read !== null && typeof read === 'object' && !Array.isArray(read) ? (read as Record<string, boolean>) : {};

    // Storage full or refused: the choice lasts this load.
    device.writeJson(GROUPS_KEY, { ...kept, [group]: open });
  };
  /**
   * Places a row's open menu at its row in the viewport: where the right click was, kept as its offset from the row, or under the row's start;
   * its row's place is read again on each draw and scroll, so the menu stays with it. Kept inside the viewport.
   */
  const placeRowMenus = (): void => {
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;

    for (const anchor of list.querySelectorAll<HTMLElement>('.row-menu-anchor')) {
      const box = anchor.parentElement!.getBoundingClientRect();
      const x = box.left + (anchor.dataset['x'] === undefined ? 8 : Number(anchor.dataset['x']));
      const y = box.top + (anchor.dataset['y'] === undefined ? box.height - 4 : Number(anchor.dataset['y']));

      anchor.style.left = `${Math.round(width === 0 ? x : Math.min(Math.max(0, x), width))}px`;
      anchor.style.top = `${Math.round(height === 0 ? y : Math.min(Math.max(0, y), height))}px`;
    }
  };
  /**
   * Scope-bound menu controls select their row only when chosen, and wait for the server's matching scope before running, since the server runs a work
   * item's controls only on the page's selected one. `opens` for a control that shows the work item (History, Open report, a link in its Browser
   * tab); any other acts in place, selecting the row behind a phone's list or a drawer, which stay shown.
   */
  const forRow = (key: string, run: () => void, opens = false): void => {
    const row = rowByKey(key);
    if (row === null) return;
    if (row.workItemId === null || (row.workItemId === page().scope?.workItemId && (wanted() === null || wanted() === row.workItemId))) {
      // The shown work item behind a phone's list comes forward for a control that shows it, which runs once select has drawn it, after any
      // card comment it sends first, unless another choice came meanwhile.
      if (opens && row.workItemId !== null && isPhone() && view.list) {
        const id = row.workItemId;
        // select() takes the next token at once; a later select takes another.
        const token = selection.choice() + 1;

        void select(id).then(() => {
          if (selection.latest(token) && wanted() === id && page().scope?.workItemId === id) run();
        });
        return;
      }
      run();
      return;
    }
    rowControl.wait(key, run);
    void select(row.workItemId, null, !opens);
  };
  const openRowMenu = (key: string, point?: { x: number; y: number }): void => {
    const row = rowByKey(key);
    if (row === null || menuRows(row, view).length === 0) return;
    listFocus = key;
    closeMenus();
    view.picker = false;
    view.rowMenu = key;
    rowMenuPoint = point;
    draw();
    // The menu itself takes the focus, with no row chosen, so Enter alone runs nothing; Down or Up chooses the first or last row.
    list.querySelector<HTMLElement>('.row-menu')?.focus();
  };
  list.addEventListener('contextmenu', (event) => {
    const target = event.target as HTMLElement;
    const entry = target.closest<HTMLElement>('.list-row');
    if (entry === null) return;
    event.preventDefault();
    if (target.closest('.row-menu') !== null) return;
    const row = entry.querySelector<HTMLElement>('.row')!;
    // Windows can follow the Menu key's keydown with contextmenu after focus has moved into the menu.
    if (view.rowMenu === row.dataset['row'] && event.button !== 2) return;
    const box = row.parentElement!.getBoundingClientRect();
    openRowMenu(row.dataset['row']!, { x: event.clientX - box.left, y: event.clientY - box.top });
  }, { signal });
  list.addEventListener('focusin', (event) => {
    const target = event.target as HTMLElement;
    const stop = target.closest('.row, .group-head, .band-head');
    if (stop !== null && stopId(stop) !== listStop) {
      listStop = stopId(stop);
      setListTabStop();
    }
    if (!target.matches('.row') || listFocus === target.dataset['row']) return;
    // The focus is not the selection: only the open work item's row is drawn selected (list.tsx), so a focus needs no redraw.
    listFocus = target.dataset['row']!;
    target.scrollIntoView?.({ block: 'nearest' });
  }, { signal });
  list.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || view.rowMenu !== null) return;
    const target = event.target as HTMLElement;
    if (target.matches('.pill[data-action="open-link"], .row-head .questions') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      target.click();
      return;
    }
    if (!target.matches('.row, .group-head, .band-head')) return;
    const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
    if (target.matches('.row') && ((plain && event.key === 'ContextMenu') || (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'F10'))) {
      event.preventDefault();
      openRowMenu(target.dataset['row']!);
    } else if (plain && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      const stops = [...list.querySelectorAll<HTMLElement>('.row, .group-head, .band-head')];
      const next = stops[stops.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next === undefined) return;
      if (next.matches('.row')) listFocus = next.dataset['row']!;
      next.focus({ preventScroll: true });
      next.scrollIntoView?.({ block: 'nearest' });
    } else if (plain && target.matches('.row') && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      target.click();
    }
  }, { signal });
  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && rowControl.take() !== null) {
      event.preventDefault();
      return;
    }
    if (event.key !== 'F8' || event.ctrlKey || event.metaKey || event.altKey || !page().connected || view.dialog !== null || settingsOpen() || root.querySelector('.dialog-backdrop') !== null) return;
    event.preventDefault();
    const rows = page().groups.flatMap((group) => group.rows.map((row) => ({ group, row })));
    const workItemId = page().scope?.workItemId;
    const selected = listFocus ?? (workItemId == null ? null : `item:${workItemId}`);
    const at = rows.findIndex(({ row }) => rowKey(row) === selected);
    const start = at < 0 ? (event.shiftKey ? rows.length : -1) : at;
    for (let step = 1; step <= rows.length; step++) {
      const entry = rows[((start + (event.shiftKey ? -step : step)) % rows.length + rows.length) % rows.length]!;
      // A stripe is the server's operator-turn signal.
      if (!['blocked', 'review'].includes(entry.group.key) || entry.row.stripe === null || entry.row.workItemId === null) continue;
      closeMenus();
      listFocus = rowKey(entry.row);
      const hidden = !header.list(page().groups).groups.some((group) => group.rows.some((row) => rowKey(row) === listFocus));
      if (hidden) header.clearSearch();
      view.collapsed.delete(entry.group.key);
      keepGroup(entry.group.key, true);
      if (entry.row.band !== null) view.bands.set(`${entry.group.key}:${entry.row.band}`, true);
      void select(entry.row.workItemId);
      draw();
      const target = listRowElement(listFocus);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: 'nearest' });
      break;
    }
  }, { signal });
  /** The list's row with this key, `item:<id>` or a pool ticket's `ticket:<id>`, or null. */
  const rowByKey = (key: string): PageRow | null => page().groups.flatMap((group) => group.rows).find((one) => rowKey(one) === key) ?? null;
  /** The server's request fields that name a row: a work item's ID, or a pool ticket's. */
  const rowTarget = (row: PageRow): { workItemId: number } | { ticketId: number } => (row.workItemId !== null ? { workItemId: row.workItemId } : { ticketId: row.ticketId ?? -1 });
  /** Opens a row's link in this computer's default browser, or shows why not. */
  const openOnComputer = (row: PageRow, url: string): void =>
    void callRoute(ROW_OPEN, { opId: newOp(), url, ...rowTarget(row) }).then((answer) => 'value' in answer || showError(String(answer.failed.body['error'] ?? `The link did not open (status ${answer.failed.status}).`)));
  /** Places a dragged Ready for review row after `after`, or first (PRD R73); the server's list then shows the new order, or the list why not. */
  const moveRow = async (workItemId: number, after: number | null): Promise<void> => {
    const answer = await callRoute(ROW_MOVE, { opId: newOp(), workItemId, after });

    if ('failed' in answer) {
      showError(String(answer.failed.body['error'] ?? `The work item was not moved (status ${answer.failed.status}).`));
    }
  };
  // Alt+Up and Alt+Down move the selected Ready for review row (PRD R73), with its Move up and Move down; not while typing.
  document.addEventListener(
    'keydown',
    (event) => {
      const up = event.key === 'ArrowUp';
      const typing = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .console') !== null;

      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(up || event.key === 'ArrowDown') || typing || view.acting) {
        return;
      }

      const selected = page().scope?.workItemId ?? null;
      const row = page().groups.find((group) => group.key === 'review')?.rows.find((one) => one.workItemId !== null && one.workItemId === selected);
      const action = row?.actions.find((one) => one.id === (up ? 'move-up' : 'move-down'));

      if (row !== undefined && action !== undefined) {
        event.preventDefault();
        void runAction(rowKey(row), action, {});
      }
    },
    { signal },
  );
  /** Closes the header's actions menu and the list's row menu. */
  const closeMenus = (): void => {
    view.actions = false;
    view.tabMenu = false;
    view.rowMenu = null;
    view.linkMenu = false;
  };
  /**
   * Opens a web link in its work item's embedded tab when enabled. Modified clicks use the default browser locally or an outside tab remotely.
   * Without embedding, ordinary clicks use the extension's tab group, then the installed app's default browser or a new tab.
   */
  const openLink = (key: string, which: string, external = false): void => {
    const row = rowByKey(key);
    const url = row === null ? null : rowLink(row, which);
    const target = url === null ? null : tabUrl(url);

    if (view.actions || view.rowMenu !== null) {
      closeMenus();
      draw();
    }

    if (row === null || url === null || target === null) {
      return;
    }

    if (external) {
      if (localPage()) {
        openOnComputer(row, url);
      } else openNewTab(target);
      return;
    }
    openRowLink(key, row, target, () => {
      if (standalone() && localPage()) {
        openOnComputer(row, url);
        return;
      }

      openNewTab(target);
    });
  };
  /**
   * A control of a row's menu, the header's for the open work item or a pool ticket's in the list: one with a form opens it, any other runs at
   * once.
   */
  const chooseAction = (key: string, id: string): void => {
    const row = rowByKey(key);
    const action = row?.actions.find((one) => one.id === id);

    closeMenus();

    // A work item's controls run only on the open one, as the server checks.
    if (row === null || action === undefined || view.acting || (row.workItemId !== null && row.workItemId !== selectedRow(page())?.workItemId)) {
      draw();
      return;
    }

    if (action.form === null) {
      void runAction(key, action, {});
      draw();
      return;
    }

    view.dialog = formDialog(key, action, action.form, now());
    draw();

    // A form starts in its main text box; a confirmation starts on Cancel, so Enter cancels it.
    if (hasMainText(action.form)) {
      dialogHost.querySelector<HTMLTextAreaElement>('.dialog-input')?.focus();
    } else if (action.form.fields.length === 0) {
      dialogHost.querySelector<HTMLElement>('.dialog-foot [data-action="dialog-cancel"]')?.focus();
    }
  };
  /** A row's VS Code control on the selected work item: the server opens its window in VS Code, or says why not. */
  const runCommand = async (): Promise<void> => {
    const row = selectedRow(page());

    closeMenus();

    // The selected row is always a work item's.
    if (row === null || row.workItemId === null || view.acting) {
      draw();
      return;
    }

    view.acting = true;
    draw();

    const answer = await callRoute(ROW_COMMAND, { scopeGen: page().scope?.scopeGen ?? -1, opId: newOp(), workItemId: row.workItemId });

    view.acting = false;
    showError('value' in answer ? null : String(answer.failed.body['error'] ?? `Open in VS Code did not work (status ${answer.failed.status}).`));
    draw();
  };
  /**
   * Runs a row's control, named by its ID: `row-action` on the selected work item, or `pool-action` on a pool ticket; the server checks again that
   * its row still offers it.
   */
  const runAction = async (key: string, { id, label }: PageAction, extra: RowControl): Promise<void> => {
    const row = rowByKey(key);

    view.acting = true;
    draw();

    const answer =
      row === null
        ? { failed: { status: 409, body: { error: 'This work item is no longer in the list.' } } }
        : row.workItemId !== null
          ? await callRoute(ROW_ACTION, { scopeGen: page().scope?.scopeGen ?? -1, opId: newOp(), workItemId: row.workItemId, id, ...extra })
          : await callRoute(POOL_ACTION, { opId: newOp(), ticketId: row.ticketId ?? -1, id, ...extra });

    view.acting = false;
    view.dialog = null;
    showError('failed' in answer ? String(answer.failed.body['error'] ?? `${label.replace(/…$/, '')} did not work (status ${answer.failed.status}).`) : null);
    draw();
  };
  const dialogGo = async (): Promise<void> => {
    const dialog = view.dialog;

    if (dialog === null || view.acting) {
      return;
    }

    const sent = formReady(dialog) ? formSent(dialog) : null;

    // A form not given yet goes back to its text; a missing or early date, to its box.
    if (sent === null) {
      dialogHost.querySelector<HTMLElement>(formReady(dialog) ? '.dialog-date' : '.dialog-input')?.focus();
      return;
    }

    await runAction(dialog.row, dialog.action, sent);
  };
  // A form keeps what the operator entered in the view, so a redraw while it is open changes nothing of it, and enables its button without a
  // redraw under the caret.
  const keepDialog = (event: Event): void => {
    const field = event.target as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
    const dialog = view.dialog;
    const index = Number(field.dataset['field'] ?? NaN);

    if (dialog === null || !(index in dialog.values)) {
      return;
    }

    if (field.type === 'date') {
      dialog.day = field.value;
      // Picking a date chooses On.
      dialog.values[index] = field.value === '' ? dialog.values[index]! : 'date';
      draw();
    } else {
      dialog.values[index] = field.value;
    }

    const go = dialogHost.querySelector<HTMLButtonElement>('[data-action="dialog-go"]');

    if (go !== null) {
      go.disabled = view.acting || !formReady(dialog);
    }
  };

  dialogHost.addEventListener('input', keepDialog);
  dialogHost.addEventListener('change', keepDialog);
  // A drag of a Ready for review row moves it (PRD R73); its drop line redraws before the next repaint.
  const reorder = rowDrag(list, {
    changed: (drag) => {
      dragView = drag;
      inputs.drawSoon();
    },
    drop: (workItemId, after) => void moveRow(workItemId, after),
    signal,
  });
  // A row's menu closes on a press outside it and its row; the row's own click closes or toggles it.
  document.addEventListener('pointerdown', (event) => {
    if (view.rowMenu !== null && !(event.target instanceof Element && event.target.closest('.list-row')?.querySelector<HTMLElement>('.row')?.dataset['row'] === view.rowMenu)) {
      view.rowMenu = null;
      view.linkMenu = false;
      draw();
    }
  }, { signal });
  /** The row the list draws selected: the pool ticket shown, else the work item opening or open. */
  const listSelected = (): number | string | null => (pool.row() !== null ? pool.shown() : (selection.pending() ?? page().scope?.workItemId ?? null));

  const feature = {
    // Pills that a draw left clipped onto line 2's hidden wrap stop being keyboard stops.
    pageDrawn: fitListLinks,
    click: (target: HTMLElement, event: MouseEvent): boolean => {
      const button = target.closest<HTMLElement>('[data-action]');

      switch (button?.dataset['action']) {
        case 'drawer':
          if (view.drawer === null) {
            drawer.open('open');
          } else {
            drawer.close();
          }

          return true;
        case 'group': {
          const group = button.dataset['group']!;

          if (!view.collapsed.delete(group)) {
            view.collapsed.add(group);
          }

          keepGroup(group, !view.collapsed.has(group));
          draw();
          return true;
        }
        case 'band': {
          const band = button.dataset['band']!;

          view.bands.set(band, !bandOpen(band, view.bands));
          draw();
          return true;
        }
        case 'row-action':
          forRow(button.dataset['row'] ?? '', () => chooseAction(button.dataset['row'] ?? '', button.dataset['id'] ?? ''));
          return true;
        case 'row-command':
          forRow(button.dataset['row'] ?? '', () => void runCommand());
          return true;
        case 'open-link':
          event.preventDefault();
          openLink(button.dataset['row'] ?? '', button.dataset['link'] ?? '', event.ctrlKey || event.metaKey);
          return true;
        case 'row-report':
          forRow(button.dataset['row'] ?? '', () => {
            closeMenus();
            openFile(button.dataset['file'] ?? '');
          }, true);
          return true;
        case 'row-menu':
        case 'pool-menu': {
          const key = button.dataset['row'] ?? '';

          // Where the page embeds links, the click shows the ticket (`pool.show`), and the row's menu opens with a right-click or the keyboard.
          if (rowByKey(key) !== null && pool.show(key)) {
            return true;
          }

          // The menu is fixed to the viewport and flips up where the row has no room under it (`fitMenus`), so the list does not scroll for it.
          if (view.rowMenu === key) { closeMenus(); draw(); } else { openRowMenu(key); }
          return true;
        }
        case 'link-menu':
          view.linkMenu = !view.linkMenu;
          draw();
          return true;
        case 'dialog-cancel':
          // A press on the dialog itself is not one on its backdrop.
          if (!button.classList.contains('dialog-backdrop') || target === button) {
            view.dialog = null;
            draw();
          }

          return true;
        case 'dialog-go':
          void dialogGo();
          return true;
        default:
          return false;
      }
    },
  } satisfies PageFeature;

  return {
    ...feature,
    drawer,
    /** Draws the list's header, its rows and the row control's form, keeping the focus where it was in the list. */
    draw: (): void => {
      drawer.draw();
      header.draw(page().header, page().groups);
      // A search shows only the rows that match, in every group, open (PRD R63).
      const listed = header.list(page().groups);
      mount(dialogHost, renderDialog(view.dialog, view.acting));

      layered();
      const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement : null;
      const focusedRow = focused?.closest<HTMLElement>('.list-row')?.querySelector<HTMLElement>('.row')?.dataset['row'];
      const focusLink = focused?.matches('.pill') ? focused.dataset['link'] : undefined;
      if (listFocus !== null && !page().groups.some((group) => group.rows.some((row) => rowKey(row) === listFocus))) listFocus = null;
      mount(list, renderListPane(renderList(listed.groups, listSelected(), view.collapsed, listed.filtering, rowMenu(), view.bands, true, dragView, sourceIcons(page().header)), header.end(listed.groups)));
      // The rows may have moved under a still pointer.
      reorder.refresh();
      if (focusedRow !== undefined && document.activeElement !== focused) {
        const group = page().groups.find((one) => one.rows.some((row) => rowKey(row) === focusedRow));
        const row = listRowElement(focusedRow);
        const heading = group === undefined ? null : [...list.querySelectorAll<HTMLElement>('.group-head')].find((one) => one.dataset['group'] === group.key);
        let target = row ?? heading;
        if (group !== undefined && view.collapsed.has(group.key) && !listed.filtering) target = heading;
        else if (focusLink !== undefined) target = row?.querySelector<HTMLElement>(`[data-link="${focusLink}"]`) ?? row;
        target?.focus({ preventScroll: true });
        target?.scrollIntoView?.({ block: 'nearest' });
      }
      setListTabStop();
    },
    placeRowMenus,
    rowByKey,
    forRow,
    closeMenus,
    runCommand,
    dialogGo,
    /** The list's focus moves to a row, without drawing. */
    focusRow: (key: string | null): void => {
      listFocus = key;
    },
    /** Whether a control waiting for its work item waits for the row the list's focus is on. */
    waitsForFocus: (): boolean => rowControl.waitsFor(listFocus),
    /** Closes the open row menu, giving the focus back to its row; false with none open. */
    closeRowMenu: (): boolean => {
      const opener = view.rowMenu;

      if (opener === null) {
        return false;
      }

      view.rowMenu = null;
      view.linkMenu = false;
      draw();
      listRowElement(opener)?.focus();
      return true;
    },
    /** A pool ticket shown in the work item's place (PRD R125). */
    poolView: {
      /** Its row key, before the checks `row` makes; null with none. */
      shown: (): string | null => pool.shown(),
      row: (): PageRow | null => pool.row(),
      /** A work item, one of its sessions or a tab was chosen: the work item shows again. */
      end: (): void => pool.end(),
      /** Draws its head, with its link tabs alone, and its Browser pane. */
      draw: (row: PageRow, fit: TabFit | Readable<TabFit>): void => {
        mount(head, [barFrame(renderPoolHead(row, view)), renderPoolTabs({ fit, menu: view.tabMenu, kinds: [pool.strip] })]);
        pool.draw(panel, row);
      },
    },
  };
}

export type List = ReturnType<typeof listFeature>;
