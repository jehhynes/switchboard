import type { VNode } from 'preact';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { ModalFrame } from '../dialogs/modalFrame.js';
import { FieldRow, NameFields } from './fieldRows.js';
import { type Field, type SectionView } from './fields.js';
import { FileBlock } from './pages/advanced.js';
import { BackgroundBlock, type BackgroundView } from './pages/background.js';
import { BrowserBlock } from './pages/browser.js';
import { DevicesBlock, type RemoteView } from './pages/devices.js';
import { ReposBlock } from './pages/repos.js';
import { Table } from './pages/playbooks.js';
import { bar, EditorState, nav, pageView } from './settingsModel.js';
import { type NamePart, type NavEntry, navEntry, type PageButton, type PageView } from './settingsPage.js';

/** The question Settings asks: before closing over unsaved changes, or before deleting a playbook. */
type Ask = { kind: 'close' } | { kind: 'delete'; name: string; detail: string };

/** What Settings shows besides the editor's state: whether it is open, which half a phone shows, and what the operator opened. */
export interface View {
  open: boolean;
  /** On a phone, the navigation list or the page it drilled into. */
  drill: 'nav' | 'page';
  /** On a phone, the groups drilled into, outermost first; the navigation shows the last one's entries, or the categories when empty. */
  navPath: string[];
  /** The navigation's groups the operator opened or closed; one holding the page shown is open unless closed. */
  expanded: Set<string>;
  collapsed: Set<string>;
  /** Why settings.json could not be read, or null. */
  error: string | null;
  /** The Advanced sections the operator opened, by page and heading, so a redraw keeps them open. */
  opened: Set<string>;
  /** The fields that had errors at the last draw, so a new error opens its Advanced section once. */
  erred: Set<string>;
  /** The text typed in each field since the page was drawn, so a field shows what was typed, not the value read from it. */
  typing: Map<string, string>;
  ask: Ask | null;
  /** Devices' paired devices and Pair a device. */
  remote: RemoteView;
  /** Appearance's background image for each colour scheme. */
  background: BackgroundView;
}

export interface Handlers {
  navigate(page: string): void;
  back(): void;
  /** A group's entry: opens or closes it, or on a phone drills into it. */
  openGroup(key: string): void;
  close(): void;
  edit(field: Field, input: string, checked?: boolean): void;
  toggleSection(key: string): void;
  button(button: PageButton): void;
  addSource(kind: string): void;
  editName(part: NamePart, text: string): void;
  save(): void;
  saveStay(): void;
  discard(): void;
  answer(choice: 'save' | 'discard' | 'keep' | 'delete'): void;
  editCell(name: string, path: string, checked: boolean): void;
  /** A `repos` entry's name or folder as typed. */
  editRepo(index: number, key: 'name' | 'folder', text: string): void;
  pair(): void;
  signOut(id: string): void;
  /** Copies the pairing address. */
  copyAddress(): void;
  /** Makes a file a colour scheme's background image, or removes it. */
  setBackground(scheme: BackgroundScheme, file: File): void;
  removeBackground(scheme: BackgroundScheme): void;
}

const EMPTY_CONFIG = { settings: { path: '', version: null, value: {}, error: null }, providers: [], providerLabels: {}, providerSettings: {}, templateVariables: [], sourceKinds: [], inUse: {}, enabled: {}, configDir: '' };

/** The bar's height on its page, for its scroll padding, and on the document, for Update ready, which keeps above it (connection.css). */
function syncSettingsBarHeight(barElement: HTMLElement | null): void {
  if (barElement === null) return;

  const height = barElement.offsetHeight;
  const page = barElement.closest<HTMLElement>('.settings-page');
  const root = barElement.ownerDocument.documentElement;

  for (const [element, name] of [[page, '--settings-bar-height'], [root, '--vc-settings-bar-height']] as const) {
    if (height > 0) {
      element?.style.setProperty(name, `${height}px`);
    } else {
      element?.style.removeProperty(name);
    }
  }
}

function SettingsBar({ state, on }: { state: EditorState | null; on: Handlers }): VNode | null {
  const shown = state === null ? null : bar(state);
  const visible = shown?.shown === true;
  const barRef = useRef<HTMLDivElement>(null);

  // Sync the scroll container's scroll-padding-bottom with the sticky bar's rendered height so Tab-focused fields never hide behind it.
  useLayoutEffect(() => {
    const el = barRef.current;
    const page = el?.closest<HTMLElement>('.settings-page') ?? null;
    const root = el?.ownerDocument.documentElement ?? null;

    // The bar on a page pads its scroll; there and on the phone's navigation, its height on the document lifts Update ready (connection.css).
    if (el === null) return;

    const sync = (): void => syncSettingsBarHeight(el);

    sync();

    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(sync) : null;

    observer?.observe(el);
    return () => {
      observer?.disconnect();
      page?.style.removeProperty('--settings-bar-height');
      root?.style.removeProperty('--vc-settings-bar-height');
    };
  }, [visible]);

  useLayoutEffect(() => {
    if (visible) syncSettingsBarHeight(barRef.current);
  });

  if (!visible || shown === null) return null;

  return (
    <div ref={barRef} class="settings-bar">
      <div class="settings-bar-text">
        <span class="settings-status">{shown.status}</span>
        {shown.warning === null ? null : <span class="settings-warning">{shown.warning}</span>}
        {shown.warnings.map((warning) => (
          <span class="settings-warning">{warning}</span>
        ))}
        {shown.errors.map((error) => (
          <span class="settings-error">{error}</span>
        ))}
      </div>
      {shown.buttons ? (
        <div class="settings-bar-buttons">
          <button type="button" class="dialog-button secondary" title="Drop every unsaved change and close settings" disabled={!shown.canDiscard} onClick={on.discard}>
            Discard
          </button>
          <button type="button" class="dialog-button primary" title="Save settings and close (Ctrl+S saves and stays open)" disabled={!shown.canSave} onClick={on.save}>
            Save
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Settings sidebar header in `.side-head`: phone Back/Close button on the left and title. */
export function renderSettingsSideHead(view: View, on: Handlers): VNode {
  return (
    <div class="settings-head settings-side-head" data-drill={view.drill} data-depth={view.navPath.length}>
      {view.navPath.length > 0 ? (
        <button type="button" class="icon settings-back" aria-label="All settings" title="All settings" onClick={on.back}>
          <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
        </button>
      ) : (
        <button type="button" class="icon settings-close settings-side-close" aria-label="Back" title="Back" onClick={on.close}>
          <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
        </button>
      )}
      <h1 id="settings-title" class="settings-title">
        Settings
      </h1>
    </div>
  );
}

/** Settings navigation list in `.side` (`#list`), with the Save/Discard bar at the bottom on a phone when showing the nav list. */
export function renderSettingsSideNav(state: EditorState | null, view: View, on: Handlers, showBar: boolean): VNode {
  return (
    <div class="settings-nav-pane" data-drill={view.drill} data-depth={view.navPath.length}>
      <nav class="settings-nav" aria-label="Settings pages">
        {state === null ? <p class="settings-message settings-nav-message">{view.error ?? 'Reading the settings…'}</p> : <Nav state={state} view={view} on={on} />}
      </nav>
      {showBar ? <SettingsBar state={state} on={on} /> : null}
    </div>
  );
}

/** Settings main pane header in `#head`: left-arrow Back button (phone drills up, desktop closes Settings) and page title. */
export function renderSettingsMainHead(state: EditorState | null, view: View, on: Handlers): VNode {
  const page = state === null ? null : pageView(state);

  return (
    <div class="settings-head settings-main-head" data-drill={view.drill} data-depth={view.navPath.length}>
      <button type="button" class="icon settings-back" aria-label="All settings" title="All settings" onClick={on.back}>
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <button type="button" class="icon settings-close" aria-label="Back" title="Back" onClick={on.close}>
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <span class="settings-title">{page?.title ?? 'Settings'}</span>
    </div>
  );
}

/** Settings main pane body in `#panel`: the active Settings page and the Save/Discard bar. */
export function renderSettingsMainBody(state: EditorState | null, view: View, on: Handlers, showBar: boolean): VNode {
  const page = state === null ? null : pageView(state);

  return (
    <div class="settings-main" data-drill={view.drill} data-depth={view.navPath.length}>
      <div class="settings-page">
        <div class="settings-page-inner">
          {page === null ? <p class="settings-message">{view.error ?? 'Reading the settings…'}</p> : <Page key={state!.page} state={state!} page={page} view={view} on={on} />}
          {showBar ? <SettingsBar state={state} on={on} /> : null}
        </div>
      </div>
    </div>
  );
}

/** Settings confirmation modal (`AskDialog`) rendered into `#settings` above the panes. */
export function renderSettingsAsk(view: View, on: Handlers): VNode | null {
  return view.ask === null ? null : <AskDialog ask={view.ask} on={on} />;
}

/** Settings standalone dialog (used by unit tests without the page shell): header, navigation and page side by side, and bar under both. */
export function renderSettings(state: EditorState | null, view: View, on: Handlers): VNode {
  const page = state === null ? null : pageView(state);
  const shown = bar(state ?? new EditorState(EMPTY_CONFIG));

  return (
    // A press on the backdrop, not on the dialog, closes Settings as Close does.
    <div class="settings-backdrop" onClick={(event) => event.target === event.currentTarget && on.close()}>
      <div class="settings" data-drill={view.drill} data-depth={view.navPath.length} role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div class="settings-head">
          <button type="button" class="icon settings-back" aria-label="All settings" title="All settings" onClick={on.back}>
            <span class="codicon codicon-chevron-left" aria-hidden="true"></span>
          </button>
          <h1 id="settings-title" class="settings-title">
            Settings
          </h1>
          <button type="button" class="icon settings-close" aria-label="Close settings" title="Close settings" onClick={on.close}>
            <span class="codicon codicon-close" aria-hidden="true"></span>
          </button>
        </div>
        <div class="settings-body">
          <nav class="settings-nav" aria-label="Settings pages">
            {state === null ? <p class="settings-message settings-nav-message">{view.error ?? 'Reading the settings…'}</p> : <Nav state={state} view={view} on={on} />}
          </nav>
          <div class="settings-page">
            <div class="settings-page-inner">
              {page === null ? <p class="settings-message">{view.error ?? 'Reading the settings…'}</p> : <Page key={state!.page} state={state!} page={page} view={view} on={on} />}
            </div>
          </div>
        </div>
        {state === null || !shown.shown ? null : <SettingsBar state={state} on={on} />}
        {view.ask === null ? null : <AskDialog ask={view.ask} on={on} />}
      </div>
    </div>
  );
}

/** Whether a group's entries show under it: when the operator opened it, or it holds the page shown, unless the operator closed it. */
export function navOpen(view: View, entry: NavEntry): boolean {
  return !view.collapsed.has(entry.key) && (view.expanded.has(entry.key) || entry.current);
}

/**
 * The navigation: each category's heading over its entries, a group's entries nested under it while it is open. On a phone that drilled into
 * a group, that group's entries alone, under its name, starting with its own page.
 */
function Nav({ state, view, on }: { state: EditorState; view: View; on: Handlers }) {
  const categories = nav(state);
  const inside = view.navPath.length === 0 ? null : navEntry(categories, view.navPath[view.navPath.length - 1]!);

  if (inside !== null) {
    return (
      <div class="settings-nav-category">
        <h2 class="settings-nav-heading">{inside.label}</h2>
        <div class="settings-nav-list">
          {inside.page === undefined ? null : <NavButton entry={{ ...inside, kind: 'item', key: `${inside.key}/page`, label: inside.pageLabel ?? inside.label, current: state.page === inside.page }} open={false} on={on} />}
          {(inside.children ?? []).map((entry) => (
            <NavButton entry={entry} open={false} on={on} />
          ))}
        </div>
      </div>
    );
  }

  return (
    <>
      {categories.map((category) => (
        <div class="settings-nav-category">
          <h2 class="settings-nav-heading">{category.label}</h2>
          <div class="settings-nav-list">
            {category.entries.map((entry) => (
              <NavRow entry={entry} view={view} on={on} />
            ))}
          </div>
        </div>
      ))}
    </>
  );
}

function NavRow({ entry, view, on }: { entry: NavEntry; view: View; on: Handlers }) {
  if (entry.kind !== 'group') {
    return <NavButton entry={entry} open={false} on={on} />;
  }

  const open = navOpen(view, entry);

  return (
    <>
      <NavButton entry={entry} open={open} on={on} />
      {open ? (
        <div class="settings-nav-children" role="group" aria-label={entry.label}>
          {(entry.children ?? []).map((child) => (
            <NavRow entry={child} view={view} on={on} />
          ))}
        </div>
      ) : null}
    </>
  );
}

function NavButton({ entry, open, on }: { entry: NavEntry; open: boolean; on: Handlers }) {
  const isGroup = entry.kind === 'group';
  // A group is the page shown only when that is its own page; it holds the page shown otherwise.
  const current = isGroup ? entry.page !== undefined && entry.children !== undefined && entry.current && !entry.children.some((child) => child.current) : entry.current;

  return (
    <button
      type="button"
      class={`settings-nav-entry ${entry.kind}${current ? ' current' : ''}`}
      data-key={entry.key}
      data-page={entry.page}
      aria-current={current ? 'page' : undefined}
      aria-expanded={isGroup ? open : undefined}
      onClick={() => (isGroup ? on.openGroup(entry.key) : entry.addSource !== undefined ? on.addSource(entry.addSource) : entry.page !== undefined && on.navigate(entry.page))}
    >
      {isGroup ? <span class={`codicon codicon-chevron-${open ? 'down' : 'right'} settings-nav-twisty`} aria-hidden="true"></span> : null}
      <span class="settings-nav-label">{entry.kind === 'add' ? `+ ${entry.label}` : entry.label}</span>
      {entry.note === undefined ? null : <span class="settings-nav-note">{entry.note}</span>}
      {isGroup && (entry.count ?? 0) > 0 ? (
        <span class="settings-nav-count" aria-label={`${entry.count} pages`}>
          {entry.count}
        </span>
      ) : null}
      {entry.dirty ? (
        <span class={`settings-dirty${isGroup ? ' settings-group-mark' : ''}`} title="Unsaved changes" aria-label="Unsaved changes">
          ●
        </span>
      ) : null}
      {entry.errors ? (
        <span class={`settings-errors${isGroup ? ' settings-group-mark' : ''}`} title="Errors" aria-label="Errors">
          ⚠
        </span>
      ) : null}
      <span class="codicon codicon-chevron-right settings-drill" aria-hidden="true"></span>
    </button>
  );
}

function Page({ state, page, view, on }: { state: EditorState; page: PageView; view: View; on: Handlers }) {
  return (
    <>
      <div class="settings-page-head">
        <div class="settings-page-title">
          <h2 tabIndex={-1}>{page.title}</h2>
          {page.lede === null ? null : <p class="settings-lede">{page.lede}</p>}
        </div>
        <div class="settings-buttons">
          {page.buttons.filter((button) => button.danger !== true).map((button) => (
            <button type="button" class={`dialog-button ${button.primary === true ? 'primary' : 'secondary'}`} title={button.tip} onClick={() => on.button(button)}>
              {button.label}
            </button>
          ))}
        </div>
      </div>
      {page.notes.map((note) => (
        <p class="settings-note">{note}</p>
      ))}
      {page.errors.map((error) => (
        <p class="settings-error" role="alert">
          {error}
        </p>
      ))}
      {page.message === null ? null : <p class="settings-message">{page.message}</p>}
      {page.newName === undefined ? null : <NameFields names={page.newName} on={on} />}
      {page.table === undefined ? null : <Table table={page.table} on={on} />}
      {page.sections.map((section) => (
        <SectionBlock state={state} section={section} view={view} on={on} />
      ))}
      {page.buttons.some((button) => button.danger === true) ? (
        <div class="settings-page-end">
          {page.buttons.filter((button) => button.danger === true).map((button) => (
            <button type="button" class="dialog-button secondary danger" title={button.tip} onClick={() => on.button(button)}>
              {button.label}
            </button>
          ))}
        </div>
      ) : null}
    </>
  );
}

function SectionBlock({ state, section, view, on }: { state: EditorState; section: SectionView; view: View; on: Handlers }) {
  // The background block draws its own fields, as sliders.
  const rows = section.block === 'background' ? [] : section.fields.map((field) => <FieldRow field={field} view={view} on={on} />);

  if (!section.advanced) {
    return (
      <section class="settings-section">
        {section.heading === '' ? null : <h3 class="settings-section-heading">{section.heading}</h3>}
        <div class="settings-card">
          {rows}
          {section.block === 'devices' ? <DevicesBlock remote={view.remote} on={on} /> : null}
          {section.block === 'file' ? <FileBlock state={state} /> : null}
          {section.block === 'browser' ? <BrowserBlock state={state} local={state.local} /> : null}
          {section.block === 'repos' ? <ReposBlock state={state} on={on} /> : null}
          {section.block === 'background' && section.scheme !== undefined ? <BackgroundBlock state={state} scheme={section.scheme} background={view.background[section.scheme]} fields={section.fields} on={on} /> : null}
        </div>
      </section>
    );
  }

  const key = `${state.page}/${section.heading}`;

  // A new error inside a collapsed Advanced section opens it; the operator can close it again.
  for (const field of section.fields) {
    if (field.errors.length > 0 && !view.erred.has(field.field.path)) {
      view.opened.add(key);
    }
  }

  for (const field of section.fields) {
    if (field.errors.length > 0) {
      view.erred.add(field.field.path);
    } else {
      view.erred.delete(field.field.path);
    }
  }

  const open = view.opened.has(key);

  return (
    <section class="settings-section advanced">
      <h3 class="settings-section-heading">
        <button type="button" class="settings-toggle" aria-expanded={open} onClick={() => on.toggleSection(key)}>
          <span class={`codicon codicon-chevron-${open ? 'down' : 'right'}`} aria-hidden="true"></span>
          <span class="settings-toggle-label">{section.heading}</span>
          {open ? null : <span class="settings-toggle-summary">{section.summary}</span>}
        </button>
      </h3>
      {open ? <div class="settings-card">{rows}</div> : null}
    </section>
  );
}

/** Asks before closing over unsaved changes: Save closes once the file holds them, Discard closes, and Keep editing stays. */
function AskDialog({ ask, on }: { ask: Ask; on: Handlers }) {
  if (ask.kind === 'delete') {
    return (
      <ModalFrame
        title={`Remove playbook ${ask.name}?`}
        titleId="settings-ask-title"
        dismiss={() => on.answer('keep')}
        escape={() => on.answer('keep')}
        backdrop="settings-ask"
        role="alertdialog"
        buttons={
          <>
            <button type="button" class="dialog-button secondary" data-dismiss onClick={() => on.answer('keep')}>
              Cancel
            </button>
            <button type="button" class="dialog-button primary danger" onClick={() => on.answer('delete')}>
              Remove
            </button>
          </>
        }
      >
        <p class="dialog-detail">{ask.detail}</p>
      </ModalFrame>
    );
  }

  return (
    <ModalFrame
      title="Save changes to settings?"
      titleId="settings-ask-title"
      dismiss={() => on.answer('keep')}
      escape={() => on.answer('keep')}
      backdrop="settings-ask"
      role="alertdialog"
      buttons={
        <>
          <button type="button" class="dialog-button secondary" onClick={() => on.answer('discard')}>
            Discard
          </button>
          <button type="button" class="dialog-button secondary" data-dismiss onClick={() => on.answer('keep')}>
            Keep editing
          </button>
          <button type="button" class="dialog-button primary" onClick={() => on.answer('save')}>
            Save
          </button>
        </>
      }
    >
      <p class="dialog-detail">Your changes are lost if you do not save them.</p>
    </ModalFrame>
  );
}
