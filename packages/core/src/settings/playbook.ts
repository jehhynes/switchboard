import { playbookOptions, reportTools } from '../reports/reports.js';
import type { ProviderDeclarations } from '../providers/provider.js';
import type { PermissionMode, Provider } from './settings.js';
import { builtInSource } from '../sources/builtInSources.js';
import type { Issue } from './issue.js';

/** The reports a task playbook can offer its session; stage and link are always offered (PRD R23). */
export const PLAYBOOK_REPORTS: readonly string[] = playbookOptions(reportTools()).map((option) => option.kind);

/** The page a task playbook's work is done on, which its focus must be on (PRD R79). */
export const FOCUS_PAGES = ['ticket', 'pr'] as const;
export type FocusPage = (typeof FOCUS_PAGES)[number];

/** The fields both kinds have. */
interface PlaybookBase {
  /** `<namespace>:<name>`, its key under `playbooks` in settings.json. */
  name: string;
  description: string;
  /** A task playbook's prompt, or a triage playbook's classifier instructions. */
  template: string;
}

/** A playbook triage chooses for work, which its sessions run. */
export interface TaskPlaybook extends PlaybookBase {
  kind: 'task';
  autoStart: boolean;
  requiresWorktree: boolean;
  /** The agent its sessions run in; null takes `sessions.provider` (PRD R22). */
  provider: Provider | null;
  /** Null takes the provider's `sessions` setting. */
  permissionMode: PermissionMode | null;
  model: string | null;
  /** `worktree`: the ticket's worktree when one exists, else the repo root. `repoRoot`: always the source's repo root. */
  workdir: 'worktree' | 'repoRoot';
  /** Empty by default: the session's turn then ends finished, in Ready for review. */
  reports: string[];
  /** Approve sends the session's work, such as posting a reply or pushing a branch; the list marks the approval row `send`, else `review` (PRD R27). */
  approvalSends: boolean;
  /** Playbooks whose work this one's work comes back to, such as `dev:review-pr` for `dev:review-pr-followup`; Returned counts them too (PRD R51). */
  returnOf: string[];
  /** The page its focus must be on; null lets triage choose any page or comment (PRD R79). */
  focus: FocusPage | null;
}

/** A source's classifier instructions, never chosen for work. */
export interface TriagePlaybook extends PlaybookBase {
  kind: 'triage';
  /** The classifier rates immediacy and severity (PRD R50); without it, triage stores neither. */
  rates: boolean;
}

export type Playbook = TaskPlaybook | TriagePlaybook;

export interface PlaybookError {
  /** The key under `playbooks`, which may not be a valid playbook name. */
  name: string;
  error: string;
}

/** A playbook, or why it is invalid and the key of the entry that is, such as `template`, where one is. */
export type PlaybookResult = { playbook: Playbook; warnings?: Issue[] } | { error: string; key?: string };

const SEGMENT = /^[a-z0-9][a-z0-9-]*$/;
const TASK_KEYS = ['autoStart', 'requiresWorktree', 'provider', 'permissionMode', 'model', 'workdir', 'reports', 'approvalSends', 'returnOf', 'focus'];
const KEYS = ['description', 'kind', 'rates', 'template', ...TASK_KEYS];

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function flag(entry: Json, key: string): boolean | { error: string; key: string } {
  const value = entry[key] ?? false;

  return typeof value === 'boolean' ? value : { error: `${key} must be true or false.`, key };
}

function text(entry: Json, key: string): string | null | { error: string; key: string } {
  const value = entry[key] ?? null;

  return value === null || typeof value === 'string' ? value : { error: `${key} must be a string.`, key };
}

function list(entry: Json, key: string): string[] | { error: string; key: string } {
  const value = entry[key] ?? [];

  return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : { error: `${key} must be a list of strings.`, key };
}

/**
 * Parses one entry under `playbooks` in settings.json. `name` is its key, `<namespace>:<name>`. `providers` are those it may name;
 * `defaultProvider` is `sessions.provider`, the agent of a playbook that names none, whose permission mode must suit it.
 */
export function parsePlaybook(name: string, value: unknown, providers: ProviderDeclarations, defaultProvider: Provider = providers[0]?.[0] ?? ''): PlaybookResult {
  if (!isPlaybookName(name)) {
    return { error: 'Namespace and name must be lowercase letters, digits and hyphens.' };
  }

  if (!isObject(value)) {
    return { error: 'A playbook must be an object.' };
  }

  const unknown = Object.keys(value).filter((key) => !KEYS.includes(key));

  if (unknown.length > 0) {
    return { error: `Unknown keys: ${unknown.join(', ')}.` };
  }

  const strings = Object.fromEntries(['description', 'kind', 'provider', 'permissionMode', 'model', 'workdir', 'focus', 'template'].map((key) => [key, text(value, key)]));
  const flags = Object.fromEntries(['autoStart', 'requiresWorktree', 'rates', 'approvalSends'].map((key) => [key, flag(value, key)]));
  const lists = Object.fromEntries(['reports', 'returnOf'].map((key) => [key, list(value, key)]));
  const invalid = [...Object.values(strings), ...Object.values(flags), ...Object.values(lists)].find((field) => field !== null && typeof field === 'object' && 'error' in field);

  if (invalid !== undefined) {
    return invalid as { error: string; key: string };
  }

  const description = strings['description'] as string | null;
  const kind = (strings['kind'] as string | null) ?? 'task';
  const provider = strings['provider'] as string | null;
  const permissionMode = strings['permissionMode'] as string | null;
  const model = strings['model'] as string | null;
  const workdir = (strings['workdir'] as string | null) ?? 'worktree';
  const focus = strings['focus'] as string | null;
  const template = (strings['template'] as string | null) ?? '';
  const [autoStart, requiresWorktree, rates, approvalSends] = ['autoStart', 'requiresWorktree', 'rates', 'approvalSends'].map((key) => flags[key] as boolean) as [boolean, boolean, boolean, boolean];
  const reports = lists['reports'] as string[];

  if (description === null || description === '') {
    return { error: 'description is required.', key: 'description' };
  }

  if (/[\r\n]/.test(description)) {
    return { error: 'description must be one line.', key: 'description' };
  }

  if (kind !== 'task' && kind !== 'triage') {
    return { error: 'kind must be task or triage.', key: 'kind' };
  }

  if (kind === 'task' && rates) {
    return { error: 'rates applies only to a triage playbook.', key: 'rates' };
  }

  const ids = providers.map(([id]) => id);

  if (provider !== null && !ids.includes(provider)) {
    return { error: `provider must be one of ${ids.join(', ')}.`, key: 'provider' };
  }

  const modes = [...new Set(providers.flatMap(([, declared]) => declared.settings.permissionModes))];

  if (permissionMode !== null && !modes.includes(permissionMode)) {
    return { error: `permissionMode must be one of ${modes.join(', ')}.`, key: 'permissionMode' };
  }

  const runs = providers.find(([id]) => id === (provider ?? defaultProvider))?.[1];

  if (runs !== undefined && kind === 'task' && permissionMode !== null && !runs.settings.permissionModes.includes(permissionMode)) {
    const own = runs.settings.permissionModes.join(', ');

    return {
      error: provider === null ? `sessions.provider runs this playbook in ${runs.label}, whose permissionMode must be one of ${own}.` : `A ${runs.label} playbook's permissionMode must be one of ${own}.`,
    };
  }

  if (workdir !== 'worktree' && workdir !== 'repoRoot') {
    return { error: 'workdir must be worktree or repoRoot.', key: 'workdir' };
  }

  const unknownReports = reports.filter((entry) => !PLAYBOOK_REPORTS.includes(entry));

  if (unknownReports.length > 0) {
    return { error: `reports can list ${PLAYBOOK_REPORTS.join(', ')}, not ${unknownReports.join(', ')}.`, key: 'reports' };
  }

  if (kind === 'triage' && reports.length > 0) {
    return { error: 'reports applies only to a task playbook.', key: 'reports' };
  }

  if (approvalSends && !reports.includes('approval')) {
    return { error: 'approvalSends applies only to a playbook whose reports include approval.', key: 'approvalSends' };
  }

  const returnOf = [...new Set(lists['returnOf'] as string[])];
  const badReturnOf = returnOf.filter((entry) => !isPlaybookName(entry) || entry === name);

  if (badReturnOf.length > 0) {
    return { error: `returnOf must list other playbook names, not ${badReturnOf.join(', ')}.`, key: 'returnOf' };
  }

  if (kind === 'triage' && returnOf.length > 0) {
    return { error: 'returnOf applies only to a task playbook.', key: 'returnOf' };
  }

  if (focus !== null && !(FOCUS_PAGES as readonly string[]).includes(focus)) {
    return { error: `focus must be one of ${FOCUS_PAGES.join(', ')}.`, key: 'focus' };
  }

  if (kind === 'triage' && focus !== null) {
    return { error: 'focus applies only to a task playbook.', key: 'focus' };
  }

  if (template.trim() === '') {
    return { error: 'The prompt template is empty.', key: 'template' };
  }

  if (kind === 'triage') {
    const warnings = TASK_KEYS.filter((key) => Object.hasOwn(value, key)).map((key): Issue => {
      const path = `playbooks.${name}.${key}`;

      return { path, message: `${path} is ignored on a triage playbook and can be removed.`, scope: 'warning' };
    });

    return { playbook: { name, description, kind, rates, template }, ...(warnings.length > 0 ? { warnings } : {}) };
  }

  return {
    playbook: {
      name,
      description,
      kind,
      autoStart,
      requiresWorktree,
      provider: provider as Provider | null,
      permissionMode: permissionMode as PermissionMode | null,
      model: model || null,
      workdir,
      reports: PLAYBOOK_REPORTS.filter((entry) => reports.includes(entry)),
      approvalSends,
      returnOf,
      focus: focus as FocusPage | null,
      template,
    },
  };
}

/** Whether `name` is a valid `<namespace>:<name>` playbook name. */
export function isPlaybookName(name: string): boolean {
  const [namespace = '', base = '', ...rest] = name.split(':');

  return rest.length === 0 && SEGMENT.test(namespace) && SEGMENT.test(base);
}

export interface PlaybookSet {
  playbooks: Map<string, Playbook>;
  errors: PlaybookError[];
  warnings: Issue[];
}

/**
 * Parses the `playbooks` object of settings.json, with the providers its entries may name; undefined has none. An invalid entry is left out and reported (PRD R42).
 * `parseSettings` rejects a `playbooks` value that is not an object.
 */
export function parsePlaybooks(value: unknown, providers: ProviderDeclarations, defaultProvider: Provider = providers[0]?.[0] ?? ''): PlaybookSet {
  const playbooks = new Map<string, Playbook>();
  const errors: PlaybookError[] = [];
  const warnings: Issue[] = [];

  // Sorted by name, so the classifier's list does not depend on the order of the keys in the file.
  for (const [name, entry] of Object.entries(isObject(value) ? value : {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const result = parsePlaybook(name, entry, providers, defaultProvider);

    if ('error' in result) {
      errors.push({ name, error: result.error });
    } else {
      playbooks.set(name, result.playbook);
      warnings.push(...(result.warnings ?? []));
    }
  }

  return { playbooks, errors, warnings };
}

/** The task playbook loaded as `name`, or null when none is or it is a triage playbook. */
export function taskPlaybook(playbooks: ReadonlyMap<string, Playbook>, name: string | null): TaskPlaybook | null {
  const playbook = name === null ? undefined : playbooks.get(name);

  return playbook?.kind === 'task' ? playbook : null;
}

/**
 * The task playbooks Start with guidance… offers, triage's choice among them: those of the work item's playbook namespace, in settings order. None for
 * a work item without a playbook, such as an ad-hoc one, or a scheduled run, which keeps its schedule's (PRD R35).
 */
export function playbookChoices(playbook: string | null, source: string, playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name'>>): string[] {
  if (playbook === null || builtInSource(source)?.fixedPlaybook === true) {
    return [];
  }

  const namespace = namespaceOf(playbook);

  return [...playbooks.values()].filter((candidate) => candidate.kind === 'task' && namespaceOf(candidate.name) === namespace).map((candidate) => candidate.name);
}

function namespaceOf(playbook: string): string {
  return playbook.split(':')[0]!;
}


/** Why the operator's `chosen` playbook cannot replace triage's `triaged` one, or null when it can (PRD R35). */
export function playbookRefusal(triaged: string | null, source: string, chosen: string | null, playbooks: ReadonlyMap<string, Pick<Playbook, 'kind' | 'name'>>): string | null {
  if (chosen === null || chosen === triaged || playbookChoices(triaged, source, playbooks).includes(chosen)) {
    return null;
  }

  return triaged === null || builtInSource(source)?.fixedPlaybook === true ? 'The playbook of this work item cannot change.' : `${chosen} is not a task playbook in the ${namespaceOf(triaged)} namespace.`;
}
