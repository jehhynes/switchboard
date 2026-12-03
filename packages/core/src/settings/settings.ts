import type { Field } from './field.js';
import type { Issue } from './issue.js';
import type { ProviderDeclarations } from '../providers/provider.js';
import { isAdhocSource, isScheduleSource } from '../sources/builtInSources.js';

/** A permission mode a provider declares (`ProviderSettings.permissionModes`). */
export type PermissionMode = string;

/** A provider's ID, which the server's provider registry resolves (PRD R22). */
export type Provider = string;

/** Codex's session defaults; `sessions.permissionMode` and `sessions.model` are Claude's. */
export interface CodexSettings {
  permissionMode: PermissionMode;
  /** Empty means Codex's default model. */
  model: string;
}

export interface SessionSettings {
  /** The agent playbook sessions run in unless the playbook names its own. */
  provider: Provider;
  concurrency: number;
  /** Claude's default mode. */
  permissionMode: PermissionMode;
  /** Empty means Claude's default model. */
  model: string;
  /** The Claude Code CLI the server and Open in terminal run; a bare name is looked up on the server's or the item window's PATH. */
  claudePath: string;
  /** The Codex CLI the server and Open in terminal run; a bare name is looked up on the server's or the item window's PATH. */
  codexPath: string;
  /** The Node.js that Switchboard's hooks and session reports run; a bare name is looked up on the running agent's PATH. */
  nodePath: string;
  codex: CodexSettings;
  installHooks: boolean;
  /** Start new Claude sessions in Code Mode; every Claude session is held in the terminal holder either way (PRD R93). Experimental, off by default. */
  codeMode: boolean;
}

export interface TriageSettings {
  model: string;
  concurrency: number;
  timeoutSeconds: number;
}

/** Fields every source has. The source plugin validates its own keys in `options`. */
export interface SourceSettings {
  /** The plugin, such as `github`; the source's name when not set, so one plugin can read several sources (PRD R3). */
  kind: string;
  pollIntervalSeconds: number;
  repoRoot: string;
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

/** A setting of a source's `options` that names a repository, such as its default repository or a label for one. */
export interface SourceRepository {
  /** `owner/name` in lowercase. */
  repository: string;
  /** The option key that names it, with `.` for a nested key, such as `repo` or `labels.acme/app`. */
  setting: string;
}

/** What shared code knows of a source from its own keys. */
export interface SourceIdentity {
  /** The repository bare keys mean (PRD R44); null when the source has none. */
  defaultRepository: SourceRepository | null;
  /** Each repository's short name on rows (PRD R27). */
  labels: (SourceRepository & { label: string })[];
  /** What no other source may read, such as a project board, even while either is off (PRD R3). */
  claims: { name: string; setting: string }[];
}

/** Weekday names in `Date.getDay()` order. */
export const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

export type Weekday = (typeof WEEKDAYS)[number];

export const SCHEDULE_PERIODS = ['day', 'week', 'month'] as const;

export type SchedulePeriod = (typeof SCHEDULE_PERIODS)[number];

/** A playbook that runs on a calendar or by hand, with no ticket from a source (PRD R82). */
export interface ScheduleSettings {
  playbook: string;
  /** The directory its sessions run in. */
  repoRoot: string;
  /** Null when it runs only by hand. */
  every: SchedulePeriod | null;
  /** A weekly schedule's weekday or a monthly one's day of the month, 1 to 31; null otherwise. */
  day: Weekday | number | null;
  /** Local time of day in minutes after midnight; null when it runs only by hand. */
  at: number | null;
}

/**
 * Which surface raises needs-you alerts (PRD R65), so one event alerts once: `auto` the installed web page while one is open, else a system
 * notification; `web` any open web page, the installed one first, else a system notification; `system` a system notification.
 */
export const ALERT_SURFACES = ['auto', 'web', 'system'] as const;

export type AlertSurface = (typeof ALERT_SURFACES)[number];

export interface AlertSettings {
  surface: AlertSurface;
}

/** How the web page's diff viewer lays out a file's sides: side by side, stacked, or side by side from 900 px and stacked under it. */
export const DIFF_LAYOUTS = ['auto', 'split', 'stacked'] as const;

export type DiffLayoutSetting = (typeof DIFF_LAYOUTS)[number];

/** Whether the diff viewer wraps long lines: always, never, or only while `auto` layout stacks the sides. */
export const DIFF_WRAPS = ['auto', 'on', 'off'] as const;

export type DiffWrapSetting = (typeof DIFF_WRAPS)[number];

/** The settings the web page reads, in a stream's `hello` and its `settings` event. */
export interface ViewSettings {
  iframeBrowser?: boolean;
  /** Fold reply details (`voice.briefReplies`). */
  briefReplies: boolean;
  /** Show message times and notes (`web.messageTimes`). */
  messageTimes: boolean;
  /** The inverse of `briefReplies`, which builds of the retired VS Code extension from before Brief replies read. */
  expandReplies: boolean;
  diffLayout: DiffLayoutSetting;
  diffWrap: DiffWrapSetting;
}

/** The web page (architecture.md § Web page). */
export interface WebSettings {
  /** The port the server serves the page on, read at server start, so an installed page keeps its address; 0 serves it only on the control port. */
  port: number;
  /** Embedded browser experiment; off by default. */
  iframeBrowser: boolean;
  /**
   * Names the page also answers as when a request comes through a local HTTPS proxy, `tailscale serve` (architecture.md § Remote access), such as
   * `pc.tailnet.ts.net`; read at server start. Empty by default, so the page answers only on this computer.
   */
  remoteHosts: string[];
  /** The `Tailscale-User-Login` values a remote request must carry, such as the operator's Tailscale login; read at server start. */
  remoteLogins: string[];
  /** At server start, adds this machine's Tailscale name to `remoteHosts` and its owner's login to `remoteLogins`, from `tailscale status --json`. */
  tailscale: boolean;
  /** The diff viewer's layout on every page (PRD R118); `auto` by default. */
  diffLayout: DiffLayoutSetting;
  /** The diff viewer's line wrapping on every page; `auto` by default. */
  diffWrap: DiffWrapSetting;
  /** Every message's line on every page shows its time and its optional marks (PRD R96); off by default. */
  messageTimes: boolean;
}

/** A DNS name with at least two labels, lowercase, that is not an IP address: the form a remote host takes. */
export const REMOTE_HOST = /^(?=.{1,253}$)(?!\d+(\.\d+)*$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;


/** The `voice` section, which keeps two page settings from when it held dictation's. */
export interface VoiceSettings {
  /**
   * Collapse details, the key kept from its earlier name Brief replies: show a reply's primary response first, its details folded under it
   * (focused mode), but the newest reply whole until a newer one comes; off, every reply shows whole.
   */
  briefReplies: boolean;
  /** The web page and system notifications play a short sound when a work item starts needing the operator (architecture.md § Needs-you alerts). */
  needsYouSound: boolean;
}

export interface Settings {
  /** Source plugin modules the server loads, each an absolute path or one starting with `~` (PRD R1). */
  plugins: string[];
  sessions: SessionSettings;
  triage: TriageSettings;
  /** The configured sources, without the built-in ones (PRD R3). */
  sources: Record<string, SourceSettings>;
  /**
   * `sources.adhoc`, which holds only the ad-hoc source's folder that New session and a task report offer, empty when not set (PRD R3, R6, R68).
   * `order` counts the configured sources settings.json lists before it, which places that folder among theirs.
   */
  adhoc: { repoRoot: string; order: number };
  schedules: Record<string, ScheduleSettings>;
  alerts: AlertSettings;
  voice: VoiceSettings;
  web: WebSettings;
}

export const DEFAULT_SETTINGS: Settings = {
  plugins: [],
  // Codex sessions default to its sandbox too; gh and git work there only with the operator's own Codex and git settings (mechanics M151).
  sessions: { provider: 'claude', concurrency: 2, permissionMode: 'auto', model: '', claudePath: 'claude', codexPath: 'codex', nodePath: 'node', codex: { permissionMode: 'auto', model: '' }, installHooks: true, codeMode: false },
  triage: { model: '', concurrency: 2, timeoutSeconds: 180 },
  sources: {},
  adhoc: { repoRoot: '', order: 0 },
  schedules: {},
  alerts: { surface: 'auto' },
  voice: { briefReplies: false, needsYouSound: true },
  web: { port: 47616, iframeBrowser: false, remoteHosts: [], remoteLogins: [], tailscale: false, diffLayout: 'auto', diffWrap: 'auto', messageTimes: false },
};

/** A source's or schedule's name: it keys tickets in the store and History. */
const NAME = /^[a-z0-9][a-z0-9-]*$/;

const SOURCE_DEFAULTS = { kind: '', pollIntervalSeconds: 300, repoRoot: '', triagePlaybook: '', setupPrompt: '', namespace: '' };

/** Whether a folder path is plain and relative, with forward slashes, and names no `.git` or node_modules, which Explore never shows. */
export function invalidExplorerFolder(folder: string): boolean {
  return folder === '' || folder.length > 400 || /[\\\0:]/.test(folder) || folder.split('/').some((part) => part === '' || part === '.' || part === '..' || ['.git', 'node_modules'].includes(part.toLowerCase()));
}

/** A valid file's settings, with a warning for each retired setting it still holds; or why the file is rejected, each a `file` issue. */
export type SettingsResult = { settings: Settings; warnings: Issue[] } | { errors: Issue[] };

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

  fail(path: string, message: string): void {
    this.errors.push({ path, message, scope: 'file' });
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
   * backslashes are turned to slashes. Its name must be `node` or `node.exe`, which is how Switchboard tells its own hook entries apart.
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

// Settings the dock and the VS Code extension used. They load with a warning, and no effect, for one release; then remove these lists and the
// alerts.surface dock case, so they become errors.
const RETIRED_SECTIONS = ['dock'];
const RETIRED_WEB_KEYS = ['chromePane'];
// Settings of spoken replies, spoken alerts, personas and the server's dictation, which were removed.
const RETIRED_VOICE_KEYS = ['voice', 'style', 'speed', 'expressive', 'outputDevice', 'halfDuplexTailMs', 'duplex', 'personas', 'playbookPersonas', 'spokenAlerts', 'alertOn', 'alertAnswerSeconds', 'operatorName', 'enabled', 'awayMinutes', 'micIdleMinutes', 'endPauseMs', 'inputDevice', 'matchThreshold', 'pitchLowFactor', 'pitchMinLowShare', 'roomHold', 'roomHoldSeconds'];

/** A warning for each retired setting in a settings.json value; alerts.surface dock loads as auto. */
export function settingsWarnings(value: unknown): Issue[] {
  if (!isObject(value)) {
    return [];
  }

  const unused = (path: string): Issue => ({ path, message: `${path} is no longer used and can be removed.`, scope: 'warning' });
  const warnings: Issue[] = [];

  for (const section of RETIRED_SECTIONS.filter((key) => value[key] !== undefined)) {
    const entry = value[section];
    const keys = isObject(entry) ? Object.keys(entry) : [];

    warnings.push(...(keys.length === 0 ? [unused(section)] : keys.map((key) => unused(`${section}.${key}`))));
  }

  const web = value['web'];

  if (isObject(web)) {
    warnings.push(...RETIRED_WEB_KEYS.filter((key) => web[key] !== undefined).map((key) => unused(`web.${key}`)));
  }

  const voice = value['voice'];

  if (isObject(voice)) {
    warnings.push(...RETIRED_VOICE_KEYS.filter((key) => voice[key] !== undefined).map((key) => unused(`voice.${key}`)));
  }

  const alerts = value['alerts'];

  if (isObject(alerts) && alerts['surface'] === 'dock') {
    warnings.push({ path: 'alerts.surface', message: 'alerts.surface dock is no longer used and can be removed; it now works as auto.', scope: 'warning' });
  }

  return warnings;
}

/**
 * Parses `settings.json`, with the settings each of `providers` declares under `sessions`. Any error outside `playbooks` rejects the whole
 * file, so the server keeps the last valid settings (PRD R42).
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
  read.unknown(root, ['plugins', 'sessions', 'triage', 'sources', 'schedules', ...RETIRED_SECTIONS, 'alerts', 'voice', 'web', 'playbooks'], ROOT);
  const plugins = parsePlugins(read, root['plugins']);
  // Each playbook is checked on its own by `parsePlaybooks`, so an invalid one is left out rather than rejecting the file.
  read.section(root, 'playbooks', 'playbooks');

  const sessionsIn = read.section(root, 'sessions', 'sessions');
  const defaults = DEFAULT_SETTINGS;
  const sessions = parseSessions(read, sessionsIn, providers);

  const triageIn = read.section(root, 'triage', 'triage');
  read.unknown(triageIn, ['model', 'concurrency', 'timeoutSeconds'], 'triage');
  const triage: TriageSettings = {
    model: read.string(triageIn, 'model', 'triage', defaults.triage.model),
    concurrency: read.integer(triageIn, 'concurrency', 'triage', defaults.triage.concurrency, 1),
    timeoutSeconds: read.integer(triageIn, 'timeoutSeconds', 'triage', defaults.triage.timeoutSeconds, 1),
  };

  const sourcesIn = read.section(root, 'sources', 'sources');
  const sources: Record<string, SourceSettings> = {};
  let adhoc = DEFAULT_SETTINGS.adhoc;

  // `sources.adhoc` is read as a source's settings, so the file is refused as before, but only its repo root is kept (PRD R3).
  for (const name of Object.keys(sourcesIn)) {
    const path = `sources.${name}`;
    const sourceIn = read.section(sourcesIn, name, path);
    const { enabled, kind, pollIntervalSeconds, repoRoot, triagePlaybook, setupPrompt, namespace, explorerFolders, ...options } = sourceIn;
    const common = { kind, pollIntervalSeconds, repoRoot, triagePlaybook, setupPrompt, namespace };

    if (!NAME.test(name)) {
      read.fail(path, `${path}: a source's name must be lowercase letters, digits and hyphens.`);
    } else if (isScheduleSource(name)) {
      read.fail(path, `${path}: schedules are set under schedules.`);
    } else if (isAdhocSource(name) && kind !== undefined) {
      read.fail(`${path}.kind`, `${path}.kind is not a setting; adhoc holds only the ad-hoc repo root.`);
    }

    if (enabled !== undefined) {
      read.fail(`${path}.enabled`, `${path}.enabled is not a setting; turn a source on and off in the list's header.`);
    }

    const root = read.string(common, 'repoRoot', path, SOURCE_DEFAULTS.repoRoot);
    const rootError = isAdhocSource(name) ? literalRootError(root) : patternError(root);

    if (rootError !== null) {
      read.fail(`${path}.repoRoot`, `${path}.repoRoot ${rootError}`);
    }

    const source: SourceSettings = {
      kind: read.string(common, 'kind', path, SOURCE_DEFAULTS.kind) || name,
      pollIntervalSeconds: read.integer(common, 'pollIntervalSeconds', path, SOURCE_DEFAULTS.pollIntervalSeconds, 10),
      repoRoot: root,
      triagePlaybook: read.string(common, 'triagePlaybook', path, SOURCE_DEFAULTS.triagePlaybook),
      setupPrompt: read.string(common, 'setupPrompt', path, SOURCE_DEFAULTS.setupPrompt),
      namespace: read.string(common, 'namespace', path, SOURCE_DEFAULTS.namespace),
      ...((folders) => (folders.length > 0 ? { explorerFolders: folders } : {}))(parseExplorerFolders(read, explorerFolders, path)),
      options,
    };

    if (isAdhocSource(name)) {
      adhoc = { repoRoot: root, order: Object.keys(sources).length };
    } else {
      sources[name] = source;
    }
  }

  const schedulesIn = read.section(root, 'schedules', 'schedules');
  const schedules: Record<string, ScheduleSettings> = {};

  for (const name of Object.keys(schedulesIn)) {
    const path = `schedules.${name}`;

    if (!NAME.test(name)) {
      read.fail(path, `${path}: a schedule's name must be lowercase letters, digits and hyphens.`);
      continue;
    }

    schedules[name] = parseSchedule(read, read.section(schedulesIn, name, path), path);
  }

  const alertsIn = read.section(root, 'alerts', 'alerts');
  read.unknown(alertsIn, ['surface'], 'alerts');
  const alerts: AlertSettings = { surface: read.choice(alertsIn['surface'] === 'dock' ? { surface: 'auto' } : alertsIn, 'surface', 'alerts', ALERT_SURFACES, defaults.alerts.surface) };

  const voiceIn = read.section(root, 'voice', 'voice');
  read.unknown(voiceIn, [...RETIRED_VOICE_KEYS, 'briefReplies', 'expandReplies', 'needsYouSound'], 'voice');

  const voice: VoiceSettings = {
    // voice.expandReplies, which Brief replies replaced, still counts as its inverse in a file with no voice.briefReplies.
    briefReplies: read.boolean(voiceIn, 'briefReplies', 'voice', !read.boolean(voiceIn, 'expandReplies', 'voice', !defaults.voice.briefReplies)),
    needsYouSound: read.boolean(voiceIn, 'needsYouSound', 'voice', defaults.voice.needsYouSound),
  };

  const webIn = read.section(root, 'web', 'web');
  read.unknown(webIn, ['port', ...RETIRED_WEB_KEYS, 'iframeBrowser', 'remoteHosts', 'remoteLogins', 'tailscale', 'diffLayout', 'diffWrap', 'messageTimes'], 'web');
  const web: WebSettings = {
    port: read.integer(webIn, 'port', 'web', defaults.web.port, 0, 65535),
    iframeBrowser: read.boolean(webIn, 'iframeBrowser', 'web', defaults.web.iframeBrowser),
    remoteHosts: read.names(webIn, 'remoteHosts', 'web', REMOTE_HOST, 'host names such as pc.tailnet.ts.net, without a port'),
    remoteLogins: read.names(webIn, 'remoteLogins', 'web', /^[^\s,;]+$/, 'logins without spaces'),
    tailscale: read.boolean(webIn, 'tailscale', 'web', defaults.web.tailscale),
    diffLayout: read.choice(webIn, 'diffLayout', 'web', DIFF_LAYOUTS, defaults.web.diffLayout),
    diffWrap: read.choice(webIn, 'diffWrap', 'web', DIFF_WRAPS, defaults.web.diffWrap),
    messageTimes: read.boolean(webIn, 'messageTimes', 'web', defaults.web.messageTimes),
  };

  return read.errors.length > 0 ? { errors: read.errors } : { settings: { plugins, sessions, triage, sources, adhoc, schedules, alerts, voice, web }, warnings: settingsWarnings(root) };
}

/**
 * The `sessions` object: the provider, the shared settings, and each key a provider declares, read by its type and set at its key. A key holds
 * at most one nested object, such as `codex.permissionMode`.
 */
function parseSessions(read: Reader, sessionsIn: Json, providers: ProviderDeclarations): SessionSettings {
  const shared = DEFAULT_SETTINGS.sessions;
  const ids = providers.map(([id]) => id);
  const fields = providers.flatMap(([, provider]) => provider.settings.fields);
  const parents = [...new Set(fields.flatMap((field) => (field.key.includes('.') ? [field.key.slice(0, field.key.indexOf('.'))] : [])))];

  read.unknown(sessionsIn, ['provider', 'concurrency', 'nodePath', 'installHooks', ...new Set(fields.map((field) => field.key.split('.')[0]!))], 'sessions');

  const sections = new Map<string, Json>([['', sessionsIn]]);

  for (const parent of parents) {
    const section = read.section(sessionsIn, parent, `sessions.${parent}`);

    read.unknown(section, fields.filter((field) => field.key.startsWith(`${parent}.`)).map((field) => field.key.slice(parent.length + 1)), `sessions.${parent}`);
    sections.set(parent, section);
  }

  // No registered provider leaves the provider empty, unless the file names one.
  const provider = ids.length === 0 && sessionsIn['provider'] === undefined ? '' : read.choice(sessionsIn, 'provider', 'sessions', ids, ids[0] ?? '');
  const concurrency = read.integer(sessionsIn, 'concurrency', 'sessions', shared.concurrency, 1, 10);
  const declared: Record<string, unknown> = {};

  for (const field of fields) {
    const dot = field.key.indexOf('.');
    const parent = dot === -1 ? '' : field.key.slice(0, dot);
    const key = field.key.slice(dot + 1);
    const value = providerSetting(read, sections.get(parent)!, key, parent === '' ? 'sessions' : `sessions.${parent}`, field);

    if (parent === '') {
      declared[key] = value;
    } else {
      declared[parent] = { ...(declared[parent] as Record<string, unknown> | undefined), [key]: value };
    }
  }

  return {
    provider,
    concurrency,
    ...declared,
    nodePath: read.nodePath(sessionsIn, 'nodePath', 'sessions', shared.nodePath),
    installHooks: read.boolean(sessionsIn, 'installHooks', 'sessions', shared.installHooks),
  } as SessionSettings;
}

/** A provider's setting, checked by its declared type; an unset one is its default, or for a field without one, empty. */
function providerSetting(read: Reader, section: Json, key: string, path: string, field: Field): unknown {
  const text = typeof field.default === 'string' ? field.default : '';

  switch (field.type) {
    case 'boolean':
      return read.boolean(section, key, path, field.default === true);
    case 'integer':
      return read.wholeNumber(section, key, path, typeof field.default === 'number' ? field.default : 0);
    case 'list':
      return read.strings(section, key, path, Array.isArray(field.default) ? [...field.default] : []);
    case 'map':
      return read.stringMap(section, key, path);
    case 'path':
      return read.path(section, key, path, text);
    case 'select':
      return read.choice(section, key, path, field.options ?? [], text);
    case 'text':
      return read.string(section, key, path, text);
  }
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

/** Why a source's repo root is not a usable pattern: `{name}` and `{owner}` each at most once, and `{owner}` only with `{name}` (PRD R16). */
function patternError(root: string): string | null {
  const count = (part: string) => root.split(part).length - 1;

  if (count('{name}') > 1 || count('{owner}') > 1) {
    return 'may hold {name} and {owner} at most once each.';
  }

  return count('{owner}') === 1 && count('{name}') === 0 ? 'holds {owner} without {name}.' : null;
}

/** Why a root that names one folder holds a pattern's placeholder. */
function literalRootError(root: string): string | null {
  return /\{(name|owner)\}/.test(root) ? 'names one folder and cannot hold {name} or {owner}.' : null;
}

function parseSchedule(read: Reader, entry: Json, path: string): ScheduleSettings {
  read.unknown(entry, ['playbook', 'repoRoot', 'every', 'day', 'at'], path);

  const playbook = read.string(entry, 'playbook', path, '');
  const repoRoot = read.string(entry, 'repoRoot', path, '');
  const every = entry['every'] === undefined ? null : read.choice(entry, 'every', path, SCHEDULE_PERIODS, 'day');
  let day: Weekday | number | null = null;
  let at: number | null = null;

  if (playbook === '') {
    read.fail(`${path}.playbook`, `${path}.playbook must name a task playbook.`);
  }

  if (literalRootError(repoRoot) !== null) {
    read.fail(`${path}.repoRoot`, `${path}.repoRoot ${literalRootError(repoRoot)}`);
  }

  if (repoRoot === '') {
    read.fail(`${path}.repoRoot`, `${path}.repoRoot must be set.`);
  }

  if (every === 'week') {
    // Listed from Monday, so the error names the days in the order people read a week.
    day = read.choice(entry, 'day', path, [...WEEKDAYS.slice(1), WEEKDAYS[0]], 'mon');

    if (entry['day'] === undefined) {
      read.fail(`${path}.day`, `${path}.day must be one of mon, tue, wed, thu, fri, sat, sun.`);
    }
  } else if (every === 'month') {
    day = read.integer(entry, 'day', path, 1, 1, 31);

    if (entry['day'] === undefined) {
      read.fail(`${path}.day`, `${path}.day must be a whole number from 1 to 31.`);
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

  return { playbook, repoRoot, every, day, at };
}
