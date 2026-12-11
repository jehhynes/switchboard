import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import type { Field } from '@volant/shared/settings/field';
import type { Issue } from '@volant/shared/settings/issue';
import type { ProviderDeclarations } from '../contract/provider.js';
import { builtInSource } from '../sources/builtInSources.js';
import { samePath } from '../git/repo.js';
import { ALERTS_FIELDS, BACKGROUND_FIELDS, REPO_FIELDS, SCHEDULE_FIELDS, SESSIONS_FIELDS, SOURCE_FIELDS, TRIAGE_FIELDS, WEB_FIELDS } from './sections.js';
import type { AlertSurface, SchedulePeriod, Weekday } from './sections.js';
import type { Provider } from '../model.js';
import type { SourceIdentity } from '../contract/source.js';

export interface SessionSettings extends Readonly<Record<string, unknown>> {
  /** The agent playbook sessions run in unless the playbook names its own. */
  provider: Provider;
  concurrency: number;
  /** The Node.js that Volant Code's hooks and session reports run; a bare name is looked up on the running agent's PATH. */
  nodePath: string;
  installHooks: boolean;
  /** Work that would queue without the operator's action, from triage or a schedule, queues; off, it waits in Not started. */
  autoStart: boolean;
}

export interface TriageSettings {
  model: string;
  concurrency: number;
  timeoutSeconds: number;
}

/** Fields every source has. The source plugin validates its own keys in `options`. */
export interface SourceSettings {
  /** The plugin, such as `github`; the source's name when not set, so one plugin can read several sources. */
  kind: string;
  pollIntervalSeconds: number;
  /** The `repos` entry its tickets run in, for a source whose tickets name no repository; empty when not set. */
  repository: string;
  triagePlaybook: string;
  setupPrompt: string;
  /** Limits triage to this namespace's task playbooks; empty offers them all. */
  namespace: string;
  /** Folders git ignores that the Changes tree's Explore still shows in this source's worktrees, as plain paths relative to the worktree. */
  explorerFolders?: string[];
  options: Record<string, unknown>;
  /** What the source's kind says of these keys (`SourcePlugin.describe`), which the server sets when it loads the file; none means it says nothing. */
  identity?: SourceIdentity;
}

/** A playbook that runs on a calendar or by hand, with no ticket from a source. */
export interface ScheduleSettings {
  playbook: string;
  /** The `repos` entry its sessions run in. */
  repo: string;
  /** Null when it runs only by hand. */
  every: SchedulePeriod | null;
  /** A weekly schedule's weekday or a monthly one's day of the month, 1 to 31; null otherwise. */
  day: Weekday | number | null;
  /** Local time of day in minutes after midnight; null when it runs only by hand. */
  at: number | null;
}

export interface AlertSettings {
  surface: AlertSurface;
  /** The web page and system notifications play a short sound when a work item starts needing the operator. */
  needsYouSound: boolean;
}

/** The settings the web page reads, in a stream's `hello` and its `settings` event. */
export interface ViewSettings {
  iframeBrowser?: boolean;
  /** Fold reply details (`web.foldReplyDetails`). */
  foldReplyDetails: boolean;
  /** Show message times and notes (`web.messageTimes`). */
  messageTimes: boolean;
  /** Hold to talk (`web.holdToTalk`). */
  holdToTalk: boolean;
  /** Each colour scheme's background image: its Dim and Blur (`web.background.<scheme>`), and its version, or null with none. */
  background: Record<BackgroundScheme, BackgroundLook & { image: string | null }>;
}

/** How a background image shows: `dim` the percentage it fades towards the page's colour, `blur` its blur radius in pixels. */
export interface BackgroundLook {
  dim: number;
  blur: number;
}

/** `web.background`: each colour scheme's Dim and Blur. */
export type BackgroundSettings = Record<BackgroundScheme, BackgroundLook>;

/** The web page. */
export interface WebSettings {
  /** The port the server serves the page on, read at server start, so an installed page keeps its address; 0 serves it only on the control port. */
  port: number;
  /** Embedded browser experiment; off by default. */
  iframeBrowser: boolean;
  /**
   * Names the page also answers as when a request comes through a local HTTPS proxy, `tailscale serve`, such as
   * `pc.tailnet.ts.net`; read at server start. Empty by default, so the page answers only on this computer.
   */
  allowedHosts: string[];
  /** The `Tailscale-User-Login` values a remote request must carry, such as the operator's Tailscale login; read at server start. */
  allowedLogins: string[];
  /** At server start, adds this machine's Tailscale name to `allowedHosts` and its owner's login to `allowedLogins`, from `tailscale status --json`. */
  tailscale: boolean;
  /** Every message's line on every page shows its time and its optional marks; off by default. */
  messageTimes: boolean;
  /**
   * Fold reply details: show a reply's primary response first, its details folded under it, but the newest reply whole until a newer one
   * comes; off, every reply shows whole.
   */
  foldReplyDetails: boolean;
  /** The experimental hold-to-talk mic button on a touch screen; off by default. */
  holdToTalk: boolean;
  /** How each colour scheme's background image, when one is set, shows behind the page on every device. */
  background: BackgroundSettings;
}

/** A DNS name with at least two labels, lowercase, that is not an IP address: the form a remote host takes. */
export const REMOTE_HOST = /^(?=.{1,253}$)(?!\d+(\.\d+)*$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;


/** A repository work runs in: `name` as work names it, such as `acme/app`, and `folder`, its main checkout. */
export interface RepoEntry {
  name: string;
  folder: string;
}

/** A `repos` entry's name: lowercase letters, digits, `.`, `_` and `-`, with at most one `/`, such as `acme/app`. */
export const REPO_NAME = /^[a-z0-9._-]+(\/[a-z0-9._-]+)?$/;

/** Whether a path is absolute on Windows or Linux: a drive letter, or a leading separator. */
export function absolutePath(path: string): boolean {
  return /^([A-Za-z]:[\\/]|[\\/])/.test(path);
}

export interface Settings {
  /** Source plugin modules the server loads, each an absolute path or one starting with `~`. */
  plugins: string[];
  sessions: SessionSettings;
  triage: TriageSettings;
  /** The repositories work runs in, in the order New session offers them. */
  repos: RepoEntry[];
  /** The `repos` entry rows never name, because most work is in it; empty for none. */
  primaryRepo: string;
  /** The configured sources, without the built-in ones. */
  sources: Record<string, SourceSettings>;
  schedules: Record<string, ScheduleSettings>;
  alerts: AlertSettings;
  web: WebSettings;
}

/** A source's or schedule's name: it keys tickets in the store and History. */
const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Whether a folder path is plain and relative, with forward slashes, and names no `.git` or node_modules, which Explore never shows. */
export function invalidExplorerFolder(folder: string): boolean {
  return folder === '' || folder.length > 400 || /[\\\0:]/.test(folder) || folder.split('/').some((part) => part === '' || part === '.' || part === '..' || ['.git', 'node_modules'].includes(part.toLowerCase()));
}

/** A valid file's settings with its `warning` issues, or why the file is rejected, each a `file` issue. */
export type SettingsResult = { settings: Settings; warnings: Issue[] } | { errors: Issue[] };

/** `web` keys under their older names, each with its current name. */
export const RENAMED_WEB_KEYS: Readonly<Record<string, string>> = { remoteHosts: 'allowedHosts', remoteLogins: 'allowedLogins' };

/** `web` with each older key under its current name, in its place; when both names are set, the current one wins. */
function currentWebKeys(web: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(web).flatMap(([key, value]) => {
    const current = RENAMED_WEB_KEYS[key];

    return current === undefined ? [[key, value]] : Object.hasOwn(web, current) ? [] : [[current, value]];
  }));
}

/** A settings.json value with each older key under its current name, so a save from Settings writes the current names. */
export function withCurrentKeys(value: unknown): unknown {
  return isObject(value) && isObject(value['web']) ? { ...value, web: currentWebKeys(value['web']) } : value;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** How the file's own keys are named in an error, such as `settings.extra`, whose path is the key alone. */
const ROOT = 'settings';

/** The name `sessions.nodePath` must end with, after any directory. */
export const NODE_NAME = /(^|\/)node(\.exe)?$/i;

class Reader {
  readonly errors: Issue[] = [];
  readonly warnings: Issue[] = [];

  fail(path: string, message: string): void {
    this.errors.push({ path, message, scope: 'file' });
  }

  warn(path: string, message: string): void {
    this.warnings.push({ path, message, scope: 'warning' });
  }

  section(parent: Json, key: string, path: string): Json {
    const value = parent[key];

    if (value === undefined) {
      return {};
    }

    if (!isObject(value)) {
      this.fail(path, `${path} must be an object.`);
      return {};
    }

    return value;
  }

  unknown(section: Json, known: readonly string[], path: string): void {
    for (const key of Object.keys(section)) {
      if (!known.includes(key)) {
        this.fail(path === ROOT ? key : `${path}.${key}`, `${path}.${key} is not a setting.`);
      }
    }
  }

  integer(section: Json, key: string, path: string, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      this.fail(`${path}.${key}`, max === Number.MAX_SAFE_INTEGER ? `${path}.${key} must be a whole number of at least ${min}.` : `${path}.${key} must be a whole number from ${min} to ${max}.`);
      return fallback;
    }

    return value;
  }

  string(section: Json, key: string, path: string, fallback: string): string {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'string') {
      this.fail(`${path}.${key}`, `${path}.${key} must be a string.`);
      return fallback;
    }

    return value;
  }

  boolean(section: Json, key: string, path: string, fallback: boolean): boolean {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'boolean') {
      this.fail(`${path}.${key}`, `${path}.${key} must be true or false.`);
      return fallback;
    }

    return value;
  }

  /** A whole number with no range. */
  wholeNumber(section: Json, key: string, path: string, fallback: number): number {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a whole number.`);
      return fallback;
    }

    return value;
  }

  /** A list of strings, kept as written. */
  strings(section: Json, key: string, path: string, fallback: string[]): string[] {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (!Array.isArray(value) || value.some((one) => typeof one !== 'string')) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a list of strings.`);
      return fallback;
    }

    return [...(value as string[])];
  }

  /** An object whose values are strings, such as labels by repository. */
  stringMap(section: Json, key: string, path: string): Record<string, string> {
    const value = section[key];

    if (value === undefined) {
      return {};
    }

    if (!isObject(value) || Object.values(value).some((one) => typeof one !== 'string')) {
      this.fail(`${path}.${key}`, `${path}.${key} must be an object of strings.`);
      return {};
    }

    return { ...(value as Record<string, string>) };
  }

  /** A number within a range, whole or not. */
  number(section: Json, key: string, path: string, fallback: number, min: number, max: number): number {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a number from ${min} to ${max}.`);
      return fallback;
    }

    return value;
  }

  /** A list of strings, each matching `pattern` once lowercased, without repeats; `what` names one in the error. */
  names(section: Json, key: string, path: string, pattern: RegExp, what: string): string[] {
    const value = section[key];

    if (value === undefined) {
      return [];
    }

    if (!Array.isArray(value) || value.some((one) => typeof one !== 'string' || !pattern.test(one.trim().toLowerCase()))) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a list of ${what}.`);
      return [];
    }

    return [...new Set(value.map((one: string) => one.trim().toLowerCase()))];
  }

  /** A string from a fixed list. */
  choice<T extends string>(section: Json, key: string, path: string, choices: readonly T[], fallback: T): T {
    const value = this.string(section, key, path, fallback);

    if (!(choices as readonly string[]).includes(value)) {
      this.fail(`${path}.${key}`, `${path}.${key} must be one of ${choices.join(', ')}.`);
      return fallback;
    }

    return value as T;
  }

  /**
   * A Node.js executable that hook commands and the report command name as their first word, run by bash, PowerShell or cmd. Those shells
   * agree only on a word with no whitespace, quotes or shell characters, written with forward slashes, so a path is refused otherwise and its
   * backslashes are turned to slashes. Its name must be `node` or `node.exe`, which is how Volant Code tells its own hook entries apart.
   */
  nodePath(section: Json, key: string, path: string, fallback: string): string {
    const value = this.path(section, key, path, fallback).replaceAll('\\', '/');

    if (!/^[A-Za-z0-9_.:/+-]+$/.test(value) || !NODE_NAME.test(value)) {
      this.fail(`${path}.${key}`, `${path}.${key} must be a path to node or node.exe with no spaces or shell characters.`);
      return fallback;
    }

    return value;
  }

  /** A non-empty string naming an executable. */
  path(section: Json, key: string, path: string, fallback: string): string {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'string' || value === '') {
      this.fail(`${path}.${key}`, `${path}.${key} must be a path.`);
      return fallback;
    }

    return value;
  }
}

/**
 * Parses `settings.json`, with the settings each of `providers` declares under `sessions`. Any error outside `playbooks` rejects the whole
 * file, so the server keeps the last valid settings.
 */
export function parseSettings(text: string, providers: ProviderDeclarations): SettingsResult {
  let root: unknown;

  try {
    root = JSON.parse(text);
  } catch (error) {
    return { errors: [{ path: '', message: `settings.json is not valid JSON: ${(error as Error).message}`, scope: 'file' }] };
  }

  if (!isObject(root)) {
    return { errors: [{ path: '', message: 'settings.json must contain an object.', scope: 'file' }] };
  }

  const read = new Reader();
  read.unknown(root, ['plugins', 'sessions', 'triage', 'repos', 'primaryRepo', 'sources', 'schedules', 'alerts', 'web', 'playbooks'], ROOT);
  const plugins = parsePlugins(read, root['plugins']);
  // Each playbook is checked on its own by `parsePlaybooks`, so an invalid one is left out rather than rejecting the file.
  read.section(root, 'playbooks', 'playbooks');

  const sessions = parseSessions(read, read.section(root, 'sessions', 'sessions'), providers);
  const triage = readFields(read, read.section(root, 'triage', 'triage'), 'triage', TRIAGE_FIELDS) as unknown as TriageSettings;
  const repos = parseRepos(read, root['repos']);
  const names = new Set(repos.map((entry) => entry.name));
  const primaryRepo = parsePrimaryRepo(read, root['primaryRepo'], names);
  const sources = parseSources(read, read.section(root, 'sources', 'sources'), names);
  const schedules = parseSchedules(read, read.section(root, 'schedules', 'schedules'), names);
  const alerts = parseAlerts(read, read.section(root, 'alerts', 'alerts'));
  const web = parseWeb(read, read.section(root, 'web', 'web'));

  return read.errors.length > 0 ? { errors: read.errors } : { settings: { plugins, sessions, triage, repos, primaryRepo, sources, schedules, alerts, web }, warnings: read.warnings };
}

/** `repos`: entries with a valid, distinct name and a distinct absolute folder. */
function parseRepos(read: Reader, value: unknown): RepoEntry[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    read.fail('repos', 'repos must be a list of repositories, each with a name and a folder.');
    return [];
  }

  const repos: RepoEntry[] = [];

  value.forEach((entry: unknown, index) => {
    const path = `repos[${index}]`;

    if (!isObject(entry)) {
      read.fail(path, `${path} must be an object with a name and a folder.`);
      return;
    }

    read.unknown(entry, REPO_FIELDS.map((field) => field.key), path);

    const name = entry['name'];
    const folder = entry['folder'];
    const named = typeof name === 'string' && REPO_NAME.test(name);
    const placed = typeof folder === 'string' && absolutePath(folder);

    if (!named) {
      read.fail(`${path}.name`, `${path}.name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.`);
    } else if (repos.some((one) => one.name === name)) {
      read.fail(`${path}.name`, `${path}.name: ${name} is listed twice.`);
    }

    if (!placed) {
      read.fail(`${path}.folder`, `${path}.folder must be an absolute path.`);
    } else {
      const other = repos.find((one) => samePath(one.folder, folder));

      if (other !== undefined) {
        read.fail(`${path}.folder`, `${path}.folder: ${folder} is already listed as ${other.name}.`);
      }
    }

    if (named && placed) {
      repos.push({ name, folder });
    }
  });

  return repos;
}

/** `primaryRepo`: a `repos` entry's name, empty or absent for none. */
function parsePrimaryRepo(read: Reader, value: unknown, names: ReadonlySet<string>): string {
  if (value === undefined) {
    return '';
  }

  if (typeof value !== 'string') {
    read.fail('primaryRepo', 'primaryRepo must be the name of a repository in Settings › Repositories.');
    return '';
  }

  const error = repoNameError('primaryRepo', value, names);

  if (error !== null) {
    read.fail('primaryRepo', error);
  }

  return value;
}

/** Why a `repos` name a source or schedule gives is refused: none named, or one the list lacks. */
function repoNameError(path: string, value: string, names: ReadonlySet<string>): string | null {
  return value === '' || names.has(value) ? null : `${path} names ${value}, which is not in Settings › Repositories.`;
}

/** Why an old `repoRoot` key is refused. */
const movedRoot = (path: string) => `${path}.repoRoot is no longer a setting; list its folder in Settings › Repositories.`;

/** The value an unset key takes: its declared default, else empty for its type. */
function fieldDefault(field: Field): unknown {
  const given = field.default;

  switch (field.type) {
    case 'boolean':
      return given === true;
    case 'integer':
      return typeof given === 'number' ? given : 0;
    case 'list':
      return Array.isArray(given) ? [...given] : [];
    case 'map':
      return {};
    default:
      return typeof given === 'string' ? given : '';
  }
}

/** The values a section's declared fields take when none is set. */
export function fieldDefaults(fields: readonly Field[]): Record<string, unknown> {
  return Object.fromEntries(fields.map((field) => [field.key, fieldDefault(field)]));
}

/** A declared setting, checked by its type, its choices and its range; an unset one is its default. */
function fieldValue(read: Reader, section: Json, key: string, path: string, field: Field): unknown {
  const fallback = fieldDefault(field);

  switch (field.type) {
    case 'boolean':
      return read.boolean(section, key, path, fallback as boolean);
    case 'integer':
      return field.min === undefined && field.max === undefined
        ? read.wholeNumber(section, key, path, fallback as number)
        : read.integer(section, key, path, fallback as number, field.min ?? Number.MIN_SAFE_INTEGER, field.max);
    case 'list':
      return read.strings(section, key, path, fallback as string[]);
    case 'map':
      return read.stringMap(section, key, path);
    case 'path':
      return read.path(section, key, path, fallback as string);
    case 'select':
      return read.choice(section, key, path, field.options ?? [], fallback as string);
    case 'text':
      return read.string(section, key, path, fallback as string);
  }
}

/**
 * A section's declared fields, after refusing a key it does not declare; `fields are read in declaration order; `own` reads the keys that
 * hold more than their type says, such as a list of host names.
 */
function readFields(read: Reader, section: Json, path: string, fields: readonly Field[], own: Readonly<Record<string, () => unknown>> = {}): Record<string, unknown> {
  read.unknown(section, fields.map((field) => field.key), path);

  return Object.fromEntries(fields.map((field) => [field.key, own[field.key]?.() ?? fieldValue(read, section, field.key, path, field)]));
}

const declared = (fields: readonly Field[], key: string): Field => fields.find((field) => field.key === key)!;

/**
 * The `sessions` object: the provider, the shared settings, and each key a provider declares, read by its type and set at its key. A key holds
 * at most one nested object.
 */
function parseSessions(read: Reader, sessionsIn: Json, providers: ProviderDeclarations): SessionSettings {
  const ids = providers.map(([id]) => id);
  const fields = providers.flatMap(([, provider]) => provider.settings.fields);
  const parents = [...new Set(fields.flatMap((field) => (field.key.includes('.') ? [field.key.slice(0, field.key.indexOf('.'))] : [])))];

  read.unknown(sessionsIn, [...SESSIONS_FIELDS.map((field) => field.key), ...new Set(fields.map((field) => field.key.split('.')[0]!))], 'sessions');

  const sections = new Map<string, Json>([['', sessionsIn]]);

  for (const parent of parents) {
    const section = read.section(sessionsIn, parent, `sessions.${parent}`);

    read.unknown(section, fields.filter((field) => field.key.startsWith(`${parent}.`)).map((field) => field.key.slice(parent.length + 1)), `sessions.${parent}`);
    sections.set(parent, section);
  }

  // No registered provider leaves the provider empty, unless the file names one.
  const provider = ids.length === 0 && sessionsIn['provider'] === undefined ? '' : read.choice(sessionsIn, 'provider', 'sessions', ids, ids[0] ?? '');
  const concurrency = fieldValue(read, sessionsIn, 'concurrency', 'sessions', declared(SESSIONS_FIELDS, 'concurrency'));
  const byProviders: Record<string, unknown> = {};

  // Each provider's keys are read through its own declaration.
  for (const field of fields) {
    const dot = field.key.indexOf('.');
    const parent = dot === -1 ? '' : field.key.slice(0, dot);
    const key = field.key.slice(dot + 1);
    const value = fieldValue(read, sections.get(parent)!, key, parent === '' ? 'sessions' : `sessions.${parent}`, field);

    if (parent === '') {
      byProviders[key] = value;
    } else {
      byProviders[parent] = { ...(byProviders[parent] as Record<string, unknown> | undefined), [key]: value };
    }
  }

  return {
    provider,
    concurrency,
    ...byProviders,
    nodePath: read.nodePath(sessionsIn, 'nodePath', 'sessions', fieldDefault(declared(SESSIONS_FIELDS, 'nodePath')) as string),
    installHooks: fieldValue(read, sessionsIn, 'installHooks', 'sessions', declared(SESSIONS_FIELDS, 'installHooks')),
    autoStart: fieldValue(read, sessionsIn, 'autoStart', 'sessions', declared(SESSIONS_FIELDS, 'autoStart')),
  } as SessionSettings;
}

/** `sources`: each configured source's common keys, its own keys left in `options` for its kind to check; `names` are the `repos` entries' names. */
function parseSources(read: Reader, sourcesIn: Json, names: ReadonlySet<string>): Settings['sources'] {
  const sources: Record<string, SourceSettings> = {};
  const common = new Set(SOURCE_FIELDS.map((field) => field.key));

  for (const name of Object.keys(sourcesIn)) {
    const path = `sources.${name}`;
    const sourceIn = read.section(sourcesIn, name, path);
    const { enabled, repoRoot, ...rest } = sourceIn;
    const own = Object.fromEntries(Object.entries(rest).filter(([key]) => common.has(key)));
    const options = Object.fromEntries(Object.entries(rest).filter(([key]) => !common.has(key)));
    const entry = builtInSource(name)?.sourcesEntry ?? null;

    if (!NAME.test(name)) {
      read.fail(path, `${path}: a source's name must be lowercase letters, digits and hyphens.`);
    } else if (entry !== null) {
      // A built-in source has no section, so its keys get no checks of their own.
      read.fail(path, `${path}: ${entry.refused}`);
      continue;
    }

    if (enabled !== undefined) {
      read.fail(`${path}.enabled`, `${path}.enabled is not a setting; turn a source on and off in the list's header.`);
    }

    if (repoRoot !== undefined) {
      read.fail(`${path}.repoRoot`, movedRoot(path));
    }

    const values = readFields(read, own, path, SOURCE_FIELDS, { explorerFolders: () => parseExplorerFolders(read, own['explorerFolders'], path) });
    const { kind, pollIntervalSeconds, repository, triagePlaybook, setupPrompt, namespace, explorerFolders } = values as unknown as Omit<SourceSettings, 'options'> & { explorerFolders: string[] };
    const unlisted = repoNameError(`${path}.repository`, repository, names);

    if (unlisted !== null) {
      read.fail(`${path}.repository`, unlisted);
    }

    sources[name] = { kind: kind || name, pollIntervalSeconds, repository, triagePlaybook, setupPrompt, namespace, ...(explorerFolders.length > 0 ? { explorerFolders } : {}), options };
  }

  return sources;
}

function parseSchedules(read: Reader, schedulesIn: Json, names: ReadonlySet<string>): Record<string, ScheduleSettings> {
  const schedules: Record<string, ScheduleSettings> = {};

  for (const name of Object.keys(schedulesIn)) {
    const path = `schedules.${name}`;

    if (!NAME.test(name)) {
      read.fail(path, `${path}: a schedule's name must be lowercase letters, digits and hyphens.`);
      continue;
    }

    schedules[name] = parseSchedule(read, read.section(schedulesIn, name, path), path, names);
  }

  return schedules;
}

function parseAlerts(read: Reader, alertsIn: Json): AlertSettings {
  return readFields(read, alertsIn, 'alerts', ALERTS_FIELDS) as unknown as AlertSettings;
}

/** `web`, where an older key loads as its current one, which wins when both are set. */
function parseWeb(read: Reader, webIn: Json): WebSettings {
  for (const [older, current] of Object.entries(RENAMED_WEB_KEYS)) {
    if (Object.hasOwn(webIn, older) && Object.hasOwn(webIn, current)) {
      read.warn(`web.${older}`, `web.${older} is ignored because web.${current} is set; remove it.`);
    }
  }

  const all = currentWebKeys(webIn);
  const { background: _background, ...web } = all;
  const fields = readFields(
    read,
    web,
    'web',
    WEB_FIELDS,
    {
      allowedHosts: () => read.names(web, 'allowedHosts', 'web', REMOTE_HOST, 'host names such as pc.tailnet.ts.net, without a port'),
      allowedLogins: () => read.names(web, 'allowedLogins', 'web', /^[^\s,;]+$/, 'logins without spaces'),
    },
  );

  const backgroundIn = read.section(all, 'background', 'web.background');

  read.unknown(backgroundIn, BACKGROUND_SCHEMES, 'web.background');

  const background = Object.fromEntries(BACKGROUND_SCHEMES.map((scheme) => [scheme, readFields(read, read.section(backgroundIn, scheme, `web.background.${scheme}`), `web.background.${scheme}`, BACKGROUND_FIELDS)]));

  return { ...fields, background } as unknown as WebSettings;
}

/** A source's `explorerFolders`: distinct plain relative folder paths; a trailing slash is dropped. */
function parseExplorerFolders(read: Reader, value: unknown, path: string): string[] {
  if (value === undefined) {
    return [];
  }

  const folders = Array.isArray(value) ? value.map((one) => (typeof one === 'string' ? one.trim().replace(/\/+$/, '') : '')) : null;

  if (folders === null || folders.some(invalidExplorerFolder)) {
    read.fail(`${path}.explorerFolders`, `${path}.explorerFolders must be a list of folders relative to the worktree, such as out/reports, with forward slashes and no .., .git or node_modules.`);
    return [];
  }

  return [...new Set(folders)];
}

/** `plugins`: distinct module paths, each absolute or starting with `~`. */
function parsePlugins(read: Reader, value: unknown): string[] {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string' && /^(~[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(entry))) {
    read.fail('plugins', 'plugins must list module paths, each absolute or starting with ~.');
    return [];
  }

  return [...new Set(value as string[])];
}

/** A schedule's `day` in the form its period reads: a weekday's choice or a day of the month. */
const dayField = (type: Field['type']): Field => SCHEDULE_FIELDS.find((field) => field.key === 'day' && field.type === type)!;

function parseSchedule(read: Reader, entry: Json, path: string, names: ReadonlySet<string>): ScheduleSettings {
  const { repoRoot, ...rest } = entry;

  read.unknown(rest, [...new Set(SCHEDULE_FIELDS.map((field) => field.key))], path);

  if (repoRoot !== undefined) {
    read.fail(`${path}.repoRoot`, movedRoot(path));
  }

  const playbook = read.string(entry, 'playbook', path, '');
  const repo = read.string(entry, 'repo', path, '');
  const every = entry['every'] === undefined ? null : (read.choice(entry, 'every', path, declared(SCHEDULE_FIELDS, 'every').options ?? [], 'day') as SchedulePeriod);
  let day: Weekday | number | null = null;
  let at: number | null = null;

  if (playbook === '') {
    read.fail(`${path}.playbook`, `${path}.playbook must name a task playbook.`);
  }

  if (repo === '') {
    read.fail(`${path}.repo`, `${path}.repo must name a repository in Settings › Repositories.`);
  } else if (repoNameError(`${path}.repo`, repo, names) !== null) {
    read.fail(`${path}.repo`, repoNameError(`${path}.repo`, repo, names)!);
  }

  if (every === 'week') {
    const weekdays = dayField('select').options ?? [];

    day = read.choice(entry, 'day', path, weekdays, 'mon') as Weekday;

    if (entry['day'] === undefined) {
      read.fail(`${path}.day`, `${path}.day must be one of ${weekdays.join(', ')}.`);
    }
  } else if (every === 'month') {
    const { min = 1, max } = dayField('integer');

    day = read.integer(entry, 'day', path, min, min, max);

    if (entry['day'] === undefined) {
      read.fail(`${path}.day`, `${path}.day must be a whole number from ${min} to ${max}.`);
    }
  } else if (entry['day'] !== undefined) {
    read.fail(`${path}.day`, `${path}.day applies only to a weekly or monthly schedule.`);
  }

  if (every === null) {
    if (entry['at'] !== undefined) {
      read.fail(`${path}.at`, `${path}.at applies only with every.`);
    }
  } else {
    const match = typeof entry['at'] === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(entry['at']) : null;

    if (match === null) {
      read.fail(`${path}.at`, `${path}.at must be a time from 00:00 to 23:59, such as 09:00.`);
    } else {
      at = Number(match[1]) * 60 + Number(match[2]);
    }
  }

  return { playbook, repo, every, day, at };
}
