// The web page's Settings (architecture.md § Web page, PRD R54): its state, fields and pages.
import { playbookOptions, reportTools } from '@switchboard/core/reports';
import { clone, parseConfig } from '@switchboard/core/settingsRoutes';
import type { EditorConfig, Field as Declared, Issue, Json, JsonObject } from '@switchboard/core/settingsRoutes';
import { builtInSource } from '@switchboard/core/builtInSources';
import { ADHOC_SOURCE_KEYS, ALERTS_FIELDS, SCHEDULE_FIELDS, SESSIONS_FIELDS, SOURCE_FIELDS, TRIAGE_FIELDS, VOICE_FIELDS, WEB_FIELDS } from '@switchboard/core/settingsSections';

export { clone, parseConfig };
export type { EditorConfig, Json, JsonObject };

export type FieldKind = 'text' | 'integer' | 'boolean' | 'select' | 'list' | 'prompt';

export interface FieldOption {
  value: string;
  label: string;
  /** A tooltip. */
  title?: string;
}

/**
 * A setting or playbook field: `path` is a dotted path from the settings root, or a playbook field name; `help` explains
 * it, empty for none; `placeholder` is the value that applies when it is empty; `fallback` a checkbox's value when the key is absent;
 * `listDefault` a list whose default is not empty, so an absent key shows the default and an emptied list is saved as `[]`. An empty text or
 * number field shows `hint`, else "Default: <placeholder>"; `unit` follows a number field, and `required` marks a field the server needs.
 */
export interface Field {
  path: string;
  label: string;
  kind: FieldKind;
  help: string;
  placeholder?: string;
  hint?: string;
  unit?: string;
  required?: boolean;
  options?: readonly FieldOption[];
  fallback?: boolean;
  listDefault?: readonly string[];
}

/**
 * A page section; an `advanced` one starts collapsed, showing its fields' labels beside its heading. A `block` section
 * holds what Settings draws besides fields: the paired devices, or where settings.json and the config folder are.
 */
export interface Section {
  heading: string;
  fields: readonly Field[];
  advanced?: boolean;
  block?: 'devices' | 'file';
}

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A value's JSON text, `undefined` for an absent one, to compare two values. */
export const json = (value: Json | undefined): string => (value === undefined ? 'undefined' : JSON.stringify(value));

export const SEGMENT = /^[a-z0-9][a-z0-9-]*$/;

/** The value at a dotted path; undefined when any part is missing. */
export function getAt(root: Json | undefined, path: string): Json | undefined {
  let node: Json | undefined = root;

  for (const key of path.split('.')) {
    node = isObject(node) && Object.hasOwn(node, key) ? node[key] : undefined;
  }

  return node;
}

/** A copy of `root` with `path` set, or removed when `value` is undefined; intermediate objects are created. */
export function setAt(root: JsonObject, path: string, value: Json | undefined): JsonObject {
  const copy = clone(root);
  const keys = path.split('.');
  let parent: JsonObject = copy;

  for (const key of keys.slice(0, -1)) {
    const child = parent[key];

    if (isObject(child)) {
      parent = child;
    } else {
      const created: JsonObject = {};

      parent[key] = created;
      parent = created;
    }
  }

  const last = keys[keys.length - 1]!;

  if (value === undefined) {
    delete parent[last];
  } else {
    parent[last] = clone(value);
  }

  return copy;
}

/** Reads a settings field's input; undefined removes the key, so the default applies. Text that is not a number is kept, so the check names the field. */
export function readField(kind: FieldKind, input: string, checked = false, keepEmpty = false): Json | undefined {
  const trimmed = input.trim();

  switch (kind) {
    case 'boolean':
      return checked;
    case 'integer':
      return trimmed === '' ? undefined : /^-?\d+$/.test(trimmed) && Number.isSafeInteger(Number(trimmed)) ? Number(trimmed) : input;
    case 'list': {
      const lines = input.split('\n').map((line) => line.trim()).filter((line) => line !== '');

      return lines.length === 0 && !keepEmpty ? undefined : lines;
    }
    default:
      return input === '' ? undefined : input;
  }
}

/** The choices for a select, keeping a configured value that is not among them. */
export function withCurrent(options: readonly FieldOption[], current: Json | undefined): FieldOption[] {
  return typeof current === 'string' && current !== '' && !options.some((option) => option.value === current) ? [...options, { value: current, label: `${current} (missing)` }] : [...options];
}

/** A provider's name as the server gives it, else its ID. */
const providerName = (state: EditorState, provider: string): string => state.config.providerLabels[provider] || provider;

/** The agent sessions run in when `sessions.provider` is unset: the server's first provider. */
const defaultProvider = (state: EditorState): string | undefined => state.config.providers[0];

type ProviderPlace = 'card' | 'programs' | 'experiments';

/** Where Settings puts a provider's field: on its Sessions card, or for a rarely changed one on Advanced, a path under Programs and the rest under Experiments. */
const placeOf = (entry: Declared): ProviderPlace => (entry.advanced !== true ? 'card' : entry.type === 'path' ? 'programs' : 'experiments');

/** The fields the providers declare for `place`, in the server's order of providers. */
const providerFields = (state: EditorState, place: ProviderPlace, provider?: string): Field[] =>
  (provider === undefined ? state.config.providers : [provider]).flatMap((id) => (state.config.providerSettings[id]?.fields ?? []).filter((entry) => placeOf(entry) === place).map((entry) => declaredField(entry, `sessions.${entry.key}`)));

/** The page Settings opens on, and shows after a page's own entry is removed. */
export const SESSIONS_PAGE = 'sessions';

/** One playbook's check error, as its page shows it: without the `playbooks.<name>: ` it starts with, and at the key it names, or none. */
export interface PlaybookIssue {
  key: string | null;
  message: string;
}

export class EditorState {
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

  constructor(public config: EditorConfig) {}

  /** The playbook being created on the New playbook page; `touched` once Create was pressed, so an empty name shows its error. */
  newPlaybook: NewPlaybook = emptyNewPlaybook();

  /** A playbook's entry as the file holds it. */
  fileEntry(name: string): Json | undefined {
    const playbooks = isObject(this.config.settings.value) ? this.config.settings.value['playbooks'] : undefined;

    return isObject(playbooks) && Object.hasOwn(playbooks, name) ? playbooks[name] : undefined;
  }

  playbookDirty(name: string): boolean {
    const file = isObject(this.config.settings.value) ? this.config.settings.value['playbooks'] : undefined;
    const onDisk = isObject(file) && Object.hasOwn(file, name) ? JSON.stringify(file[name]) : 'absent';
    const drafted = this.hasPlaybook(name) ? JSON.stringify(this.playbookEntry(name) ?? null) : 'absent';

    return this.draft !== null && drafted !== onDisk;
  }

  /** The playbooks of a namespace, sorted. */
  namespacePlaybooks(space: string): string[] {
    return this.playbookNames.filter((name) => name.split(':')[0] === space);
  }

  /** The name typed on the New schedule page, and whether Create was pressed, so an empty name shows its error. */
  newSchedule = { name: '', touched: false };

  /** The schedule names in the settings being edited, in file order. */
  get scheduleNames(): string[] {
    const schedules = this.value?.['schedules'];

    return isObject(schedules) ? Object.keys(schedules) : [];
  }

  /** Why the new schedule's name cannot be used, or null. */
  get newScheduleError(): string | null {
    const name = this.newSchedule.name.trim();

    if (!SEGMENT.test(name)) {
      return 'The name must be lowercase letters, digits and hyphens.';
    }

    const value = this.value;

    if (value === null || (value['schedules'] !== undefined && !isObject(value['schedules']))) {
      return 'settings.json must hold an object with a schedules object.';
    }

    return this.scheduleNames.includes(name) ? `A schedule named ${name} already exists.` : null;
  }

  /** The last check's errors. */
  get errors(): Issue[] {
    return this.issues.filter((issue) => issue.scope !== 'warning');
  }

  /** The last check's warnings, one for each retired setting the draft still holds. */
  get warnings(): string[] {
    return this.issues.filter((issue) => issue.scope === 'warning').map((issue) => issue.message);
  }

  /** The check errors of one playbook, each without the `playbooks.<name>: ` it starts with, and the key it names, or null. */
  playbookIssues(name: string): PlaybookIssue[] {
    const path = `playbooks.${name}`;
    const prefix = `${path}: `;

    return this.errors
      .filter((issue) => issue.scope === 'playbook' && (issue.path === path || issue.path.startsWith(`${path}.`)))
      .map((issue) => ({ key: issue.path === path ? null : issue.path.slice(path.length + 1), message: issue.message.startsWith(prefix) ? issue.message.slice(prefix.length) : issue.message }));
  }

  /** The check errors of one playbook, as {@link playbookIssues} words them. */
  playbookErrors(name: string): string[] {
    return this.playbookIssues(name).map((issue) => issue.message);
  }

  /** Why the new playbook's name cannot be used, or null. */
  get newNameError(): string | null {
    if (!SEGMENT.test(this.newPlaybook.namespace.trim()) || !SEGMENT.test(this.newPlaybook.name.trim())) {
      return 'Namespace and name must be lowercase letters, digits and hyphens.';
    }

    const value = this.value;

    if (value === null || (value['playbooks'] !== undefined && !isObject(value['playbooks']))) {
      return 'settings.json must hold an object with a playbooks object.';
    }

    const full = newPlaybookName(this.newPlaybook);

    return this.hasPlaybook(full) ? `A playbook named ${full} already exists.` : null;
  }

  /** The check errors that belong to no playbook in the draft, which the settings pages place. */
  get settingsErrors(): Issue[] {
    const paths = this.playbookNames.map((name) => `playbooks.${name}`);

    return this.errors.filter((issue) => issue.scope !== 'playbook' || !paths.some((path) => issue.path === path || issue.path.startsWith(`${path}.`)));
  }

  /** The New source page's kind: the one chosen, else the first the server offers. */
  get newSourceKind(): string {
    return this.newSource.kind !== '' ? this.newSource.kind : (this.config.sourceKinds[0] ?? '');
  }

  /** The playbook names in the settings being edited, sorted. */
  get playbookNames(): string[] {
    const playbooks = this.value?.['playbooks'];

    return isObject(playbooks) ? Object.keys(playbooks).sort(ordinal) : [];
  }

  playbookEntry(name: string): Json | undefined {
    const playbooks = this.value?.['playbooks'];

    return isObject(playbooks) && Object.hasOwn(playbooks, name) ? playbooks[name] : undefined;
  }

  hasPlaybook(name: string): boolean {
    const playbooks = this.value?.['playbooks'];

    return isObject(playbooks) && Object.hasOwn(playbooks, name);
  }

  /** A playbook's fields, or null when it is absent or its entry cannot be read. */
  playbookValue(name: string): PlaybookFields | null {
    return this.hasPlaybook(name) ? readPlaybook(this.playbookEntry(name)).fields : null;
  }

  /** The namespaces of the playbooks, sorted. */
  get namespaces(): string[] {
    return [...new Set(this.playbookNames.map((name) => name.split(':')[0]!))];
  }

  /** The source names in the settings being edited, in file order. */
  get sourceNames(): string[] {
    const sources = this.value?.['sources'];

    return isObject(sources) ? Object.keys(sources) : [];
  }

  /** Why the new source's name cannot be used, or null. */
  get newSourceError(): string | null {
    const name = this.newSource.name.trim();

    if (!SEGMENT.test(name)) {
      return 'The name must be lowercase letters, digits and hyphens.';
    }

    if (builtInSource(name) !== null) {
      return `${name} names Switchboard's own tickets; choose another name.`;
    }

    const value = this.value;

    if (value === null || (value['sources'] !== undefined && !isObject(value['sources']))) {
      return 'settings.json must hold an object with a sources object.';
    }

    return this.sourceNames.includes(name) ? `A source named ${name} already exists.` : null;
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
export const ordinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A task playbook entry of settings.json's `playbooks` object. */
export interface TaskPlaybookFields {
  kind: 'task';
  description: string;
  autoStart: boolean;
  requiresWorktree: boolean;
  permissionMode: string | null;
  model: string | null;
  workdir: string;
  reports: string[];
  approvalSends: boolean;
  returnOf: string[];
  template: string;
  provider: string | null;
  focus: string | null;
}

/** A triage playbook entry: the classifier's instructions, which the server reads without the task keys. */
export interface TriagePlaybookFields {
  kind: 'triage';
  description: string;
  rates: boolean;
  template: string;
}

/** A playbook whose `kind`, `written`, the server does not know: its page shows the fields every playbook has, so the kind can be fixed. */
export interface UnknownKindPlaybookFields {
  kind: 'unknown';
  written: string;
  description: string;
  template: string;
}

export type PlaybookFields = TaskPlaybookFields | TriagePlaybookFields | UnknownKindPlaybookFields;

export const EMPTY_PLAYBOOK: TaskPlaybookFields = { description: '', kind: 'task', autoStart: false, requiresWorktree: false, permissionMode: null, model: null, workdir: 'worktree', reports: [], approvalSends: false, returnOf: [], template: '', provider: null, focus: null };

/** The New playbook page's namespace, name and playbook, and whether Create was pressed. */
export interface NewPlaybook {
  namespace: string;
  name: string;
  playbook: PlaybookFields;
  touched: boolean;
}

export const emptyNewPlaybook = (): NewPlaybook => ({ namespace: '', name: '', playbook: EMPTY_PLAYBOOK, touched: false });

export const newPlaybookName = (draft: NewPlaybook): string => `${draft.namespace.trim()}:${draft.name.trim()}`;

/** The reports a task session can send, as checkbox labels and tooltips, in the order the page writes them. */
export const REPORT_FIELDS: ReadonlyArray<{ kind: string; label: string; help: string }> = playbookOptions(reportTools());

/** The reports a task playbook can list. */
export const REPORT_KINDS = REPORT_FIELDS.map((report) => report.kind);

export const AUTO_START_HELP = 'Start the session after triage, unless nothing is newer than the ticket’s earlier work item. When off, the work item waits in Unstarted for you to start it.';
export const REQUIRES_WORKTREE_HELP = 'Run the source’s setup prompt first when the ticket has no worktree.';
export const FOCUS_HELP = 'The page an item window opens for this playbook’s work, at the earliest comment there that asks for it.';
export const RETURN_OF_HELP = 'One playbook per line, such as dev:review-pr for dev:review-pr-followup. Returned also counts the ticket’s earlier work items with these playbooks.';
export const APPROVAL_SENDS_HELP = 'Approve posts or pushes the session’s work. When off, you send it yourself, such as by pasting a reply, and Approve finishes up.';
export const RATES_HELP = 'Triage stores immediacy and severity, which these instructions must define. When off, it stores neither.';
export const REPO_ROOT_HELP = 'The session always runs in the source’s repo root. When off, it runs in the ticket’s worktree, else the repo root.';

/** Every field of its kind with its value, in one order, for reading one by key and comparing playbooks. */
export function playbookJson(playbook: PlaybookFields): JsonObject {
  if (playbook.kind === 'triage') {
    return { description: playbook.description, kind: playbook.kind, rates: playbook.rates, template: playbook.template };
  }

  if (playbook.kind === 'unknown') {
    return { description: playbook.description, kind: playbook.written, template: playbook.template };
  }

  return {
    description: playbook.description,
    kind: playbook.kind,
    autoStart: playbook.autoStart,
    requiresWorktree: playbook.requiresWorktree,
    permissionMode: playbook.permissionMode,
    model: playbook.model,
    workdir: playbook.workdir,
    reports: [...playbook.reports],
    approvalSends: playbook.approvalSends,
    returnOf: [...playbook.returnOf],
    focus: playbook.focus,
    provider: playbook.provider,
    template: playbook.template,
  };
}

/** Whether two playbooks have the same fields. */
export const samePlaybook = (a: PlaybookFields, b: PlaybookFields | null): boolean => b !== null && JSON.stringify(playbookJson(a)) === JSON.stringify(playbookJson(b));

/** The entry the page writes: defaults left out, except `autoStart` and `requiresWorktree` on a task playbook, in `PLAYBOOK_KEYS` order. */
export function playbookEntry(playbook: PlaybookFields): JsonObject {
  if (playbook.kind === 'triage') {
    return { description: playbook.description, kind: playbook.kind, ...(playbook.rates ? { rates: true } : {}), template: playbook.template };
  }

  if (playbook.kind === 'unknown') {
    return playbookJson(playbook);
  }

  const entry: JsonObject = { description: playbook.description, autoStart: playbook.autoStart, requiresWorktree: playbook.requiresWorktree };

  if (playbook.workdir !== 'worktree') {
    entry['workdir'] = playbook.workdir;
  }

  if (playbook.reports.length > 0) {
    entry['reports'] = [...playbook.reports];
  }

  if (playbook.approvalSends) {
    entry['approvalSends'] = true;
  }

  if (playbook.returnOf.length > 0) {
    entry['returnOf'] = [...playbook.returnOf];
  }

  if (playbook.focus !== null) {
    entry['focus'] = playbook.focus;
  }

  if (playbook.provider !== null) {
    entry['provider'] = playbook.provider;
  }

  if (playbook.permissionMode !== null) {
    entry['permissionMode'] = playbook.permissionMode;
  }

  if (playbook.model !== null) {
    entry['model'] = playbook.model;
  }

  entry['template'] = playbook.template;
  return entry;
}

/** A playbook with one field changed from its input; a field of the other kind changes nothing. */
export function applyPlaybookField(playbook: PlaybookFields, key: string, input: string, checked = false): PlaybookFields {
  switch (key) {
    case 'description':
      return { ...playbook, description: input };
    case 'template':
      return { ...playbook, template: input };
    case 'kind':
      // A playbook of the other kind keeps its description and prompt; the server reads none of the old kind's keys.
      return input === playbook.kind ? playbook : input === 'triage' ? { kind: 'triage', description: playbook.description, rates: false, template: playbook.template } : { ...EMPTY_PLAYBOOK, description: playbook.description, template: playbook.template };
  }

  if (playbook.kind === 'triage') {
    return key === 'rates' ? { ...playbook, rates: checked } : playbook;
  }

  if (playbook.kind === 'unknown') {
    return playbook;
  }

  if (key.startsWith('reports.') && REPORT_KINDS.includes(key.slice('reports.'.length))) {
    const kind = key.slice('reports.'.length);
    const listed = [...playbook.reports.filter((report) => report !== kind), ...(checked ? [kind] : [])];
    const reports = REPORT_KINDS.filter((report) => listed.includes(report));

    // The server accepts approvalSends only beside the approval report, so the draft drops it with the report.
    return { ...playbook, reports, approvalSends: playbook.approvalSends && reports.includes('approval') };
  }

  const orNull = (text: string): string | null => (text === '' ? null : text);

  switch (key) {
    case 'autoStart':
      return { ...playbook, autoStart: checked };
    case 'requiresWorktree':
      return { ...playbook, requiresWorktree: checked };
    case 'approvalSends':
      return { ...playbook, approvalSends: checked };
    case 'provider':
      return { ...playbook, provider: orNull(input) };
    case 'focus':
      return { ...playbook, focus: orNull(input) };
    case 'permissionMode':
      return { ...playbook, permissionMode: orNull(input) };
    case 'model':
      return { ...playbook, model: orNull(input) };
    case 'returnOf':
      return { ...playbook, returnOf: [...new Set(input.split(/[\n,]/).map((line) => line.trim()).filter((line) => line !== ''))] };
    case 'workdir':
      return { ...playbook, workdir: input === 'repoRoot' ? 'repoRoot' : 'worktree' };
    default:
      return playbook;
  }
}

/** A column of a namespace's playbook table: a playbook field path, its header and tooltip, and the header it sits under. */
export interface TableColumn {
  path: string;
  label: string;
  help: string;
  group: string | null;
}

export interface TableCell {
  checked: boolean;
  enabled: boolean;
}

/** The checkbox columns of a namespace's playbook table: the task columns when it has a task playbook, Rates when it has a triage one. */
export function tableColumns(playbooks: readonly PlaybookFields[]): TableColumn[] {
  const kinds = new Set(playbooks.map((playbook) => playbook.kind));
  const columns: TableColumn[] = [];

  if (kinds.has('task')) {
    columns.push({ path: 'autoStart', label: 'Auto', help: AUTO_START_HELP, group: 'Start' });
    columns.push({ path: 'requiresWorktree', label: 'Needs worktree', help: REQUIRES_WORKTREE_HELP, group: 'Start' });

    for (const report of REPORT_FIELDS) {
      columns.push({ path: `reports.${report.kind}`, label: report.label, help: report.help, group: 'Reports' });

      if (report.kind === 'approval') {
        columns.push({ path: 'approvalSends', label: 'Sends', help: APPROVAL_SENDS_HELP, group: 'Reports' });
      }
    }

    columns.push({ path: 'workdir', label: 'Repo root', help: REPO_ROOT_HELP, group: null });
  }

  if (kinds.has('triage')) {
    columns.push({ path: 'rates', label: 'Rates', help: RATES_HELP, group: null });
  }

  return columns;
}

/** A playbook field's value; a `reports.<kind>` field is whether a task playbook lists that report. */
export function playbookFieldValue(playbook: PlaybookFields, path: string): Json | undefined {
  return path.startsWith('reports.') ? playbook.kind === 'task' && playbook.reports.includes(path.slice('reports.'.length)) : playbookJson(playbook)[path];
}

/** A playbook's checkbox in a table column, or null when the column does not apply to its kind. Sends is enabled only with Approval. */
export function tableCell(playbook: PlaybookFields, path: string): TableCell | null {
  if (playbook.kind === 'triage') {
    return path === 'rates' ? { checked: playbook.rates, enabled: true } : null;
  }

  if (playbook.kind === 'unknown' || path === 'rates') {
    return null;
  }

  if (path === 'workdir') {
    return { checked: playbook.workdir === 'repoRoot', enabled: true };
  }

  if (path === 'approvalSends') {
    return { checked: playbook.approvalSends, enabled: playbook.reports.includes('approval') };
  }

  return { checked: playbookFieldValue(playbook, path) === true, enabled: true };
}

/** A playbook with a table checkbox changed; Repo root sets the working directory. */
export const applyPlaybookCell = (playbook: PlaybookFields, path: string, checked: boolean): PlaybookFields =>
  path === 'workdir' ? applyPlaybookField(playbook, 'workdir', checked ? 'repoRoot' : 'worktree') : applyPlaybookField(playbook, path, '', checked);

/** The keys of a playbook entry, which the server accepts and the page has fields for, in the order it writes them. */
export const PLAYBOOK_KEYS = ['description', 'kind', 'autoStart', 'requiresWorktree', 'workdir', 'reports', 'approvalSends', 'returnOf', 'focus', 'rates', 'provider', 'permissionMode', 'model', 'template'];

/**
 * An entry's fields, or null and why it cannot be read: it is not an object, has a key the server does not know, or a key has the wrong JSON
 * type. Absent and null keys take their defaults; a triage playbook's task keys, which the server ignores, are left out.
 */
export function readPlaybook(node: Json | undefined): { fields: PlaybookFields | null; error: string | null } {
  if (!isObject(node)) {
    return { fields: null, error: 'A playbook must be an object.' };
  }

  const unknown = Object.keys(node).filter((key) => !PLAYBOOK_KEYS.includes(key));

  if (unknown.length > 0) {
    return { fields: null, error: `Unknown keys: ${unknown.join(', ')}.` };
  }

  let error: string | null = null;
  const textOf = (key: string): string | null => {
    const value = node[key];

    if (value === undefined || value === null) {
      return null;
    }

    if (typeof value === 'string') {
      return value;
    }

    error ??= `${key} must be a string.`;
    return null;
  };
  const flag = (key: string): boolean => {
    const value = node[key];

    if (value === undefined || value === null) {
      return false;
    }

    if (typeof value === 'boolean') {
      return value;
    }

    error ??= `${key} must be true or false.`;
    return false;
  };
  const list = (key: string): string[] => {
    const value = node[key];

    if (value === undefined || value === null) {
      return [];
    }

    if (Array.isArray(value) && value.every((entry) => typeof entry === 'string')) {
      return value as string[];
    }

    error ??= `${key} must be a list of strings.`;
    return [];
  };
  const kind = textOf('kind') ?? 'task';
  const task: TaskPlaybookFields = {
    kind: 'task',
    description: textOf('description') ?? '',
    autoStart: flag('autoStart'),
    requiresWorktree: flag('requiresWorktree'),
    permissionMode: textOf('permissionMode'),
    model: textOf('model'),
    workdir: textOf('workdir') ?? 'worktree',
    reports: list('reports'),
    approvalSends: flag('approvalSends'),
    returnOf: list('returnOf'),
    template: textOf('template') ?? '',
    provider: textOf('provider'),
    focus: textOf('focus'),
  };
  const rates = flag('rates');

  const base = { description: task.description, template: task.template };

  return error !== null ? { fields: null, error } : { fields: kind === 'task' ? task : kind === 'triage' ? { kind, ...base, rates } : { kind: 'unknown', written: kind, ...base }, error: null };
}

/** A playbook page's fields; what shows depends on its kind, its reports and its agent. */
export function playbookFields(state: EditorState, playbook: PlaybookFields): Field[] {
  const fields: Field[] = [
    { path: 'description', label: 'Description', kind: 'text', help: 'Tells triage when to choose this playbook. One line.' },
    {
      path: 'kind',
      label: 'Kind',
      kind: 'select',
      help: 'A triage playbook holds a source’s classifier instructions and is never chosen for work.',
      options: [
        { value: 'task', label: 'task' },
        { value: 'triage', label: 'triage' },
      ],
    },
  ];

  if (playbook.kind === 'triage') {
    fields.push({ path: 'rates', label: 'Rates importance', kind: 'boolean', help: RATES_HELP });
    fields.push({ path: 'template', label: 'Classifier instructions', kind: 'prompt', help: 'The classifier’s system prompt. {{playbooks}} inserts the task playbooks as “- name: description” lines; without it, triage appends them.' });
    return fields;
  }

  const prompt: Field = {
    path: 'template',
    label: 'Prompt',
    kind: 'prompt',
    help: `Variables: ${state.config.templateVariables.map((name) => `{{${name}}}`).join(' ')}. Switchboard adds the commands for the checked reports, with stage and link.`,
  };

  if (playbook.kind === 'unknown') {
    return [...fields, prompt];
  }

  const setting = (path: string): string | null => {
    const value = getAt(state.value ?? undefined, path);

    return typeof value === 'string' && value !== '' ? value : null;
  };
  const fallback = setting('sessions.provider') ?? defaultProvider(state) ?? '';
  const runs = playbook.provider ?? fallback;
  // The agent's own settings give the mode and model a playbook that sets none runs with; an agent the server does not offer has none.
  const declared = state.config.providerSettings[runs];
  const modeField = declared?.fields.find((entry) => entry.key === declared.launch.permissionMode);
  const mode = (declared === undefined ? null : setting(`sessions.${declared.launch.permissionMode}`)) ?? (typeof modeField?.default === 'string' ? modeField.default : '');
  const model = declared === undefined ? null : setting(`sessions.${declared.launch.model}`);
  const modes = declared?.permissionModes ?? [];

  // Each on/off setting is a switch row with its description, as on every other page.
  fields.push({ path: 'autoStart', label: 'Start automatically', kind: 'boolean', help: AUTO_START_HELP });
  fields.push({ path: 'requiresWorktree', label: 'Needs a worktree', kind: 'boolean', help: REQUIRES_WORKTREE_HELP });
  fields.push(...REPORT_FIELDS.map((report): Field => ({ path: `reports.${report.kind}`, label: report.label, kind: 'boolean', help: report.help })));

  if (playbook.reports.includes('approval')) {
    fields.push({ path: 'approvalSends', label: 'Approve sends the work', kind: 'boolean', help: APPROVAL_SENDS_HELP });
  }

  fields.push({
    path: 'workdir',
    label: 'Working directory',
    kind: 'select',
    help: '',
    options: [
      { value: 'worktree', label: 'The ticket’s worktree, else the repo root' },
      { value: 'repoRoot', label: 'Always the source’s repo root' },
    ],
  });
  fields.push({
    path: 'provider',
    label: 'Agent',
    kind: 'select',
    help: 'The agent this playbook’s sessions run in.',
    options: withCurrent([{ value: '', label: `From Sessions: ${providerName(state, fallback)}` }, ...state.config.providers.map((entry) => ({ value: entry, label: providerName(state, entry) }))], playbook.provider ?? undefined),
  });
  fields.push({
    path: 'permissionMode',
    label: 'Permission mode',
    kind: 'select',
    help: modeField?.help ?? '',
    options: withCurrent([{ value: '', label: `From Sessions: ${mode}` }, ...modes.map((entry) => ({ value: entry, label: entry }))], playbook.permissionMode ?? undefined),
  });
  fields.push({ path: 'model', label: 'Model', kind: 'text', help: '', hint: `From Sessions: ${model ?? `${providerName(state, runs)}’s default`}` });
  fields.push({ path: 'returnOf', label: 'Return of', kind: 'list', help: RETURN_OF_HELP });
  fields.push({
    path: 'focus',
    label: 'Focus page',
    kind: 'select',
    help: FOCUS_HELP,
    options: withCurrent(
      [
        { value: '', label: 'Any page' },
        { value: 'ticket', label: 'The ticket' },
        { value: 'pr', label: 'The pull request' },
      ],
      playbook.focus ?? undefined,
    ),
  });
  fields.push(prompt);
  return fields;
}

/** A section's declared field at `key` as the editor draws it at `prefix.key`; a schedule's `day` is found by its `type` too. */
const declaredAt = (fields: readonly Declared[], prefix: string, key: string, type?: Declared['type']): Field =>
  declaredField(fields.find((entry) => entry.key === key && (type === undefined || entry.type === type))!, `${prefix}.${key}`);

/** The Sessions page: how playbook and ad-hoc sessions run, by default and for each agent. */
export function sessionsFields(state: EditorState): Section[] {
  const providers = state.config.providers.map((provider) => ({ value: provider, label: providerName(state, provider) }));
  const fallback = defaultProvider(state);

  return [
    {
      heading: 'All agents',
      fields: [
        { ...declaredAt(SESSIONS_FIELDS, 'sessions', 'provider'), ...(fallback === undefined ? {} : { placeholder: fallback }), options: providers },
        declaredAt(SESSIONS_FIELDS, 'sessions', 'concurrency'),
      ],
    },
    ...state.config.providers.map((provider) => ({ heading: providerName(state, provider), fields: providerFields(state, 'card', provider) })),
  ];
}

/** The Triage page: the classifier that chooses each new ticket's playbook. */
export function triageFields(): Section[] {
  return [
    { heading: 'Classifier', fields: [declaredAt(TRIAGE_FIELDS, 'triage', 'model'), declaredAt(TRIAGE_FIELDS, 'triage', 'concurrency')] },
    { heading: 'Advanced', advanced: true, fields: [declaredAt(TRIAGE_FIELDS, 'triage', 'timeoutSeconds')] },
  ];
}

/** The Alerts and display page: where needs-you alerts show, how conversations show replies and message times, and how diffs show on every page. */
export function displayFields(): Section[] {
  return [
    { heading: 'Notifications', fields: [declaredAt(ALERTS_FIELDS, 'alerts', 'surface'), declaredAt(VOICE_FIELDS, 'voice', 'needsYouSound')] },
    { heading: 'Conversations', fields: [declaredAt(WEB_FIELDS, 'web', 'messageTimes'), declaredAt(VOICE_FIELDS, 'voice', 'briefReplies')] },
    { heading: 'Diffs', fields: [declaredAt(WEB_FIELDS, 'web', 'diffLayout'), declaredAt(WEB_FIELDS, 'web', 'diffWrap')] },
  ];
}

/** The Devices page (architecture.md § Remote access): the paired devices, which Settings draws, then remote access. */
export function devicesFields(): Section[] {
  return [
    { heading: 'Paired devices', block: 'devices', fields: [] },
    { heading: 'Remote access', fields: [declaredAt(WEB_FIELDS, 'web', 'tailscale')] },
    { heading: 'Advanced', advanced: true, fields: [declaredAt(WEB_FIELDS, 'web', 'remoteHosts'), declaredAt(WEB_FIELDS, 'web', 'remoteLogins')] },
  ];
}

/** The Advanced page: experiments, the programs Switchboard runs, a developer's setting, and where settings.json is. */
export function advancedFields(state: EditorState): Section[] {
  return [
    { heading: 'Experiments', fields: [...providerFields(state, 'experiments'), declaredAt(WEB_FIELDS, 'web', 'iframeBrowser')] },
    { heading: 'Programs', fields: [...providerFields(state, 'programs'), declaredAt(SESSIONS_FIELDS, 'sessions', 'nodePath'), declaredAt(SESSIONS_FIELDS, 'sessions', 'installHooks')] },
    { heading: 'Settings file', block: 'file', fields: [] },
  ];
}

/** A source kind's name as the server gives it, else the kind. */
export const sourceLabel = (kind: string, config?: EditorConfig): string => config?.sourceLabels?.[kind] ?? kind;

/** The settings every source has; a change of kind keeps only these, because each plugin rejects another's keys. */
export const COMMON_SOURCE_KEYS = SOURCE_FIELDS.map((entry) => entry.key);

/** A source's `kind`, or its name when it sets none (PRD R3). */
export function sourceKind(settings: Json | undefined | null, name: string): string {
  const kind = getAt(settings ?? undefined, `sources.${name}.kind`);

  return typeof kind === 'string' && kind !== '' ? kind : name;
}

/** A source's title: its kind's label, such as GitHub, or for a source named apart from its kind, the name and that label. */
export function sourceTitle(state: EditorState, name: string): string {
  const kind = sourceKind(state.value, name);

  return kind === name ? sourceLabel(name, state.config) : `${name} (${sourceLabel(kind, state.config)})`;
}

/**
 * A declared setting as the editor's field: a default shows in an empty field, or is a checkbox's state or a list's lines. A select's choices
 * take their declared labels, with the one that leaves the key unset first.
 */
function declaredField(entry: Declared, path: string): Field {
  // parseConfig leaves out a map, which the editor does not draw.
  const kind = entry.type === 'path' ? 'text' : (entry.type as FieldKind);
  const field: Field = { path, label: entry.label, kind, help: typeof entry.help === 'string' ? entry.help : '' };
  const given = entry.default;

  if (entry.type === 'boolean') {
    return { ...field, fallback: given === true };
  }

  const shown = (typeof given === 'string' && given !== '') || typeof given === 'number' ? String(given) : undefined;
  const hint = entry.hint;
  const labels: Record<string, unknown> = isObject(entry.optionLabels) ? entry.optionLabels : {};
  const labelOf = (option: string): string => (typeof labels[option] === 'string' ? labels[option] : option);
  const unset = typeof labels[''] === 'string' ? [{ value: '', label: labels[''] }] : [];

  return {
    ...field,
    ...(Array.isArray(given) ? { listDefault: given.filter((line): line is string => typeof line === 'string') } : {}),
    ...(typeof shown === 'string' ? { placeholder: shown } : {}),
    ...(typeof hint === 'string' ? { hint } : {}),
    ...(typeof entry.unit === 'string' ? { unit: entry.unit } : {}),
    ...(entry.type === 'select' && Array.isArray(entry.options) ? { options: [...unset, ...entry.options.map((option) => ({ value: option, label: labelOf(option) }))] } : {}),
  };
}

/**
 * A source's page: its kind's own fields under Connection and Advanced, and the keys every source has, with the kind under Advanced, since it
 * rarely changes once the source works. `sources.adhoc` offers only the keys it holds.
 */
export function sourceFields(state: EditorState, name: string): Section[] {
  const path = `sources.${name}`;
  const value = state.value ?? undefined;
  const adhoc = builtInSource(name)?.sourcesEntry === 'adhoc-root';
  const offered = adhoc ? ADHOC_SOURCE_KEYS : COMMON_SOURCE_KEYS;
  const common = (key: string): Field => declaredAt(SOURCE_FIELDS, path, key);
  const triage = state.playbookNames.filter((entry) => state.playbookValue(entry)?.kind === 'triage').map((entry) => ({ value: entry, label: entry }));
  const choices: Readonly<Record<string, Partial<Field>>> = {
    kind: { kind: 'select', options: withCurrent([{ value: '', label: `Same as the name (${name})` }, ...state.config.sourceKinds.map((entry) => ({ value: entry, label: sourceLabel(entry, state.config) }))], getAt(value, `${path}.kind`)) },
    namespace: { kind: 'select', options: withCurrent([{ value: '', label: 'Every namespace' }, ...state.namespaces.map((entry) => ({ value: entry, label: entry }))], getAt(value, `${path}.namespace`)) },
    triagePlaybook: { kind: 'select', options: withCurrent([{ value: '', label: 'None' }, ...triage], getAt(value, `${path}.triagePlaybook`)) },
    setupPrompt: { kind: 'prompt' },
  };
  const fields = (keys: readonly string[]): Field[] => keys.filter((key) => offered.includes(key)).map((key) => ({ ...common(key), ...choices[key] }));
  const kind = sourceKind(value, name);
  // The ad-hoc source has no kind, so a kind the file gives it, which the check refuses, adds no fields.
  const options = (adhoc ? [] : (state.config.sourceFields?.[kind] ?? [])).map((entry) => ({ field: declaredField(entry, `${path}.${entry.key}`), advanced: entry.advanced === true }));
  const plain = options.filter((entry) => !entry.advanced).map((entry) => entry.field);
  const advanced = [...fields(['kind']), ...options.filter((entry) => entry.advanced).map((entry) => entry.field)];
  const sections: Section[] = plain.length > 0 ? [{ heading: 'Connection', fields: plain }] : [];

  sections.push({ heading: 'Work', fields: fields(['repoRoot', 'namespace', 'triagePlaybook', 'setupPrompt', 'explorerFolders', 'pollIntervalSeconds']) });

  if (advanced.length > 0) {
    sections.push({ heading: 'Advanced', fields: advanced, advanced: true });
  }

  return sections;
}

/** A schedule's fields (PRD R82); the day and time show only for the period that uses them. */
export function scheduleFields(state: EditorState, name: string): Section[] {
  const path = `schedules.${name}`;
  const value = state.value ?? undefined;
  const period = getAt(value, `${path}.every`);
  const every = typeof period === 'string' ? period : '';
  const tasks = state.playbookNames.filter((entry) => state.playbookValue(entry)?.kind === 'task').map((entry) => ({ value: entry, label: entry }));
  const fields: Field[] = [
    { ...declaredAt(SCHEDULE_FIELDS, path, 'playbook'), kind: 'select', required: true, options: withCurrent([{ value: '', label: 'None' }, ...tasks], getAt(value, `${path}.playbook`)) },
    { ...declaredAt(SCHEDULE_FIELDS, path, 'repoRoot'), required: true },
    declaredAt(SCHEDULE_FIELDS, path, 'every'),
  ];

  if (every === 'week') {
    const day = declaredAt(SCHEDULE_FIELDS, path, 'day', 'select');

    fields.push({ ...day, required: true, options: withCurrent(day.options ?? [], getAt(value, `${path}.day`)) });
  } else if (every === 'month') {
    fields.push({ ...declaredAt(SCHEDULE_FIELDS, path, 'day', 'integer'), required: true });
  }

  if (every !== '') {
    fields.push({ ...declaredAt(SCHEDULE_FIELDS, path, 'at'), required: true });
  }

  return [{ heading: 'Schedule', fields }];
}

/**
 * A settings page, or a list of pages such as Sources, in the navigation's order (PRD R54). A list's pages are its entries' pages, such as
 * `source:<name>`, and its New pages.
 */
interface SettingsPage {
  category: 'Work' | 'App';
  /** Its page, or a list's navigation group. */
  key: string;
  /** Whether it shows `page`. */
  holds(page: string): boolean;
  /** Its navigation entry: an item, or a list's group. */
  entry(state: EditorState): NavEntry;
  /** The pages it offers whose fields show settings errors; none for the playbooks, whose pages place their own. */
  pages?(state: EditorState): string[];
  view(state: EditorState, page: string): PageView;
  /** A page's settings sections; none for a page that edits no setting by path, such as a playbook's. */
  sections?(state: EditorState, page: string): Section[];
  /**
   * The parts of settings.json a page edits, by which the navigation marks it unsaved, where they are not its fields' keys: a source's or
   * schedule's whole entry, keys the page has no field for included. Its fields' keys otherwise, since pages such as Sessions and Advanced
   * share the `sessions` object.
   */
  paths?(state: EditorState, page: string): string[];
  /** Whether a page has unsaved changes, and errors, where its paths and fields do not say, as for a namespace's playbooks. */
  dirty?(state: EditorState, page: string): boolean;
  errors?(state: EditorState, page: string): boolean;
  /** The sections of settings.json whose errors on no field, such as `web` holding no object, show on its page. */
  owns?: readonly string[];
  /** Create on its New page: the draft with the new entry and the page to open, or null when the name is refused, which then shows why. */
  create?(state: EditorState, value: JsonObject): { value: JsonObject; page: string } | null;
  /** Its New page's name, kind or namespace as typed. */
  name?(state: EditorState, part: NamePart, text: string): void;
}

export type NamePart = 'name' | 'kind' | 'namespace';

/** A page of no list: its fields, under its title and the line saying what it is for. */
function fixedPage(category: SettingsPage['category'], key: string, title: string, lede: string, sections: (state: EditorState) => Section[], owns: readonly string[] = []): SettingsPage {
  return {
    category,
    key,
    owns,
    holds: (page) => page === key,
    entry: (state) => item(state, key, title),
    pages: () => [key],
    view: (state) => settingsPage(state, title, sections(state), [], [], lede),
    sections: (state) => sections(state),
  };
}

/** The name after `prefix` in a page such as `source:github`, or null for another page. */
const named = (page: string, prefix: string): string | null => (page.startsWith(prefix) ? page.slice(prefix.length) : null);

const SESSIONS = fixedPage('Work', SESSIONS_PAGE, 'Sessions', 'How playbook and ad-hoc sessions run. A playbook can set its own agent, model and permission mode.', (state) => sessionsFields(state), ['sessions']);

const SOURCES: SettingsPage = {
  category: 'Work',
  key: 'sources',
  holds: (page) => page === 'new-source' || named(page, 'source:') !== null,
  entry: (state) => {
    const sources = state.sourceNames;
    const entries: NavEntry[] = sources.map((name) => item(state, `source:${name}`, sourceTitle(state, name), state.config.enabled[name] === true ? undefined : 'Off'));

    for (const kind of state.config.sourceKinds.filter((entry) => !sources.includes(entry))) {
      entries.push({ kind: 'add', key: `add-source:${kind}`, label: `New ${sourceLabel(kind, state.config)} source`, addSource: kind, current: false, dirty: false, errors: false });
    }

    entries.push(add(state, 'New source', 'new-source'));
    return group(state, 'sources', 'Sources', entries, undefined, 'sources');
  },
  pages: (state) => state.sourceNames.map((name) => `source:${name}`),
  view: (state, page) => {
    const name = named(page, 'source:');

    if (name !== null) {
      const kind = sourceKind(state.value, name);
      const notes = state.config.sourceKinds.includes(kind) ? [] : [`Switchboard has no source kind ${kind}.`];

      return settingsPage(state, sourceTitle(state, name), sourceFields(state, name), [{ command: 'remove-source', label: 'Remove source', argument: name, danger: true }], notes);
    }

    const { name: typed, touched } = state.newSource;

    return {
      ...newPage('New source'),
      newName: {
        label: 'Name',
        help: "Lowercase letters, digits and hyphens. It names the source's tickets, such as widgets-dashboard 63. Create adds the source to settings.json when you save.",
        placeholder: 'widgets-dashboard',
        name: typed,
        error: typed === '' && !touched ? null : state.newSourceError,
        kinds: state.config.sourceKinds.map((kind) => ({ value: kind, label: sourceLabel(kind, state.config) })),
        kind: state.newSourceKind,
      },
    };
  },
  sections: (state, page) => {
    const name = named(page, 'source:');

    return name === null ? [] : sourceFields(state, name);
  },
  paths: (_state, page) => {
    const name = named(page, 'source:');

    return name === null ? [] : [`sources.${name}`];
  },
  create: (state, value) => {
    if (state.newSourceError !== null) {
      state.newSource = { ...state.newSource, touched: true };
      return null;
    }

    const name = state.newSource.name.trim();
    const kind = state.newSourceKind;

    state.newSource = { name: '', kind: '', touched: false };
    return { value: setAt(value, `sources.${name}`, kind === name ? {} : { kind }), page: `source:${name}` };
  },
  name: (state, part, text) => {
    state.newSource = { ...state.newSource, [part === 'kind' ? 'kind' : 'name']: text };
  },
};

const PLAYBOOKS: SettingsPage = {
  category: 'Work',
  key: 'playbooks',
  holds: (page) => page === 'new-playbook' || named(page, 'playbook:') !== null || named(page, 'namespace:') !== null,
  entry: (state) => {
    const entries: NavEntry[] = state.namespaces.map((space) =>
      group(
        state,
        `namespace:${space}`,
        space,
        state.namespacePlaybooks(space).map((name) => item(state, `playbook:${name}`, name.includes(':') ? name.slice(name.indexOf(':') + 1) : name)),
        { page: `namespace:${space}`, label: `All ${space} playbooks` },
      ),
    );

    entries.push(add(state, 'New playbook', 'new-playbook'));
    return group(state, 'playbooks', 'Playbooks', entries, undefined, 'playbooks');
  },
  view: (state, page) => {
    const space = named(page, 'namespace:');

    if (space !== null) {
      return namespacePage(state, space);
    }

    const name = named(page, 'playbook:');

    return name === null ? newPlaybookPage(state) : playbookPage(state, name);
  },
  dirty: (state, page) => {
    const space = named(page, 'namespace:');
    const name = named(page, 'playbook:');

    return space !== null ? state.namespacePlaybooks(space).some((one) => state.playbookDirty(one)) : name !== null && state.playbookDirty(name);
  },
  errors: (state, page) => {
    const space = named(page, 'namespace:');
    const name = named(page, 'playbook:');
    const erred = (one: string): boolean => state.playbookErrors(one).length > 0 || (state.hasPlaybook(one) && state.playbookValue(one) === null);

    return space !== null ? state.namespacePlaybooks(space).some(erred) : name !== null && erred(name);
  },
  create: (state, value) => {
    if (state.newNameError !== null) {
      state.newPlaybook = { ...state.newPlaybook, touched: true };
      return null;
    }

    const name = newPlaybookName(state.newPlaybook);
    const entry = playbookEntry(state.newPlaybook.playbook);

    state.newPlaybook = emptyNewPlaybook();
    return { value: withPlaybook(value, name, entry), page: `playbook:${name}` };
  },
  name: (state, part, text) => {
    state.newPlaybook = { ...state.newPlaybook, [part === 'namespace' ? 'namespace' : 'name']: text };
  },
};

const SCHEDULES: SettingsPage = {
  category: 'Work',
  key: 'schedules',
  holds: (page) => page === 'new-schedule' || named(page, 'schedule:') !== null,
  entry: (state) => group(state, 'schedules', 'Schedules', [...state.scheduleNames.map((name) => item(state, `schedule:${name}`, name)), add(state, 'New schedule', 'new-schedule')], undefined, 'schedules'),
  pages: (state) => state.scheduleNames.map((name) => `schedule:${name}`),
  view: (state, page) => {
    const name = named(page, 'schedule:');

    if (name !== null) {
      return state.scheduleNames.includes(name)
        ? settingsPage(state, name, scheduleFields(state, name), [{ command: 'remove-schedule', label: 'Remove schedule', argument: name, danger: true }], [])
        : { title: name, lede: null, buttons: [], notes: [], errors: [], message: 'This schedule no longer exists.', sections: [] };
    }

    const { name: typed, touched } = state.newSchedule;

    return { ...newPage('New schedule'), newName: { label: 'Name', help: 'Lowercase letters, digits and hyphens. Create adds the schedule to settings.json when you save.', placeholder: 'cleanup-worktrees', name: typed, error: typed === '' && !touched ? null : state.newScheduleError } };
  },
  sections: (state, page) => {
    const name = named(page, 'schedule:');

    return name === null ? [] : scheduleFields(state, name);
  },
  paths: (_state, page) => {
    const name = named(page, 'schedule:');

    return name === null ? [] : [`schedules.${name}`];
  },
  create: (state, value) => {
    if (state.newScheduleError !== null) {
      state.newSchedule = { ...state.newSchedule, touched: true };
      return null;
    }

    const name = state.newSchedule.name.trim();

    state.newSchedule = { name: '', touched: false };
    return { value: setAt(value, `schedules.${name}`, {}), page: `schedule:${name}` };
  },
  name: (state, _part, text) => {
    state.newSchedule = { ...state.newSchedule, name: text };
  },
};

/** The settings pages, in the navigation's order. */
const SETTINGS_PAGES: readonly SettingsPage[] = [
  SESSIONS,
  fixedPage('Work', 'triage', 'Triage', 'How Switchboard chooses a playbook for each new ticket.', () => triageFields(), ['triage']),
  SOURCES,
  PLAYBOOKS,
  SCHEDULES,
  fixedPage('App', 'display', 'Alerts and display', 'How the pages tell you that work needs you, and how they show conversations and diffs.', () => displayFields(), ['alerts', 'voice']),
  fixedPage('App', 'devices', 'Devices', 'Phones and other computers that open this page through your tailnet.', () => devicesFields()),
  fixedPage('App', 'advanced', 'Advanced', 'Experiments, the programs Switchboard runs, and where settings.json is.', (state) => advancedFields(state), ['web']),
];

/** The settings page that shows `page`, or null for a page Settings does not know. */
const pageOf = (page: string): SettingsPage | null => SETTINGS_PAGES.find((entry) => entry.holds(page)) ?? null;

/** The sections of a settings page, by its name; none for a page that edits no setting by path. */
export function pageSections(state: EditorState, page: string): Section[] {
  return pageOf(page)?.sections?.(state, page) ?? [];
}

/** The settings pages the navigation offers, each of which owns the errors that name its fields. */
export function settingsPages(state: EditorState): string[] {
  return SETTINGS_PAGES.flatMap((entry) => entry.pages?.(state) ?? []);
}

/** Every settings field path, with the page that shows it. */
export function settingsPaths(state: EditorState): Array<{ path: string; page: string }> {
  return settingsPages(state).flatMap((page) => pageSections(state, page).flatMap((section) => section.fields.map((field) => ({ path: field.path, page }))));
}

/**
 * The field that shows an issue: the one at its path, or for a source's or schedule's entry or a part of it, such as `sources.github` holding
 * no object, the first field under that path; none for a key no field edits, such as GitHub's labels.
 */
export function errorField(issue: Issue, paths: readonly string[]): string | null {
  const parts = issue.path.split('.');
  const entry = (parts[0] === 'sources' || parts[0] === 'schedules') && parts.length >= 2;

  return paths.find((path) => path === issue.path || (entry && path.startsWith(`${issue.path}.`))) ?? null;
}

/** The page that holds each error's field; an error with no field, or whose page the navigation does not offer, maps to null and shows on every page. */
export function errorPages(state: EditorState): Map<Issue, string | null> {
  const entries = settingsPaths(state);
  const paths = entries.map((entry) => entry.path);
  const pages = new Map<Issue, string | null>();
  const offered = new Set(settingsPages(state));

  for (const issue of state.settingsErrors) {
    const path = errorField(issue, paths);
    const section = issue.path.split('.')[0]!;
    // An error on no field, such as the voice section holding no object, shows on its section's page.
    const page = path !== null ? (entries.find((entry) => entry.path === path)?.page ?? null) : (SETTINGS_PAGES.find((entry) => entry.owns?.includes(section) === true)?.key ?? null);

    pages.set(issue, page !== null && offered.has(page) ? page : null);
  }

  return pages;
}

/** The parts of settings.json a page edits, by which the navigation marks it unsaved. */
export function pagePaths(state: EditorState, page: string): string[] {
  const owner = pageOf(page);

  return owner?.paths?.(state, page) ?? pageSections(state, page).flatMap((section) => section.fields.map((field) => field.path));
}

export function pageDirty(state: EditorState, page: string): boolean {
  const owner = pageOf(page);

  if (owner?.dirty !== undefined) {
    return owner.dirty(state, page);
  }

  // Text typed on a New page before Create is not a change to the file.
  return state.draft !== null && pagePaths(state, page).some((path) => json(getAt(state.draft!, path)) !== json(getAt(state.config.settings.value, path)));
}

export function pageHasErrors(state: EditorState, page: string): boolean {
  const owner = pageOf(page);

  return owner?.errors !== undefined ? owner.errors(state, page) : [...errorPages(state).values()].includes(page);
}

/** Create on the New page shown: the draft with the new entry and its page, or null when the name is refused, which the page then shows. */
export function createEntry(state: EditorState, value: JsonObject): { value: JsonObject; page: string } | null {
  return pageOf(state.page)?.create?.(state, value) ?? null;
}

/** The New page's name, kind or namespace as typed. */
export function typeNewName(state: EditorState, part: NamePart, text: string): void {
  pageOf(state.page)?.name?.(state, part, text);
}

/** A copy of `root` with a playbook entry set, or removed when `entry` is undefined; an edited entry keeps its place. */
export function withPlaybook(root: JsonObject, name: string, entry: Json | undefined): JsonObject {
  const copy = clone(root);
  const playbooks: JsonObject = isObject(copy['playbooks']) ? copy['playbooks'] : (copy['playbooks'] = {});

  if (entry === undefined) {
    delete playbooks[name];
  } else {
    playbooks[name] = clone(entry);
  }

  return copy;
}

/**
 * A navigation entry: a page, an Add entry, or a group of entries under a page or a list's name, such as Sources or a namespace, which
 * nests them and counts its pages. A group carries the unsaved and error marks of everything in it.
 */
export interface NavEntry {
  kind: 'item' | 'add' | 'group';
  /** Unique in the navigation: the page, the Add entry's page or kind, or the group's name. */
  key: string;
  label: string;
  page?: string;
  /** For an Add entry that adds rather than opens a page: the source kind New <kind> source adds. */
  addSource?: string;
  note?: string;
  /** A group's pages, counted for when it is collapsed. */
  count?: number;
  /** For a group with a page of its own, that page's label in a phone's list of the group. */
  pageLabel?: string;
  children?: NavEntry[];
  /** The page shown, or for a group, a page in it. */
  current: boolean;
  dirty: boolean;
  errors: boolean;
}

/** A labelled part of the navigation. */
export interface NavCategory {
  label: string;
  entries: NavEntry[];
}

const add = (state: EditorState, label: string, page: string): NavEntry => ({ kind: 'add', key: page, label, page, current: state.page === page, dirty: false, errors: false });

/**
 * A group of `children`, with a page of its own when `page` is given; it is current, unsaved or in error when it or any entry in it is, and
 * unsaved too when the part of settings.json at `path` changed, as when an entry was removed from it.
 */
function group(state: EditorState, key: string, label: string, children: NavEntry[], page?: { page: string; label: string }, path?: string): NavEntry {
  const own = page === undefined ? null : item(state, page.page, label);
  const all = own === null ? children : [own, ...children];

  return {
    kind: 'group',
    key,
    label,
    ...(page === undefined ? {} : { page: page.page, pageLabel: page.label }),
    count: children.reduce((sum, child) => sum + (child.kind === 'group' ? (child.count ?? 0) : child.kind === 'item' ? 1 : 0), 0),
    children,
    current: all.some((entry) => entry.current),
    dirty: all.some((entry) => entry.dirty) || (path !== undefined && state.draft !== null && json(getAt(state.draft, path)) !== json(getAt(state.config.settings.value, path))),
    errors: all.some((entry) => entry.errors),
  };
}

/** The navigation, in the order a ticket takes: its source, its playbook, the schedules that start playbooks; then the app's own pages. */
export function nav(state: EditorState): NavCategory[] {
  return (['Work', 'App'] as const).map((label) => ({ label, entries: SETTINGS_PAGES.filter((entry) => entry.category === label).map((entry) => entry.entry(state)) }));
}

/** The groups that hold `page`, outermost first, as a phone drills into them to reach it; a group with that page of its own included. */
export function navPathTo(categories: readonly NavCategory[], page: string): string[] {
  const find = (entries: readonly NavEntry[], path: string[]): string[] | null => {
    for (const entry of entries) {
      if (entry.kind !== 'group') {
        if (entry.page === page) {
          return path;
        }

        continue;
      }

      if (entry.page === page) {
        return [...path, entry.key];
      }

      const found = find(entry.children ?? [], [...path, entry.key]);

      if (found !== null) {
        return found;
      }
    }

    return null;
  };

  return find(categories.flatMap((category) => category.entries), []) ?? [];
}

/** The entry for `key` anywhere in the navigation, or null. */
export function navEntry(categories: readonly NavCategory[], key: string): NavEntry | null {
  const find = (entries: readonly NavEntry[]): NavEntry | null => {
    for (const entry of entries) {
      const found = entry.key === key ? entry : find(entry.children ?? []);

      if (found !== null) {
        return found;
      }
    }

    return null;
  };

  return find(categories.flatMap((category) => category.entries));
}

function item(state: EditorState, page: string, label: string, note?: string): NavEntry {
  return { kind: 'item', key: page, label, page, ...(note === undefined ? {} : { note }), current: state.page === page, dirty: pageDirty(state, page), errors: pageHasErrors(state, page) };
}

/**
 * The bar: the file's status, a warning that settings.json changed on disk, settings warnings, the errors of a refused or blocked
 * save, whether Save and Discard show and are enabled, and whether the bar shows at all: only when it has one of these to say.
 */
export interface BarView {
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

/** A field with what it shows: its text or checked state, the option chosen, and the errors that name it. */
export interface FieldView {
  field: Field;
  text: string;
  checked: boolean;
  selected: string;
  errors: string[];
}

export interface SectionView {
  heading: string;
  advanced: boolean;
  block?: 'devices' | 'file';
  /** What a collapsed Advanced section holds, beside its heading. */
  summary: string;
  fields: FieldView[];
}

/** A header button. */
export interface PageButton {
  command: string;
  label: string;
  primary?: boolean;
  /** A removal, drawn in the danger colour at the page's end. */
  danger?: boolean;
  argument?: string;
  tip?: string;
}

/** One page: its title, the file it edits, its buttons, notes, the errors that name no field, a message in place of fields, and the sections. */
/** A New page's name fields and the name's error, shown once a name is typed or Create was pressed; a source's has a kind of `kinds` too. */
export interface NewNameView {
  label: string;
  help: string;
  placeholder: string;
  name: string;
  error: string | null;
  kinds?: readonly FieldOption[];
  kind?: string;
  /** The New playbook page's namespace, and the namespaces to offer. */
  namespace?: string;
  namespaces?: readonly string[];
}

/** A namespace's playbooks, one row each, with a checkbox per column; a null cell does not apply to the row's kind or unreadable entry. */
export interface PlaybookTable {
  columns: TableColumn[];
  rows: Array<{ name: string; label: string; description: string; cells: Array<TableCell | null>; dirty: boolean; errors: string[] }>;
}

export interface PageView {
  newName?: NewNameView;
  table?: PlaybookTable;
  title: string;
  /** One line under the title saying what the page is for, or null. */
  lede: string | null;
  buttons: PageButton[];
  notes: string[];
  errors: string[];
  message: string | null;
  sections: SectionView[];
}

const FIX_BY_HAND = 'Fix the file in an editor; the page reads it again when it changes.';

export function pageView(state: EditorState): PageView {
  return (pageOf(state.page) ?? SESSIONS).view(state, state.page);
}

/** A New page's title and Create, before its name fields. */
const newPage = (title: string): PageView => ({ title, lede: null, buttons: [{ command: 'create', label: 'Create', primary: true }], notes: [], errors: [], message: null, sections: [] });

function newPlaybookPage(state: EditorState): PageView {
  const draft = state.newPlaybook;
  const { loose, sections } = playbookSections(state, draft.playbook, []);

  return {
    ...newPage('New playbook'),
    errors: loose,
    sections,
    newName: {
      label: 'Name',
      help: 'Lowercase letters, digits and hyphens. Create adds the playbook to settings.json when you save.',
      placeholder: 'develop',
      name: draft.name,
      namespace: draft.namespace,
      namespaces: state.namespaces,
      error: draft.namespace === '' && draft.name === '' && !draft.touched ? null : state.newNameError,
    },
  };
}

function playbookPage(state: EditorState, name: string): PageView {
  const blank = { notes: [], sections: [] };

  if (!state.hasPlaybook(name)) {
    return { title: name, lede: null, buttons: [], errors: [], message: 'This playbook no longer exists.', ...blank };
  }

  const buttons: PageButton[] = [{ command: 'delete', label: 'Remove playbook', danger: true }];
  const issues = state.playbookIssues(name);
  const read = readPlaybook(state.playbookEntry(name));

  if (read.fields === null) {
    return { title: name, lede: null, buttons, errors: issues.length > 0 ? issues.map((issue) => issue.message) : [read.error!], message: FIX_ENTRY, ...blank };
  }

  const { loose, sections } = playbookSections(state, read.fields, issues);

  return { title: name, lede: null, buttons, notes: [], errors: loose, message: null, sections };
}

const FIX_ENTRY = 'Fix this entry in settings.json in an editor, or delete it.';

/**
 * A playbook page's sections: what it is for, when it starts, what it reports, what it runs as and its prompt, then the rarely changed kind,
 * returns and focus page under Advanced; a triage playbook's are what it is for, its instructions and its kind.
 */
export function playbookPageSections(state: EditorState, playbook: PlaybookFields): Section[] {
  const fields = playbookFields(state, playbook);
  const pick = (test: (path: string) => boolean): Field[] => fields.filter((field) => test(field.path));
  const of = (...paths: string[]): Field[] => paths.flatMap((path) => fields.filter((field) => field.path === path));

  if (playbook.kind === 'triage') {
    return [
      { heading: 'About', fields: of('description', 'rates') },
      { heading: 'Classifier instructions', fields: of('template') },
      { heading: 'Advanced', advanced: true, fields: of('kind') },
    ];
  }

  return [
    { heading: 'About', fields: of('description') },
    { heading: 'Start', fields: of('autoStart', 'requiresWorktree') },
    { heading: 'Reports', fields: pick((path) => path.startsWith('reports.') || path === 'approvalSends') },
    { heading: 'Run as', fields: of('provider', 'permissionMode', 'model', 'workdir') },
    { heading: 'Prompt', fields: of('template') },
    { heading: 'Advanced', advanced: true, fields: of('kind', 'returnOf', 'focus') },
  ];
}

/** The errors that name no field, and the playbook's sections with the errors that name each field. */
function playbookSections(state: EditorState, playbook: PlaybookFields, issues: readonly PlaybookIssue[]): { loose: string[]; sections: SectionView[] } {
  const sections = playbookPageSections(state, playbook);
  const paths = sections.flatMap((section) => section.fields.map((field) => field.path));
  const loose = issues.filter((issue) => issue.key === null || !paths.includes(issue.key)).map((issue) => issue.message);
  const views = sections.map((section) => ({
    heading: section.heading,
    advanced: section.advanced === true,
    summary: section.fields.map((field) => field.label).join(', '),
    dimmed: false,
    fields: section.fields.map((field) => fieldView(field, playbookFieldValue(playbook, field.path), issues.filter((issue) => issue.key === field.path).map((issue) => issue.message))),
  }));

  return { loose, sections: views };
}

/** A namespace's playbooks as a table of their checkboxes, each row with its own errors. */
function namespacePage(state: EditorState, space: string): PageView {
  const names = state.namespacePlaybooks(space);
  const base = { title: `${space} playbooks`, lede: null, buttons: [], notes: [], errors: [], sections: [] };

  if (names.length === 0) {
    return { ...base, message: 'This namespace has no playbooks.' };
  }

  const playbooks = names.map((name) => ({ name, read: readPlaybook(state.playbookEntry(name)) }));
  const columns = tableColumns(playbooks.map((entry) => entry.read.fields).filter((fields): fields is PlaybookFields => fields !== null));
  const rows = playbooks.map((entry) => {
    const errors = state.playbookErrors(entry.name);

    return {
      name: entry.name,
      label: entry.name.slice(entry.name.indexOf(':') + 1),
      description: entry.read.fields?.description ?? '',
      cells: columns.map((column) => (entry.read.fields === null ? null : tableCell(entry.read.fields, column.path))),
      dirty: state.playbookDirty(entry.name),
      errors: errors.length === 0 && entry.read.error !== null ? [entry.read.error] : errors,
    };
  });

  return { ...base, message: null, table: { columns, rows } };
}

/** How to change the config folder, which the server keeps outside settings.json (architecture.md § Config folder). */
export function configFolderHelp(): string {
  return 'Change it with server.js config set configDir <folder>; Settings then reads the new folder.';
}

export function settingsPage(state: EditorState, title: string, sections: readonly Section[], buttons: PageButton[], notes: string[], lede: string | null = null): PageView {
  const settings = state.config.settings;
  const value = state.value;

  if (value === null) {
    return { title, lede, buttons: [], notes, errors: [`${settings.path}: ${settings.error ?? 'settings.json must contain an object.'}`], message: FIX_BY_HAND, sections: [] };
  }

  const paths = settingsPaths(state).map((entry) => entry.path);
  const pages = errorPages(state);
  // Errors on no page show on every page; one that names no field but belongs to this page shows here.
  const errors = state.settingsErrors;
  // An error that names no field on any page can be fixed only in the file, so it says where that is.
  const loose = errors
    .filter((issue) => {
      const on = pages.get(issue) ?? null;

      return on === null || (on === state.page && errorField(issue, paths) === null);
    })
    .map((issue) => `${issue.message} Fix it in settings.json: ${settings.path}`);
  const views = sections.map((section) => ({
    heading: section.heading,
    advanced: section.advanced === true,
    summary: section.fields.map((field) => field.label).join(', '),
    ...(section.block === undefined ? {} : { block: section.block }),
    fields: section.fields.map((field) => fieldView(field, getAt(value, field.path), errors.filter((issue) => errorField(issue, paths) === field.path).map((issue) => issue.message))),
  }));

  return { title, lede, buttons, notes, errors: loose, message: null, sections: views };
}

/** What a field shows for its value: an absent list with a default shows the default; a checkbox without a value shows its fallback. */
export function fieldView(field: Field, value: Json | undefined, errors: string[]): FieldView {
  const shown =
    value === undefined && field.listDefault !== undefined
      ? field.listDefault.join('\n')
      : value === undefined || value === null
        ? ''
        : Array.isArray(value)
          ? value.map((entry) => (typeof entry === 'string' ? entry : JSON.stringify(entry))).join('\n')
          : typeof value === 'string'
            ? value
            : JSON.stringify(value);
  const checked = typeof value === 'boolean' ? value : field.fallback === true;
  const selected = typeof value === 'string' ? value : (field.placeholder ?? '');

  return { field, text: shown, checked, selected, errors };
}
