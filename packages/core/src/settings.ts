import { ADHOC_SOURCE } from './flow.js';
import { SCHEDULE_SOURCE } from './schedule.js';

/** Claude Code's `--permission-mode` choices. */
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'] as const;

export type PermissionMode = (typeof PERMISSION_MODES)[number];

/** The modes a background Codex session can finish in; the others need a person to approve each action (mechanics M31). */
export const CODEX_PERMISSION_MODES = ['auto', 'plan', 'dontAsk', 'bypassPermissions'] as const satisfies readonly PermissionMode[];

export type CodexPermissionMode = (typeof CODEX_PERMISSION_MODES)[number];

/** The agents a session can run in (PRD R22). */
export const PROVIDERS = ['claude', 'codex'] as const;

export type Provider = (typeof PROVIDERS)[number];

export function isCodexPermissionMode(mode: string): mode is CodexPermissionMode {
  return (CODEX_PERMISSION_MODES as readonly string[]).includes(mode);
}

/** Codex's session defaults; `sessions.permissionMode` and `sessions.model` are Claude's. */
export interface CodexSettings {
  permissionMode: CodexPermissionMode;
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
  /** The Claude Code CLI the hub and Open in terminal run; a bare name is looked up on the hub's or the item window's PATH. */
  claudePath: string;
  /** The Codex CLI the hub and Open in terminal run; a bare name is looked up on the hub's or the item window's PATH. */
  codexPath: string;
  /** The Node.js that Switchboard's hooks and session reports run; a bare name is looked up on the running agent's PATH. */
  nodePath: string;
  codex: CodexSettings;
  installHooks: boolean;
  /** Ask each finished Claude session what slowed it down, for the friction-review skill (PRD R55). */
  debriefs: boolean;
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
  /** The port the hub serves the page on, read at hub start, so an installed page keeps its address; 0 serves it only on the hub's own port. */
  port: number;
  /** Embedded browser experiment; off by default. */
  iframeBrowser: boolean;
  /**
   * Names the page also answers as when a request comes through a local HTTPS proxy, `tailscale serve` (architecture.md § Remote access), such as
   * `pc.tailnet.ts.net`; read at hub start. Empty by default, so the page answers only on this computer.
   */
  remoteHosts: string[];
  /** The `Tailscale-User-Login` values a remote request must carry, such as the operator's Tailscale login; read at hub start. */
  remoteLogins: string[];
  /** At hub start, adds this machine's Tailscale name to `remoteHosts` and its owner's login to `remoteLogins`, from `tailscale status --json`. */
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


/** Dictation (architecture.md § Voice): machine-wide, off by default. */
export interface VoiceSettings {
  /** The central voice setting: no voice process, no dictation and no voice controls while off. */
  enabled: boolean;
  /**
   * Collapse details, the key kept from its earlier name Brief replies: show a reply's primary response first, its details folded behind Show more
   * (focused mode), but the newest reply whole until a newer one comes; off, every reply shows whole.
   */
  briefReplies: boolean;
  /** Minutes with the focus outside every scoped window after which the voice drops its target. */
  awayMinutes: number;
  /** The web page and system notifications play a short sound when a work item starts needing the operator (architecture.md § Needs-you alerts). */
  needsYouSound: boolean;
  /** Minutes of silence after which capture stops even with the voice here; 0 never stops it. */
  micIdleMinutes: number;
  /** The end-of-message pause in milliseconds, which turn detection shortens when the words look finished. */
  endPauseMs: number;
  /** The capture device, a case-insensitive part of its name; null for the system default. */
  inputDevice: string | null;
  /** The voice check's least match score against the enrolled voiceprint, from 0 to 1 (voice-design decision 27). */
  matchThreshold: number;
  /** The multiple of the enrolled voice's p90 pitch below which a voiced frame counts as low. */
  pitchLowFactor: number;
  /** The least share of low frames a piece needs to pass the pitch check. */
  pitchMinLowShare: number;
  /** The room hold: after the voice check hears a voice that is not the operator's, dictated turns stay in the composer unsent for a while. */
  roomHold: boolean;
  /** How long the room hold lasts after the latest voice that is not the operator's, in seconds. */
  roomHoldSeconds: number;
}

export interface Settings {
  /** Source plugin modules the hub loads, each an absolute path or one starting with `~` (PRD R1). */
  plugins: string[];
  sessions: SessionSettings;
  triage: TriageSettings;
  sources: Record<string, SourceSettings>;
  schedules: Record<string, ScheduleSettings>;
  alerts: AlertSettings;
  voice: VoiceSettings;
  web: WebSettings;
}

export const DEFAULT_SETTINGS: Settings = {
  plugins: [],
  // Codex sessions default to its sandbox too; gh and git work there only with the operator's own Codex and git settings (mechanics M151).
  sessions: { provider: 'claude', concurrency: 2, permissionMode: 'auto', model: '', claudePath: 'claude', codexPath: 'codex', nodePath: 'node', codex: { permissionMode: 'auto', model: '' }, installHooks: true, debriefs: false, codeMode: false },
  triage: { model: '', concurrency: 2, timeoutSeconds: 180 },
  sources: {},
  schedules: {},
  alerts: { surface: 'auto' },
  voice: { enabled: false, briefReplies: false, awayMinutes: 2, needsYouSound: true, micIdleMinutes: 10, endPauseMs: 3000, inputDevice: null, matchThreshold: 0.6, pitchLowFactor: 1.22, pitchMinLowShare: 0.2, roomHold: true, roomHoldSeconds: 60 },
  web: { port: 47616, iframeBrowser: false, remoteHosts: [], remoteLogins: [], tailscale: false, diffLayout: 'auto', diffWrap: 'auto', messageTimes: false },
};

/** A source's or schedule's name: it keys tickets in the store and History. */
const NAME = /^[a-z0-9][a-z0-9-]*$/;

const SOURCE_DEFAULTS = { kind: '', pollIntervalSeconds: 300, repoRoot: '', triagePlaybook: '', setupPrompt: '', namespace: '' };

/** Whether a folder path is plain and relative, with forward slashes, and names no `.git` or node_modules, which Explore never shows. */
export function invalidExplorerFolder(folder: string): boolean {
  return folder === '' || folder.length > 400 || /[\\\0:]/.test(folder) || folder.split('/').some((part) => part === '' || part === '.' || part === '..' || ['.git', 'node_modules'].includes(part.toLowerCase()));
}

/** A valid file's settings, with a warning for each retired setting it still holds; or why the file is rejected. */
export type SettingsResult = { settings: Settings; warnings: string[] } | { errors: string[] };

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The name `sessions.nodePath` must end with, after any directory. */
export const NODE_NAME = /(^|\/)node(\.exe)?$/i;

class Reader {
  readonly errors: string[] = [];

  section(parent: Json, key: string, path: string): Json {
    const value = parent[key];

    if (value === undefined) {
      return {};
    }

    if (!isObject(value)) {
      this.errors.push(`${path} must be an object.`);
      return {};
    }

    return value;
  }

  unknown(section: Json, known: readonly string[], path: string): void {
    for (const key of Object.keys(section)) {
      if (!known.includes(key)) {
        this.errors.push(`${path}.${key} is not a setting.`);
      }
    }
  }

  integer(section: Json, key: string, path: string, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
      this.errors.push(max === Number.MAX_SAFE_INTEGER ? `${path}.${key} must be a whole number of at least ${min}.` : `${path}.${key} must be a whole number from ${min} to ${max}.`);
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
      this.errors.push(`${path}.${key} must be a string.`);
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
      this.errors.push(`${path}.${key} must be true or false.`);
      return fallback;
    }

    return value;
  }

  /** A number within a range, whole or not. */
  number(section: Json, key: string, path: string, fallback: number, min: number, max: number): number {
    const value = section[key];

    if (value === undefined) {
      return fallback;
    }

    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      this.errors.push(`${path}.${key} must be a number from ${min} to ${max}.`);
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
      this.errors.push(`${path}.${key} must be a list of ${what}.`);
      return [];
    }

    return [...new Set(value.map((one: string) => one.trim().toLowerCase()))];
  }

  /** A non-empty string, or null. */
  optionalName(section: Json, key: string, path: string): string | null {
    const value = section[key];

    if (value === undefined || value === null) {
      return null;
    }

    if (typeof value !== 'string' || value.trim() === '') {
      this.errors.push(`${path}.${key} must be a device name or null.`);
      return null;
    }

    return value;
  }

  /** A string from a fixed list. */
  choice<T extends string>(section: Json, key: string, path: string, choices: readonly T[], fallback: T): T {
    const value = this.string(section, key, path, fallback);

    if (!(choices as readonly string[]).includes(value)) {
      this.errors.push(`${path}.${key} must be one of ${choices.join(', ')}.`);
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
      this.errors.push(`${path}.${key} must be a path to node or node.exe with no spaces or shell characters.`);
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
      this.errors.push(`${path}.${key} must be a path.`);
      return fallback;
    }

    return value;
  }
}

// Settings the dock and the VS Code extension used. They load with a warning, and no effect, for one release; then remove these lists and the
// alerts.surface dock case, so they become errors.
const RETIRED_SECTIONS = ['dock'];
const RETIRED_WEB_KEYS = ['chromePane'];
// Settings of spoken replies, spoken alerts and personas, which were removed.
const RETIRED_VOICE_KEYS = ['voice', 'style', 'speed', 'expressive', 'outputDevice', 'halfDuplexTailMs', 'duplex', 'personas', 'playbookPersonas', 'spokenAlerts', 'alertOn', 'alertAnswerSeconds', 'operatorName'];

/** A warning for each retired setting in a settings.json value; alerts.surface dock loads as auto. */
export function settingsWarnings(value: unknown): string[] {
  if (!isObject(value)) {
    return [];
  }

  const unused = (path: string) => `${path} is no longer used and can be removed.`;
  const warnings: string[] = [];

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
    warnings.push('alerts.surface dock is no longer used and can be removed; it now works as auto.');
  }

  return warnings;
}

/** Parses `settings.json`. Any error outside `playbooks` rejects the whole file, so the hub keeps the last valid settings (PRD R42). */
export function parseSettings(text: string): SettingsResult {
  let root: unknown;

  try {
    root = JSON.parse(text);
  } catch (error) {
    return { errors: [`settings.json is not valid JSON: ${(error as Error).message}`] };
  }

  if (!isObject(root)) {
    return { errors: ['settings.json must contain an object.'] };
  }

  const read = new Reader();
  read.unknown(root, ['plugins', 'sessions', 'triage', 'sources', 'schedules', ...RETIRED_SECTIONS, 'alerts', 'voice', 'web', 'playbooks'], 'settings');
  const plugins = parsePlugins(read, root['plugins']);
  // Each playbook is checked on its own by `parsePlaybooks`, so an invalid one is left out rather than rejecting the file.
  read.section(root, 'playbooks', 'playbooks');

  const sessionsIn = read.section(root, 'sessions', 'sessions');
  const defaults = DEFAULT_SETTINGS;
  read.unknown(sessionsIn, ['provider', 'concurrency', 'permissionMode', 'model', 'claudePath', 'codexPath', 'nodePath', 'codex', 'installHooks', 'debriefs', 'codeMode'], 'sessions');
  const codexIn = read.section(sessionsIn, 'codex', 'sessions.codex');
  read.unknown(codexIn, ['permissionMode', 'model'], 'sessions.codex');
  const sessions: SessionSettings = {
    provider: read.choice(sessionsIn, 'provider', 'sessions', PROVIDERS, defaults.sessions.provider),
    concurrency: read.integer(sessionsIn, 'concurrency', 'sessions', defaults.sessions.concurrency, 1, 10),
    permissionMode: read.choice(sessionsIn, 'permissionMode', 'sessions', PERMISSION_MODES, defaults.sessions.permissionMode),
    model: read.string(sessionsIn, 'model', 'sessions', defaults.sessions.model),
    claudePath: read.path(sessionsIn, 'claudePath', 'sessions', defaults.sessions.claudePath),
    codexPath: read.path(sessionsIn, 'codexPath', 'sessions', defaults.sessions.codexPath),
    nodePath: read.nodePath(sessionsIn, 'nodePath', 'sessions', defaults.sessions.nodePath),
    codex: {
      permissionMode: read.choice(codexIn, 'permissionMode', 'sessions.codex', CODEX_PERMISSION_MODES, defaults.sessions.codex.permissionMode),
      model: read.string(codexIn, 'model', 'sessions.codex', defaults.sessions.codex.model),
    },
    installHooks: read.boolean(sessionsIn, 'installHooks', 'sessions', defaults.sessions.installHooks),
    debriefs: read.boolean(sessionsIn, 'debriefs', 'sessions', defaults.sessions.debriefs),
    codeMode: read.boolean(sessionsIn, 'codeMode', 'sessions', defaults.sessions.codeMode),
  };

  const triageIn = read.section(root, 'triage', 'triage');
  read.unknown(triageIn, ['model', 'concurrency', 'timeoutSeconds'], 'triage');
  const triage: TriageSettings = {
    model: read.string(triageIn, 'model', 'triage', defaults.triage.model),
    concurrency: read.integer(triageIn, 'concurrency', 'triage', defaults.triage.concurrency, 1),
    timeoutSeconds: read.integer(triageIn, 'timeoutSeconds', 'triage', defaults.triage.timeoutSeconds, 1),
  };

  const sourcesIn = read.section(root, 'sources', 'sources');
  const sources: Record<string, SourceSettings> = {};

  for (const name of Object.keys(sourcesIn)) {
    const path = `sources.${name}`;
    const sourceIn = read.section(sourcesIn, name, path);
    const { enabled, kind, pollIntervalSeconds, repoRoot, triagePlaybook, setupPrompt, namespace, explorerFolders, ...options } = sourceIn;
    const common = { kind, pollIntervalSeconds, repoRoot, triagePlaybook, setupPrompt, namespace };

    if (!NAME.test(name)) {
      read.errors.push(`${path}: a source's name must be lowercase letters, digits and hyphens.`);
    } else if (name === SCHEDULE_SOURCE) {
      read.errors.push(`${path}: schedules are set under schedules.`);
    } else if (name === ADHOC_SOURCE && kind !== undefined) {
      read.errors.push(`${path}.kind is not a setting; adhoc holds only the ad-hoc repo root.`);
    }

    if (enabled !== undefined) {
      read.errors.push(`${path}.enabled is not a setting; turn a source on and off in the list's header.`);
    }

    const root = read.string(common, 'repoRoot', path, SOURCE_DEFAULTS.repoRoot);
    const rootError = name === ADHOC_SOURCE ? literalRootError(root) : patternError(root);

    if (rootError !== null) {
      read.errors.push(`${path}.repoRoot ${rootError}`);
    }

    sources[name] = {
      kind: read.string(common, 'kind', path, SOURCE_DEFAULTS.kind) || name,
      pollIntervalSeconds: read.integer(common, 'pollIntervalSeconds', path, SOURCE_DEFAULTS.pollIntervalSeconds, 10),
      repoRoot: root,
      triagePlaybook: read.string(common, 'triagePlaybook', path, SOURCE_DEFAULTS.triagePlaybook),
      setupPrompt: read.string(common, 'setupPrompt', path, SOURCE_DEFAULTS.setupPrompt),
      namespace: read.string(common, 'namespace', path, SOURCE_DEFAULTS.namespace),
      ...((folders) => (folders.length > 0 ? { explorerFolders: folders } : {}))(parseExplorerFolders(read, explorerFolders, path)),
      options,
    };
  }

  const schedulesIn = read.section(root, 'schedules', 'schedules');
  const schedules: Record<string, ScheduleSettings> = {};

  for (const name of Object.keys(schedulesIn)) {
    const path = `schedules.${name}`;

    if (!NAME.test(name)) {
      read.errors.push(`${path}: a schedule's name must be lowercase letters, digits and hyphens.`);
      continue;
    }

    schedules[name] = parseSchedule(read, read.section(schedulesIn, name, path), path);
  }

  const alertsIn = read.section(root, 'alerts', 'alerts');
  read.unknown(alertsIn, ['surface'], 'alerts');
  const alerts: AlertSettings = { surface: read.choice(alertsIn['surface'] === 'dock' ? { surface: 'auto' } : alertsIn, 'surface', 'alerts', ALERT_SURFACES, defaults.alerts.surface) };

  const voiceIn = read.section(root, 'voice', 'voice');
  read.unknown(voiceIn, ['enabled', ...RETIRED_VOICE_KEYS, 'briefReplies', 'expandReplies', 'awayMinutes', 'needsYouSound', 'micIdleMinutes', 'endPauseMs', 'inputDevice', 'matchThreshold', 'pitchLowFactor', 'pitchMinLowShare', 'roomHold', 'roomHoldSeconds'], 'voice');

  const voice: VoiceSettings = {
    enabled: read.boolean(voiceIn, 'enabled', 'voice', defaults.voice.enabled),
    // voice.expandReplies, which Brief replies replaced, still counts as its inverse in a file with no voice.briefReplies.
    briefReplies: read.boolean(voiceIn, 'briefReplies', 'voice', !read.boolean(voiceIn, 'expandReplies', 'voice', !defaults.voice.briefReplies)),
    awayMinutes: read.integer(voiceIn, 'awayMinutes', 'voice', defaults.voice.awayMinutes, 1, 1440),
    needsYouSound: read.boolean(voiceIn, 'needsYouSound', 'voice', defaults.voice.needsYouSound),
    micIdleMinutes: read.integer(voiceIn, 'micIdleMinutes', 'voice', defaults.voice.micIdleMinutes, 0, 1440),
    endPauseMs: read.integer(voiceIn, 'endPauseMs', 'voice', defaults.voice.endPauseMs, 500, 20_000),
    inputDevice: read.optionalName(voiceIn, 'inputDevice', 'voice'),
    matchThreshold: read.number(voiceIn, 'matchThreshold', 'voice', defaults.voice.matchThreshold, 0, 1),
    pitchLowFactor: read.number(voiceIn, 'pitchLowFactor', 'voice', defaults.voice.pitchLowFactor, 1, 3),
    pitchMinLowShare: read.number(voiceIn, 'pitchMinLowShare', 'voice', defaults.voice.pitchMinLowShare, 0, 1),
    roomHold: read.boolean(voiceIn, 'roomHold', 'voice', defaults.voice.roomHold),
    roomHoldSeconds: read.integer(voiceIn, 'roomHoldSeconds', 'voice', defaults.voice.roomHoldSeconds, 1, 3600),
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

  return read.errors.length > 0 ? { errors: read.errors } : { settings: { plugins, sessions, triage, sources, schedules, alerts, voice, web }, warnings: settingsWarnings(root) };
}

/** A source's `explorerFolders`: distinct plain relative folder paths; a trailing slash is dropped. */
function parseExplorerFolders(read: Reader, value: unknown, path: string): string[] {
  if (value === undefined) {
    return [];
  }

  const folders = Array.isArray(value) ? value.map((one) => (typeof one === 'string' ? one.trim().replace(/\/+$/, '') : '')) : null;

  if (folders === null || folders.some(invalidExplorerFolder)) {
    read.errors.push(`${path}.explorerFolders must be a list of folders relative to the worktree, such as out/reports, with forward slashes and no .., .git or node_modules.`);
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
    read.errors.push('plugins must list module paths, each absolute or starting with ~.');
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
    read.errors.push(`${path}.playbook must name a task playbook.`);
  }

  if (literalRootError(repoRoot) !== null) {
    read.errors.push(`${path}.repoRoot ${literalRootError(repoRoot)}`);
  }

  if (repoRoot === '') {
    read.errors.push(`${path}.repoRoot must be set.`);
  }

  if (every === 'week') {
    // Listed from Monday, so the error names the days in the order people read a week.
    day = read.choice(entry, 'day', path, [...WEEKDAYS.slice(1), WEEKDAYS[0]], 'mon');

    if (entry['day'] === undefined) {
      read.errors.push(`${path}.day must be one of mon, tue, wed, thu, fri, sat, sun.`);
    }
  } else if (every === 'month') {
    day = read.integer(entry, 'day', path, 1, 1, 31);

    if (entry['day'] === undefined) {
      read.errors.push(`${path}.day must be a whole number from 1 to 31.`);
    }
  } else if (entry['day'] !== undefined) {
    read.errors.push(`${path}.day applies only to a weekly or monthly schedule.`);
  }

  if (every === null) {
    if (entry['at'] !== undefined) {
      read.errors.push(`${path}.at applies only with every.`);
    }
  } else {
    const match = typeof entry['at'] === 'string' ? /^([01]\d|2[0-3]):([0-5]\d)$/.exec(entry['at']) : null;

    if (match === null) {
      read.errors.push(`${path}.at must be a time from 00:00 to 23:59, such as 09:00.`);
    } else {
      at = Number(match[1]) * 60 + Number(match[2]);
    }
  }

  return { playbook, repoRoot, every, day, at };
}
