import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { DEVICE_REVOKE, DEVICES, PAIR } from '@volant/shared/routes/deviceRoutes';
import { clone, type Json, type JsonObject, SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE, type SettingsSaved } from '@volant/shared/routes/settingsRoutes';
import type { VNode } from 'preact';
import { call, type Called } from '../connection/call.js';
import { mount } from '../shell/island.js';
import type { Layers } from '../shell/layers.js';
import { isPhone } from '../shell/layout.js';
import type { Store } from '../shell/store.js';
import { type Field, getAt, isObject, readField, setAt } from './fields.js';
import { NO_BACKGROUND } from './pages/background.js';
import { copyAddress, NO_REMOTE } from './pages/devices.js';
import { applyPlaybookField, setPlaybook, withPlaybook } from './pages/playbooks.js';
import { SESSIONS_PAGE } from './pages/sessions.js';
import { COMMON_SOURCE_KEYS, sourceKind } from './pages/sources.js';
import { createEntry, EditorState, nav, typeNewName } from './settingsModel.js';
import { type NamePart, navEntry, navPathTo, pageOf, type PageButton, pageSections } from './settingsPage.js';
import { type Handlers, navOpen, renderSettings, renderSettingsAsk, renderSettingsMainBody, renderSettingsMainHead, renderSettingsSideHead, renderSettingsSideNav, type View } from './settingsView.js';

export type Answer = { status: number; body: Record<string, unknown> };

export interface SettingsSliceState {
  readonly open: boolean;
  readonly drill: 'nav' | 'page';
  readonly depth: number;
  readonly rev: number;
}

export interface SettingsDeps {
  /** Posts a page command with the page key, as the page's other commands do, giving up after `timeout` when given. */
  post(name: string, body: Record<string, unknown>, options?: { timeout: number }): Promise<Answer>;
  /** Called once Settings opens, so the page can close the drawer or Task Manager. */
  opened?(): void;
  /** Called once Settings closes without a pending navigation, so the page can take the focus back. */
  closed?(): void;
  /** Focuses the element `find` gives once the page has drawn a change (pane mode). */
  focusAfterDraw?(find: () => HTMLElement | null): void;
  /** Root element for Settings DOM queries and keyboard shortcuts in pane mode; defaults to `host`. */
  root?: HTMLElement;
  /** Whether the page is this computer's (shows Devices and Advanced when true); defaults to true. */
  local?(): boolean;
  /** Each colour scheme's background image: its version, null with none, and its upload and removal, each giving why it failed, or null. */
  background?: {
    image(scheme: BackgroundScheme): string | null;
    set(scheme: BackgroundScheme, file: File): Promise<string | null>;
    remove(scheme: BackgroundScheme): Promise<string | null>;
  };
  /** Ends the window listeners with the page. */
  signal: AbortSignal;
}

/** The draft is checked this long after the last edit. */
export const CHECK_DELAY_MS = 250;

export interface Settings {
  /** Opens Settings and reads settings.json, showing `page` once read when given. */
  open(page?: string): void;
  /** Closes Settings, asking first over unsaved changes; runs `afterClose` once closed when given. True if closed immediately. */
  requestClose(afterClose?: () => void): boolean;
  isOpen(): boolean;
  /** Whether Settings has unsaved changes or a save in flight. */
  dirty(): boolean;
  /** On a phone, whether Settings shows the navigation list or a drilled-in page. */
  drill(): 'nav' | 'page';
  /** Whether phone Back can drill up inside Settings before closing it. */
  canBack(): boolean;
  /** Drills up one level inside Settings on a phone. */
  back(): void;
  /** Subscribes to Settings open/drill/revision changes (pane mode). */
  subscribe(listener: (next: SettingsSliceState, before: SettingsSliceState) => void): () => void;
  /** The editor's state, for tests; null before the first read answers. */
  state(): EditorState | null;
  /** Reads settings.json again, as when the page comes back into view. */
  reload(): Promise<void>;
  /** Sidebar header for pane mode. */
  SideHead(): VNode;
  /** Sidebar navigation for pane mode. */
  SideNav(): VNode;
  /** Main pane header for pane mode. */
  MainHead(): VNode;
  /** Main pane content and Save/Discard bar for pane mode. */
  MainBody(): VNode;
}

const CLOSED_SLICE: SettingsSliceState = { open: false, drill: 'nav', depth: 0, rev: 0 };

/**
 * Settings drawn into `host` (standalone) or into the page's panes (when `store` is given, with confirmation modals in `host`).
 * `layers` syncs inert state when a modal dialog opens or closes.
 */
export function settings(host: HTMLElement, deps: SettingsDeps, layers?: Pick<Layers, 'sync'>, store?: Store): Settings {
  const paneMode = store !== undefined;
  const isLocal = (): boolean => deps.local?.() ?? true;
  const slice = store?.own<'settings', SettingsSliceState>('settings', CLOSED_SLICE);
  const queryRoot = deps.root ?? host;
  let rev = 0;
  const view: View = { open: false, drill: 'nav', navPath: [], expanded: new Set(), collapsed: new Set(), error: null, opened: new Set(), erred: new Set(), typing: new Map(), ask: null, remote: NO_REMOTE(), background: NO_BACKGROUND() };
  let state: EditorState | null = null;
  let loads = 0;
  let seq = 0;
  let edits = 0;
  let checkedEdits = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<boolean> | null = null;
  // Whether the server's settings-reloaded event came while a save ran.
  let reloadDue = false;
  // Whether Devices listed the devices since Settings opened, and each devices request, so an answer a close overtook is dropped.
  let devicesAsked = false;
  let remoteSeq = 0;
  // The page Settings shows once its first read answers, as Pair a device… in More actions asks for Devices.
  let startPage: string | null = null;
  // Navigation to run once Settings closes (after clean close, Discard, or Save from the unsaved-changes dialog).
  let pendingAfterClose: (() => void) | null = null;

  /** Moves focus to the element `find` returns: after the next page draw in pane mode, or synchronously in standalone mode. */
  const focusLater = (find: () => HTMLElement | null): void => {
    if (paneMode && deps.focusAfterDraw !== undefined) {
      deps.focusAfterDraw(find);
    } else {
      find()?.focus();
    }
  };

  /**
   * Devices' paired devices: lists them, with `pair` a new pairing link first, or with `revoke` after
   * signing one out, through the page's device commands, which the server refuses from a paired device.
   */
  const devices = async (action: { pair?: true; revoke?: string } = {}): Promise<void> => {
    const remote = view.remote;

    if (remote.busy && action.pair === undefined && action.revoke === undefined) {
      return;
    }

    const mine = ++remoteSeq;

    remote.busy = true;
    remote.error = null;
    draw();

    const [first, listed] = await (async () => {
      if (action.revoke !== undefined) {
        const answer = await call(deps.post, DEVICE_REVOKE, { id: action.revoke });

        return [answer, await call(deps.post, DEVICES, {})] as const;
      }

      return Promise.all([action.pair === true ? call(deps.post, PAIR, {}) : null, call(deps.post, DEVICES, {})]);
    })();

    if (mine !== remoteSeq) {
      return;
    }

    remote.busy = false;
    remote.devices = 'value' in listed ? listed.value.devices : (remote.devices ?? []);
    remote.error = 'value' in listed ? null : String(listed.failed.body['error'] ?? 'Volant Code did not list the devices.');

    if (first !== null && 'failed' in first) {
      remote.error = String(first.failed.body['error'] ?? (action.pair === true ? 'Volant Code did not give a code.' : 'The device was not signed out.'));
    }

    if (action.pair === true) {
      remote.pairing = first !== null && 'value' in first && 'url' in first.value ? first.value : null;
      remote.copied = null;
    }

    draw();
  };

  /** Sets or removes a scheme's background image, then shows the outcome. */
  const changeBackground = async (scheme: BackgroundScheme, change: () => Promise<string | null>): Promise<void> => {
    const shown = view.background[scheme];

    if (shown.busy) {
      return;
    }

    shown.busy = true;
    shown.error = null;
    draw();
    shown.error = await change();
    shown.busy = false;
    draw();
  };

  /** Each scheme's image as the page's settings name it. */
  const readImages = (): void => {
    for (const scheme of BACKGROUND_SCHEMES) {
      view.background[scheme].image = deps.background?.image(scheme) ?? null;
    }
  };

  const draw = (): void => {
    readImages();

    if (!view.open) {
      mount(host, null);
      slice?.set({ open: false, drill: view.drill, depth: view.navPath.length, rev: ++rev });
      layers?.sync();
      return;
    }

    // Devices lists the paired devices when it first shows.
    if (isLocal() && state?.page === 'devices' && !devicesAsked) {
      devicesAsked = true;
      void devices();
    }

    if (paneMode) {
      mount(host, renderSettingsAsk(view, handlers));
      slice?.set({ open: true, drill: view.drill, depth: view.navPath.length, rev: ++rev });
    } else {
      mount(host, renderSettings(state, view, handlers));

      // While a question is open, the editor behind it takes no focus or clicks.
      for (const part of host.querySelectorAll('.settings > .settings-head, .settings > .settings-body, .settings > .settings-bar')) {
        part.toggleAttribute('inert', view.ask !== null);
      }
    }

    layers?.sync();
  };

  /** Draws a page anew: the fields show the values read, not what was typed into the page before. */
  const redraw = (): void => {
    view.typing.clear();
    draw();
  };

  const cancelCheck = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  /** Checks the whole draft, or the file when there is none; an answer to an older check is dropped. */
  const check = async (): Promise<void> => {
    const current = state;

    if (current === null) {
      return;
    }

    const covered = edits;
    const value = current.value;
    // Counted first, so a check still on its way for the file before drops its answer here too.
    const mine = ++seq;

    if (value === null) {
      current.issues = [];
      checkedEdits = covered;
      return;
    }

    const answer = await call(deps.post, SETTINGS_CHECK, { settings: clone(value) });

    if (mine !== seq || state !== current || 'failed' in answer) {
      return;
    }

    current.issues = answer.value.issues;
    checkedEdits = covered;
    draw();
  };

  const checkSoon = (): void => {
    cancelCheck();
    timer = setTimeout(() => {
      timer = null;
      void check();
    }, CHECK_DELAY_MS);
  };

  /** Reads settings.json, as when Settings opens, Discard is pressed, or the page comes back into view. */
  const load = async (): Promise<void> => {
    const mine = ++loads;
    const answer = await call(deps.post, SETTINGS_READ, {});

    // A later read already answered.
    if (mine !== loads) {
      return;
    }

    if ('failed' in answer) {
      view.error = String(answer.failed.body['error'] ?? 'The server did not answer.');
      draw();
      return;
    }

    view.error = null;

    const config = answer.value;
    const shown = state?.signature();

    if (state === null) {
      state = new EditorState(config, isLocal());
    } else {
      state.refresh(config);
    }

    if (startPage !== null) {
      const page = startPage;

      startPage = null;
      navigate(page);
      await check();
      return;
    }

    // A read after the page's own save changes nothing on the page; drawing it anew would drop what is being typed.
    if (shown !== state.signature()) {
      // The last check was of what the page showed before; this read's check replaces it, or leaves none when it fails.
      state.issues = [];
      redraw();
    } else {
      draw();
    }

    await check();
  };

  /** After a change to the draft: drops the bar's errors, draws the page, and checks the draft once the operator pauses. */
  const edited = (): void => {
    state!.barErrors = [];
    edits++;
    draw();
    checkSoon();
  };

  /** A checkbox in a namespace page's table, for one of its playbooks. */
  const editCell = (name: string, path: string, checked: boolean): void => {
    if (setPlaybook(state, name, (playbook) => applyPlaybookField(playbook, path, '', checked))) {
      edited();
    }
  };

  /** The settings' `repos` list as `rows`; a list emptied of entries the file never had leaves the key out, so it is no change. */
  const withRepos = (value: JsonObject, rows: Json[]): JsonObject =>
    setAt(value, 'repos', rows.length === 0 && getAt(state!.config.settings.value, 'repos') === undefined ? undefined : rows);

  /** The repos list of the settings being edited, each entry an object. */
  const repoEntries = (value: JsonObject): JsonObject[] => {
    const repos = value['repos'];

    return Array.isArray(repos) ? repos.map((entry) => (isObject(entry) ? clone(entry) : {})) : [];
  };

  /** A `repos` entry's name or folder as typed. */
  const editRepo = (index: number, key: 'name' | 'folder', text: string): void => {
    const value = state?.value ?? null;

    if (state === null || value === null) {
      return;
    }

    const rows = repoEntries(value);

    rows[index] = { ...rows[index], [key]: text };
    state.setDraft(withRepos(value, rows));
    edited();
  };

  /** Keeps what was typed into a playbook field; a new kind clears every field but description and prompt, so the fields show their values anew. */
  const typedPlaybook = (field: Field, input: string): void => {
    if (field.path === 'kind') {
      view.typing.clear();
    } else {
      view.typing.set(field.path, input);
    }
  };

  /** A field's new input on the current page: its text, or a checkbox's checked state. */
  const edit = (field: Field, input: string, checked = false): void => {
    const current = state;
    const value = current?.value ?? null;

    if (current === null || value === null) {
      return;
    }

    if (current.page === 'new-playbook') {
      // Text typed on the New playbook page before Create is not a change to the file.
      current.newPlaybook = { ...current.newPlaybook, playbook: applyPlaybookField(current.newPlaybook.playbook, field.path, input, checked) };
      typedPlaybook(field, input);
      draw();
      return;
    }

    if (current.page.startsWith('playbook:')) {
      if (setPlaybook(current, current.page.slice('playbook:'.length), (playbook) => applyPlaybookField(playbook, field.path, input, checked))) {
        typedPlaybook(field, input);
        edited();
      }

      return;
    }

    if (pageSections(current, current.page).length === 0 && !current.page.startsWith('playbook:')) {
      return;
    }

    let next = setAt(value, field.path, readField(field.kind, input, checked, field.listDefault !== undefined));
    const source = /^sources\.([^.]+)\.kind$/.exec(field.path)?.[1];

    // A source's new kind keeps only the common keys, because each plugin rejects another's keys, and draws the new kind's fields.
    if (source !== undefined && sourceKind(next, source) !== sourceKind(value, source)) {
      const entry = getAt(next, `sources.${source}`) as JsonObject;

      next = setAt(next, `sources.${source}`, Object.fromEntries(Object.entries(entry).filter(([key]) => COMMON_SOURCE_KEYS.includes(key))));
      view.typing.clear();
    } else {
      view.typing.set(field.path, input);
    }

    // A weekday and a day of the month are different values, so a new period starts without the old one's day; by hand takes no time.
    const schedule = /^(schedules\.[^.]+)\.every$/.exec(field.path)?.[1];

    if (schedule !== undefined) {
      next = setAt(next, `${schedule}.day`, undefined);

      if (input === '') {
        next = setAt(next, `${schedule}.at`, undefined);
      }

      view.typing.delete(`${schedule}.day`);
      view.typing.delete(`${schedule}.at`);
    }

    current.setDraft(next);
    edited();
  };

  /** Changes the draft from a page's button or an Add entry, and opens `page`. */
  const change = (next: JsonObject, page: string): void => {
    state!.setDraft(next);
    state!.page = page;
    view.drill = 'page';
    view.collapsed.clear();

    // On a phone Back goes up the new page's own lists, such as Sessions' none after a source is removed.
    if (isPhone()) {
      view.navPath = navPathTo(nav(state!), page);
    }
    view.typing.clear();
    edited();

    // On a phone the navigation, such as New <kind> source that made the change, is hidden now, so the page's title takes the focus.
    if (isPhone()) {
      focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-page-title h2'));
    }
  };

  const addSource = (kind: string): void => {
    const value = state?.value ?? null;

    if (value !== null) {
      change(setAt(value, `sources.${kind}`, {}), `source:${kind}`);
    }
  };

  /** Create on a New page: refuses an invalid or taken name, showing why, and otherwise adds the entry to the draft and opens its page. */
  const create = (): void => {
    const value = state?.value ?? null;
    const made = state === null || value === null ? null : createEntry(state, value);

    if (made === null) {
      draw();
    } else {
      change(made.value, made.page);
    }
  };

  /** Delete on a playbook's page: asks first, naming how many open work items use it, read from the server now, since they change. */
  const askDelete = async (): Promise<void> => {
    const current = state;

    if (current === null || !current.page.startsWith('playbook:')) {
      return;
    }

    const name = current.page.slice('playbook:'.length);

    if (!current.hasPlaybook(name)) {
      return;
    }

    const answer = await call(deps.post, SETTINGS_READ, {});
    const inUse = 'value' in answer ? answer.value.inUse : current.config.inUse;
    const count = inUse[name] ?? 0;
    const removed = 'Save removes it from settings.json.';

    if (state !== current || current.page !== `playbook:${name}`) {
      return;
    }

    view.ask = { kind: 'delete', name, detail: count === 0 ? removed : `${count} open work ${count === 1 ? 'item uses' : 'items use'} it. ${removed}` };
    draw();
    host.querySelector<HTMLElement>('.settings-ask .dialog-button.secondary')?.focus();
  };

  /** The New page's name or kind as typed. */
  const editName = (part: NamePart, text: string): void => {
    if (state !== null) {
      typeNewName(state, part, text);
      draw();
    }
  };

  /** A page's header button: Create, or the remove of the page's own entry, which only changes the draft. */
  const button = (pressed: PageButton): void => {
    const value = state?.value ?? null;

    if (value === null) {
      return;
    }

    switch (pressed.command) {
      case 'create':
        create();
        break;
      case 'delete':
        void askDelete();
        break;
      case 'remove-schedule':
        // Its work items stay, and Discard restores it.
        change(setAt(value, `schedules.${pressed.argument!}`, undefined), SESSIONS_PAGE);
        break;
      case 'remove-source':
        // Its work items stay, and Discard restores it.
        change(setAt(value, `sources.${pressed.argument!}`, undefined), SESSIONS_PAGE);
        break;
      case 'add-repo':
        change(withRepos(value, [...repoEntries(value), { name: '', folder: '' }]), 'repos');
        focusLater(() => [...queryRoot.querySelectorAll<HTMLInputElement>('.settings-row.repo input')].at(-2) ?? null);
        break;
      case 'remove-repo':
        change(withRepos(value, repoEntries(value).filter((_entry, index) => String(index) !== pressed.argument)), 'repos');
        break;
    }
  };

  const saveDraft = async (): Promise<boolean> => {
    const current = state;

    if (current === null) {
      return false;
    }

    if (!current.dirty) {
      return true;
    }

    // The server refuses a draft of a file that changed on disk; the bar says to Discard.
    if (current.changedOnDisk) {
      return false;
    }

    if (checkedEdits !== edits) {
      cancelCheck();
      await check();
    }

    // A read during the check can find the file or the config folder changed.
    if (state !== current || current.changedOnDisk) {
      return false;
    }

    if (current.errors.length > 0) {
      current.barErrors = current.errors.map((issue) => issue.message);
      draw();
      return false;
    }

    const sent = clone(current.draft!);

    current.saving = true;
    draw();

    let answer: Called<SettingsSaved>;

    try {
      // The folder the draft was read from, which the server refuses once it uses another.
      answer = await call(deps.post, SETTINGS_SAVE, { value: sent, version: current.draftVersion, configDir: current.draftConfigDir! });
    } finally {
      current.saving = false;
    }

    // A read asked for while the save ran comes after it; a successful save reads the file anyway, and a refused one then shows it changed on disk.
    if (reloadDue) {
      reloadDue = false;

      if ('failed' in answer) {
        void load();
      }
    }

    if (state !== current) {
      return false;
    }

    if ('failed' in answer) {
      const { body } = answer.failed;

      current.barErrors = Array.isArray(body['errors']) ? (body['errors'] as unknown[]).map(String) : [String(body['error'] ?? 'The server did not answer.')];
      draw();
      return false;
    }

    current.barErrors = [];
    // Until the read answers, the file is taken to hold what was sent at the version written, so an edit made meanwhile builds on it.
    current.wrote(sent, answer.value.version);

    draw();
    await load();
    return true;
  };

  /** Saves the draft when it differs from the file; a Save during another saves the draft as it is once that one succeeds, and stops on its refusal. True when the file holds the draft. */
  const save = async (): Promise<boolean> => {
    const current = state;
    const folder = current?.config.configDir;
    // Neither an edit made while the save ran nor a draft saved to a config folder the server no longer uses is in its file.
    const holdsDraft = (): boolean => current !== null && state === current && !current.dirty && current.config.configDir === folder;

    while (saving !== null) {
      // The bar shows the refusal; the same draft would be refused again.
      if (!(await saving)) {
        return false;
      }
    }

    if (state !== current) {
      return false;
    }

    saving = saveDraft();

    try {
      return (await saving) && holdsDraft();
    } finally {
      saving = null;
    }
  };

  const closeNow = (): void => {
    const after = pendingAfterClose;

    pendingAfterClose = null;
    cancelCheck();
    view.open = false;
    view.ask = null;
    // The draft goes with Settings.
    state = null;
    devicesAsked = false;
    remoteSeq++;
    view.remote = NO_REMOTE();
    loads++;
    draw();

    if (after !== null) {
      after();
    } else {
      deps.closed?.();
    }
  };

  // The control that had the focus when the close question opened, which Keep editing gives it back.
  let askedFrom: HTMLElement | null = null;

  const isDirty = (): boolean => state?.dirty === true || saving !== null;

  const requestClose = (afterClose?: () => void): boolean => {
    if (!view.open) {
      afterClose?.();
      return true;
    }

    // A save in flight can write an edit the draft no longer holds, such as a field changed back meanwhile.
    if (isDirty()) {
      pendingAfterClose = afterClose ?? null;
      askedFrom = document.activeElement instanceof HTMLElement && queryRoot.contains(document.activeElement) ? document.activeElement : queryRoot.querySelector<HTMLElement>('.settings-close');
      view.ask = { kind: 'close' };
      draw();
      host.querySelector<HTMLElement>('.settings-ask .dialog-button.primary')?.focus();
      return false;
    }

    pendingAfterClose = afterClose ?? null;
    closeNow();
    return true;
  };

  const navigate = (page: string): void => {
    if (state === null) {
      return;
    }

    const target = pageOf(state, page) !== null ? page : SESSIONS_PAGE;

    state.page = target;
    view.drill = 'page';
    // The group holding the new page opens, even one the operator closed.
    view.collapsed.clear();

    // On a phone Back goes up the new page's own lists, as if the operator had drilled to it, also from a link on another page.
    if (isPhone()) {
      view.navPath = navPathTo(nav(state), target);
    }

    redraw();
    queryRoot.querySelector<HTMLElement>('.settings-page')?.scrollTo?.({ top: 0 });

    // On a phone the navigation, which had the focus, is hidden now, so the page's title takes it.
    if (isPhone()) {
      focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-page-title h2'));
    }
  };

  const back = (): void => {
    const left = view.drill === 'page' ? null : (view.navPath.pop() ?? null);

    view.drill = 'nav';
    draw();
    // The entry Back came from takes the focus: the group left, else the page shown.
    focusLater(() => {
      const target = left === null ? undefined : [...queryRoot.querySelectorAll<HTMLElement>('.settings-nav-entry')].find((one) => one.dataset['key'] === left);

      if (target !== undefined) return target;
      if (!queryRoot.contains(document.activeElement) || document.activeElement === document.body) {
        return queryRoot.querySelector<HTMLElement>('.settings-nav-entry.current, .settings-nav-entry');
      }

      return null;
    });
  };

  const handlers: Handlers = {
    navigate,
    back,
    openGroup: (key) => {
      const entry = state === null ? null : navEntry(nav(state), key);

      if (entry === null || state === null) {
        return;
      }

      // A phone shows one level at a time, so a group drills into its entries.
      if (isPhone()) {
        view.navPath.push(key);
        view.drill = 'nav';
        draw();
        focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-nav-entry'));
        return;
      }

      // A group with a page of its own, such as a namespace's table, opens it; pressed on that page, it opens or closes as another group does.
      if (entry.page !== undefined && state.page !== entry.page) {
        view.expanded.add(key);
        navigate(entry.page);
        return;
      }

      if (navOpen(view, entry)) {
        view.collapsed.add(key);
        view.expanded.delete(key);
      } else {
        view.expanded.add(key);
        view.collapsed.delete(key);
      }

      draw();
    },
    close: () => void requestClose(),
    edit,
    toggleSection: (key) => {
      if (view.opened.has(key)) {
        view.opened.delete(key);
      } else {
        view.opened.add(key);
      }

      draw();
    },
    button,
    addSource,
    editName,
    save: async () => {
      // A change made while the save ran stays open as unsaved.
      if ((await save()) && view.open) {
        closeNow();
      }
    },
    saveStay: () => void save(),
    discard: closeNow,
    editCell,
    editRepo,
    setBackground: (scheme, file) => void changeBackground(scheme, () => deps.background?.set(scheme, file) ?? Promise.resolve(null)),
    removeBackground: (scheme) => void changeBackground(scheme, () => deps.background?.remove(scheme) ?? Promise.resolve(null)),
    pair: () => void devices({ pair: true }),
    signOut: (id) => void devices({ revoke: id }),
    copyAddress: () => {
      const remote = view.remote;
      const pairing = remote.pairing;

      if (pairing !== null) {
        void copyAddress(pairing.host).then((copied) => {
          if (view.remote === remote && remote.pairing === pairing) {
            remote.copied = copied;
            draw();
          }
        });
      }
    },
    answer: async (choice) => {
      const asked = view.ask;

      view.ask = null;

      if (asked?.kind === 'delete') {
        const value = state?.value ?? null;

        if (choice === 'delete' && state !== null && value !== null && state.hasPlaybook(asked.name)) {
          state.setDraft(withPlaybook(value, asked.name, undefined));
          state.page = SESSIONS_PAGE;
          view.typing.clear();
          edited();
          // The page's title takes the focus from the closed question's button.
          focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-page-title h2'));
        } else {
          draw();
          focusLater(() => queryRoot.querySelector<HTMLButtonElement>('.settings-page-end button'));
        }

        return;
      }

      if (choice === 'save') {
        // A change made while the save ran stays open as unsaved.
        if ((await save()) && view.open) {
          closeNow();
        } else {
          pendingAfterClose = null;
        }

        return;
      }

      if (choice === 'discard') {
        closeNow();
        return;
      }

      pendingAfterClose = null;
      draw();
      (askedFrom?.isConnected === true ? askedFrom : queryRoot.querySelector<HTMLElement>('.settings-close'))?.focus();
    },
  };

  queryRoot.addEventListener('keydown', (event) => {
    if (!view.open || event.defaultPrevented) {
      return;
    }

    if (!paneMode) {
      // The page's own keys, such as Escape for a dialog or the voice, do not reach through standalone Settings.
      event.stopPropagation();
    }

    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
      // Ctrl+S saves from any field and keeps Settings open.
      event.preventDefault();
      event.stopPropagation();
      void save();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();

      if (view.ask !== null) {
        void handlers.answer('keep');
      } else {
        requestClose();
      }
    }
  }, { signal: deps.signal });

  /** Reads settings.json again while Settings is open. */
  const reload = (): Promise<void> => {
    if (!view.open) {
      return Promise.resolve();
    }

    // A read asked for while a save runs waits for the save's answer (saveDraft).
    if (state?.saving === true) {
      reloadDue = true;
      return Promise.resolve();
    }

    return load();
  };

  // When the page comes back to the front or into view, Settings reads settings.json again.
  window.addEventListener('focus', () => void reload(), { signal: deps.signal });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void reload(), { signal: deps.signal });

  return {
    open: (page) => {
      if (view.open) {
        if (page !== undefined) {
          if (state === null) startPage = page;
          else navigate(page);
        }

        return;
      }

      pendingAfterClose = null;
      startPage = page ?? null;

      view.open = true;
      view.drill = 'nav';
      view.navPath = [];
      view.expanded.clear();
      view.collapsed.clear();
      view.error = null;
      deps.opened?.();
      redraw();
      focusLater(() => queryRoot.querySelector<HTMLElement>('.settings-nav button.current, .settings-nav-entry, .settings-close'));
      void load();
    },
    requestClose,
    isOpen: () => view.open,
    dirty: isDirty,
    drill: () => view.drill,
    canBack: () => view.drill === 'page' || view.navPath.length > 0,
    back,
    subscribe: (listener) => slice?.subscribe(listener) ?? (() => {}),
    state: () => state,
    reload,
    SideHead: () => renderSettingsSideHead(view, handlers),
    SideNav: () => renderSettingsSideNav(state, view, handlers, isPhone() && view.drill === 'nav'),
    MainHead: () => renderSettingsMainHead(state, view, handlers),
    MainBody: () => {
      // The image changes with the page's settings, which redraw the panes without Settings' own draw.
      readImages();
      return renderSettingsMainBody(state, view, handlers, !isPhone() || view.drill === 'page');
    },
  };
}
