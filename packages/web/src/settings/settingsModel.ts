import { type EditorConfig, type Issue, type Json, type JsonObject, clone } from '@volant/shared/routes/settingsRoutes';
import { isObject, SEGMENT } from './fields.js';
import { ADVANCED } from './pages/advanced.js';
import { APPEARANCE } from './pages/appearance.js';
import { DEVICES } from './pages/devices.js';
import { DISPLAY } from './pages/display.js';
import { type NewPlaybook, type PlaybookFields, emptyNewPlaybook, PLAYBOOKS, readPlaybook } from './pages/playbooks.js';
import { REPOS } from './pages/repos.js';
import { SCHEDULES } from './pages/schedules.js';
import { SESSIONS, SESSIONS_PAGE } from './pages/sessions.js';
import { SOURCES } from './pages/sources.js';
import { TRIAGE } from './pages/triage.js';
import { type NamePart, type NavCategory, type PageView, type SettingsPage, pageOf } from './settingsPage.js';

/** The settings pages, in the navigation's order. */
const SETTINGS_PAGES: readonly SettingsPage[] = [
  REPOS,
  SESSIONS,
  TRIAGE,
  SOURCES,
  PLAYBOOKS,
  SCHEDULES,
  DISPLAY,
  APPEARANCE,
  DEVICES,
  ADVANCED,
];

/** Pages hidden on linked/paired devices (`!local`). */
const LOCAL_ONLY_PAGES: ReadonlySet<string> = new Set(['devices', 'advanced']);

export class EditorState {
  readonly local: boolean;
  readonly pages: readonly SettingsPage[];
  page = SESSIONS_PAGE;
  /** The unsaved settings.json, or null when there are no unsaved changes. */
  draft: JsonObject | null = null;
  /** The file version the draft started from, null for a missing file. */
  draftVersion: string | null = null;
  /** The config folder the draft started from, null without a draft. */
  draftConfigDir: string | null = null;
  /** The last check's errors and warnings for the whole draft, each at its settings path. */
  issues: readonly Issue[] = [];
  /** A refused save's errors, or the check errors that stopped a save; shown in the bar until the next edit, discard or successful save. */
  barErrors: string[] = [];
  saving = false;
  /** Whether a save succeeded since Settings opened, so the bar says Saved only after one. */
  saved = false;
  /** The name typed and kind chosen on the New source page, empty for the first kind, and whether Create was pressed. */
  newSource = { name: '', kind: '', touched: false };

  constructor(public config: EditorConfig, local = true) {
    this.local = local;
    this.pages = local ? SETTINGS_PAGES : SETTINGS_PAGES.filter((entry) => !LOCAL_ONLY_PAGES.has(entry.key));
  }

  /** The playbook being created on the New playbook page; `touched` once Create was pressed, so an empty name shows its error. */
  newPlaybook: NewPlaybook = emptyNewPlaybook();

  /** A playbook's entry as the file holds it. */
  fileEntry(name: string): Json | undefined {
    const playbooks = isObject(this.config.settings.value) ? this.config.settings.value['playbooks'] : undefined;

    return isObject(playbooks) && Object.hasOwn(playbooks, name) ? playbooks[name] : undefined;
  }

  /** The name typed on the New schedule page, and whether Create was pressed, so an empty name shows its error. */
  newSchedule = { name: '', touched: false };

  private names(section: string): string[] {
    const entries = this.value?.[section];

    return isObject(entries) ? Object.keys(entries) : [];
  }

  /** The schedule names in the settings being edited, in file order. */
  get scheduleNames(): string[] {
    return this.names('schedules');
  }

  entryNameError(section: string, name: string): string | null {
    if (!SEGMENT.test(name)) {
      return 'The name must be lowercase letters, digits and hyphens.';
    }

    return this.entryError(section, name);
  }

  /** Why `name` cannot be a new entry of `section`, a settings section of named entries such as `schedules`, or null. */
  entryError(section: string, name: string): string | null {
    const kind = section.slice(0, -1);
    const value = this.value;
    const entries = value?.[section];

    if (value === null || (entries !== undefined && !isObject(entries))) {
      return `settings.json must hold an object with a ${section} object.`;
    }

    return entries !== undefined && Object.hasOwn(entries, name) ? `A ${kind} named ${name} already exists.` : null;
  }

  /** The last check's errors. */
  get errors(): Issue[] {
    return this.issues.filter((issue) => issue.scope !== 'warning');
  }

  /** The last check's warnings, one for each retired setting the draft still holds. */
  get warnings(): string[] {
    return this.issues.filter((issue) => issue.scope === 'warning').map((issue) => issue.message);
  }

  /** The check errors that belong to no playbook in the draft, which the settings pages place. */
  get settingsErrors(): Issue[] {
    const paths = this.playbookNames.map((name) => `playbooks.${name}`);

    return this.errors.filter((issue) => issue.scope !== 'playbook' || !paths.some((path) => issue.path === path || issue.path.startsWith(`${path}.`)));
  }

  /** The playbook names in the settings being edited, sorted. */
  get playbookNames(): string[] {
    return this.names('playbooks').sort(ordinal);
  }

  playbookEntry(name: string): Json | undefined {
    const playbooks = this.value?.['playbooks'];

    return isObject(playbooks) && Object.hasOwn(playbooks, name) ? playbooks[name] : undefined;
  }

  hasPlaybook(name: string): boolean {
    return this.playbookEntry(name) !== undefined;
  }

  /** A playbook's fields, or null when it is absent or its entry cannot be read. */
  playbookValue(name: string): PlaybookFields | null {
    return readPlaybook(this.playbookEntry(name)).fields;
  }

  /** The namespaces of the playbooks, sorted. */
  get namespaces(): string[] {
    return [...new Set(this.playbookNames.map((name) => name.split(':')[0]!))];
  }

  /** The source names in the settings being edited, in file order. */
  get sourceNames(): string[] {
    return this.names('sources');
  }

  /** The settings being edited: the draft, else the file's object, else null when the file holds no object. */
  get value(): JsonObject | null {
    return this.draft ?? (isObject(this.config.settings.value) ? this.config.settings.value : null);
  }

  /** Replaces the draft; the first change records the file version it starts from. */
  setDraft(value: JsonObject): void {
    if (this.draft === null) {
      this.draftVersion = this.config.settings.version;
      this.draftConfigDir = this.config.configDir;
    }

    this.draft = value;
  }

  dropDraft(): void {
    this.draft = null;
    this.draftVersion = null;
    this.draftConfigDir = null;
  }

  get dirty(): boolean {
    return this.draft !== null && JSON.stringify(this.draft) !== (this.config.settings.value === undefined ? 'null' : JSON.stringify(this.config.settings.value));
  }

  /** Whether settings.json changed on disk, or the config folder changed, after the draft started, so the server refuses to save the draft. */
  get changedOnDisk(): boolean {
    return this.draft !== null && (this.draftVersion !== this.config.settings.version || this.draftConfigDir !== this.config.configDir);
  }

  /** Takes a successful save of `sent` at `version`; a draft edited since continues from that version. */
  wrote(sent: JsonObject, version: string): void {
    this.saved = true;
    this.config = { ...this.config, settings: { ...this.config.settings, version, value: clone(sent), error: null } };

    if (this.draft !== null && JSON.stringify(this.draft) === JSON.stringify(sent)) {
      this.dropDraft();
    } else if (this.draft !== null) {
      this.draftVersion = version;
    }
  }

  /** Takes the file read again. A draft that matches the old or the new file holds no edit and is dropped; any other draft is kept, so no edit is lost. */
  refresh(config: EditorConfig): void {
    const unchanged = !this.dirty;

    this.config = config;

    if (unchanged || !this.dirty) {
      this.dropDraft();
    }
  }

  /** What the page shows from the file and draft; equal before and after a read that changes nothing there. */
  signature(): string {
    return [this.page, this.config.configDir, JSON.stringify(this.value), this.config.settings.path, this.config.settings.error].join('\n');
  }
}

/** Sorts as .NET's ordinal comparison does, by UTF-16 code unit. */
const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Create on the New page shown: the draft with the new entry and its page, or null when the name is refused, which the page then shows. */
export function createEntry(state: EditorState, value: JsonObject): { value: JsonObject; page: string } | null {
  return pageOf(state, state.page)?.create?.(state, value) ?? null;
}

/** The New page's name, kind or namespace as typed. */
export function typeNewName(state: EditorState, part: NamePart, text: string): void {
  pageOf(state, state.page)?.name?.(state, part, text);
}

/** The navigation, in the order a ticket takes: its source, its playbook, the schedules that start playbooks; then the app's own pages. */
export function nav(state: EditorState): NavCategory[] {
  return (['Work', 'App'] as const).map((label) => ({ label, entries: state.pages.filter((entry) => entry.category === label).map((entry) => entry.entry(state)) }));
}

/**
 * The bar: the file's status, a warning that settings.json changed on disk, settings warnings, the errors of a refused or blocked
 * save, whether Save and Discard show and are enabled, and whether the bar shows at all: only when it has one of these to say.
 */
interface BarView {
  shown: boolean;
  buttons: boolean;
  status: string;
  warning: string | null;
  warnings: readonly string[];
  errors: readonly string[];
  canSave: boolean;
  canDiscard: boolean;
}

export function bar(state: EditorState): BarView {
  const count = state.errors.length;
  const status = state.saving
    ? 'Saving…'
    : state.value === null
      ? 'settings.json cannot be read'
      : [...(state.dirty ? ['Unsaved changes'] : state.saved ? ['Saved'] : []), ...(count === 0 ? [] : [count === 1 ? '1 error' : `${count} errors`])].join(' · ');
  const warning = state.changedOnDisk ? 'settings.json changed on disk, so your changes cannot be saved. Discard them and open Settings again to load it.' : null;

  const buttons = state.dirty || state.changedOnDisk || state.saving;
  const shown = buttons || status !== '' || warning !== null || state.warnings.length > 0 || state.barErrors.length > 0;

  return { shown, buttons, status, warning, warnings: state.warnings, errors: state.barErrors, canSave: state.dirty && !state.changedOnDisk && !state.saving, canDiscard: (state.dirty || state.changedOnDisk) && !state.saving };
}

export function pageView(state: EditorState): PageView {
  return (pageOf(state, state.page) ?? SESSIONS).view(state, state.page);
}
