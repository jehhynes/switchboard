import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  ADHOC_SOURCE,
  DEFAULT_SETTINGS,
  parsePlaybook,
  parsePlaybooks,
  parseSettings,
  SCHEDULE_SOURCE,
  TEMPLATE_VARIABLES,
  templateError,
  TRIAGE_VARIABLES,
} from '@switchboard/core';
import type { Playbook, PlaybookError, Provider, Result, Settings, SourceIdentity, SourceSettings } from '@switchboard/core';
import { pluginSet } from './plugins.js';
import type { PluginSet } from './plugins.js';

export interface Config {
  settings: Settings;
  /** Why settings.json was rejected; the previous settings and playbooks stay in force (PRD R42). */
  settingsError: string | null;
  /** The retired settings the loaded file still holds, which the hub logs; none when the file was rejected. */
  settingsWarnings: string[];
  playbooks: Map<string, Playbook>;
  /** The playbooks left out, each invalid on its own. */
  playbookErrors: PlaybookError[];
}


export function settingsPath(configDir: string): string {
  return join(configDir, 'settings.json');
}

/** Why a source's own keys are invalid, or null. */
export function sourceOptionsError(name: string, kind: string, options: Record<string, unknown>, plugins: PluginSet = pluginSet()): string | null {
  const plugin = plugins.get(kind);

  return plugin === undefined ? `sources.${name}: ${noKind(kind, plugins)}` : plugin.optionsError(options, name);
}

const NO_IDENTITY: SourceIdentity = { home: null, labels: [], claims: [] };

/** What a source's kind says of its keys, or why a plugin's answer is unusable; nothing for a kind without `describe` or without a plugin. */
function identityOf(source: SourceSettings, plugins: PluginSet = pluginSet()): Result<SourceIdentity> {
  const describe = plugins.get(source.kind)?.describe;

  if (describe === undefined) {
    return { value: NO_IDENTITY };
  }

  let value: unknown;

  try {
    value = describe(source.options);
  } catch (error) {
    return { error: `the ${source.kind} plugin's describe failed: ${(error as Error).message}` };
  }

  return parseIdentity(value) ?? { error: `the ${source.kind} plugin's describe must give home, labels and claims.` };
}

/** A plugin's description as fresh plain objects with only the declared fields and repositories in lowercase; null when malformed. */
function parseIdentity(value: unknown): { value: SourceIdentity } | null {
  const fields = (entry: unknown, keys: string[]): Record<string, string> | null => {
    const record = entry as Record<string, unknown> | null;

    return typeof record === 'object' && record !== null && keys.every((key) => typeof record[key] === 'string') ? Object.fromEntries(keys.map((key) => [key, record[key] as string])) : null;
  };
  const identity = value as Record<string, unknown> | null;

  if (typeof identity !== 'object' || identity === null || !Array.isArray(identity['labels']) || !Array.isArray(identity['claims'])) {
    return null;
  }

  const home = identity['home'] === null ? null : fields(identity['home'], ['repository', 'setting']);
  const labels = identity['labels'].map((label: unknown) => fields(label, ['repository', 'label', 'setting']));
  const claims = identity['claims'].map((claim: unknown) => fields(claim, ['name', 'setting']));

  if ((identity['home'] !== null && home === null) || labels.includes(null) || claims.includes(null)) {
    return null;
  }

  return {
    value: {
      home: home === null ? null : { repository: home['repository']!.toLowerCase(), setting: home['setting']! },
      labels: labels.map((label) => ({ repository: label!['repository']!.toLowerCase(), label: label!['label']!, setting: label!['setting']! })),
      claims: claims.map((claim) => ({ name: claim!['name']!, setting: claim!['setting']! })),
    },
  };
}

/**
 * Errors between sources, which reject the file whole (PRD R42): no source may take another kind's name, a home repository cannot change
 * under stored tickets, a label names one repository and no source, and no two sources may hold one claim, such as a project board,
 * including a source that is off, because an issue would then belong to both. Also gives the settings with each source's identity, which shared
 * code reads in place of the kind's own keys: the one description checked, so a plugin's later answer cannot differ from it.
 */
export function checkSources(settings: Settings, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet()): { errors: string[]; settings: Settings } {
  const errors: string[] = [];
  const sources: Record<string, SourceSettings> = {};
  const claims = new Map<string, string>();
  const labels = new Map<string, string>();
  const names = new Set([...Object.keys(settings.sources), 'gh', ADHOC_SOURCE, SCHEDULE_SOURCE]);

  for (const [name, source] of Object.entries(settings.sources)) {
    const path = `sources.${name}`;

    if (source.kind !== name && plugins.get(name) !== undefined) {
      errors.push(`${path}: ${name} is a source kind, so a source of kind ${source.kind} needs another name.`);
    }

    const described = identityOf(source, plugins);

    if ('error' in described) {
      errors.push(`${path}: ${described.error}`);
      continue;
    }

    const identity = described.value;
    sources[name] = { ...source, identity };
    const home = identity.home;

    // Bare keys mean the home repository, so it cannot change under stored tickets (PRD R44).
    if (recorded[name] !== undefined && home !== null && home.repository !== recorded[name]) {
      errors.push(`${path}.${home.setting} cannot change from ${recorded[name]} while the source has tickets; add another source for ${home.repository}.`);
    }

    for (const { repository, label, setting } of identity.labels) {
      if (names.has(label)) {
        errors.push(`${path}.${setting}: ${label} names a source.`);
      } else if (labels.has(label) && labels.get(label) !== repository) {
        errors.push(`${path}.${setting}: ${label} already labels ${labels.get(label)}.`);
      } else {
        labels.set(label, repository);
      }
    }

    for (const claim of identity.claims) {
      const other = claims.get(claim.name);

      if (other === undefined) {
        claims.set(claim.name, name);
      } else {
        errors.push(`${path}.${claim.setting}: sources.${other} already reads ${claim.name}.`);
      }
    }
  }

  return { errors, settings: { ...settings, sources } };
}

/** Why a source has no plugin, with why each plugin the settings name failed to load. */
export function noKind(kind: string, plugins: PluginSet = pluginSet()): string {
  return [`Switchboard has no source kind ${kind}.`, ...plugins.errors].join(' ');
}

/** A hash of a file's text, so a save can refuse to overwrite a change made since it was read. Null for a missing file. */
export function fileVersion(text: string | null): string | null {
  return text === null ? null : createHash('sha256').update(text).digest('hex');
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    throw error;
  }
}

/** Writes through a temporary file, so the hub's reload never reads a half-written file. */
function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

const changed = (file: string) => `${file} changed on disk after the editor read it. Discard your changes and open Settings again to load it.`;

/**
 * Every error the hub would report for these settings: the file's own, which reject it whole (PRD R42), then the keys of each source
 * in `enabled`, which disable that source, unknown variables in `setupPrompt`, and each playbook's, as `playbooks.<name>: <error>`,
 * which leave that playbook out. Unknown template variables are included because the hub finds them only when rendering fails.
 */
export function checkSettings(value: unknown, enabled: ReadonlySet<string>, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet()): string[] {
  const parsed = parseSettings(JSON.stringify(value));

  if ('errors' in parsed) {
    return parsed.errors;
  }

  const errors = [...plugins.errors, ...checkSources(parsed.settings, recorded, plugins).errors];

  for (const [name, source] of Object.entries(parsed.settings.sources)) {
    const setupError = templateError(source.setupPrompt);

    if (setupError !== null) {
      errors.push(`sources.${name}.setupPrompt: ${setupError}`);
    }

    const error = enabled.has(name) && name !== ADHOC_SOURCE ? sourceOptionsError(name, source.kind, source.options, plugins) : null;

    if (error !== null) {
      errors.push(error);
    }
  }

  const playbooks = (value as { playbooks?: Record<string, unknown> }).playbooks ?? {};

  for (const [name, entry] of Object.entries(playbooks)) {
    errors.push(...playbookErrors(name, entry, parsed.settings.sessions.provider).map((error) => `playbooks.${name}: ${error}`));
  }

  const loaded = parsePlaybooks(playbooks, parsed.settings.sessions.provider).playbooks;

  // A run of a playbook that is missing or needs a worktree would fail, because a schedule has no source to set one up (PRD R82).
  for (const [name, schedule] of Object.entries(parsed.settings.schedules)) {
    const playbook = loaded.get(schedule.playbook);

    if (playbook?.kind !== 'task') {
      errors.push(`schedules.${name}.playbook names no task playbook: ${schedule.playbook}.`);
    } else if (playbook.requiresWorktree) {
      errors.push(`schedules.${name}.playbook names ${schedule.playbook}, which needs a worktree that a schedule cannot set up.`);
    }
  }

  return errors;
}

/** A playbook entry's parse error and its unknown template variable, so the operator sees both at once. */
function playbookErrors(name: string, entry: unknown, defaultProvider: Provider): string[] {
  const parsed = parsePlaybook(name, entry, defaultProvider);
  const errors = 'error' in parsed ? [parsed.error] : [];
  const fields = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
  const template = fields['template'];

  if (typeof template === 'string') {
    const unknown = templateError(template, fields['kind'] === 'triage' ? TRIAGE_VARIABLES : TEMPLATE_VARIABLES);

    if (unknown !== null) {
      errors.push(unknown);
    }
  }

  return errors;
}

export interface SettingsFile {
  path: string;
  version: string | null;
  /** The parsed JSON, `{}` for a missing file, or null when the file is not JSON. */
  value: unknown;
  /** Why the file cannot be edited as JSON. */
  error: string | null;
}

/**
 * settings.json's value with `voice.expandReplies`, which Brief replies replaced, moved to its inverse `voice.briefReplies` unless that is set, so
 * the editors show Brief replies as the hub reads it and their next save writes only the new key; a value that is not true or false, old or new,
 * is left for the editors to show as an error.
 */
export function withBriefReplies(value: unknown): unknown {
  const isRecord = (one: unknown): one is Record<string, unknown> => typeof one === 'object' && one !== null && !Array.isArray(one);
  const voice = isRecord(value) ? value['voice'] : undefined;

  if (!isRecord(voice) || typeof voice['expandReplies'] !== 'boolean') {
    return value;
  }

  const { expandReplies, ...rest } = voice;

  return { ...(value as Record<string, unknown>), voice: 'briefReplies' in rest ? rest : { ...rest, briefReplies: !expandReplies } };
}

/** Reads settings.json for the settings editor, valid or not. */
export function readConfigFile(configDir: string): SettingsFile {
  const path = settingsPath(configDir);
  const text = readText(path);
  const file: SettingsFile = { path, version: fileVersion(text), value: {}, error: null };

  if (text === null) {
    return file;
  }

  try {
    return { ...file, value: withBriefReplies(JSON.parse(text)) };
  } catch (error) {
    return { ...file, value: null, error: `settings.json is not valid JSON: ${(error as Error).message}` };
  }
}

/** The plugin paths a settings value names, or null when it is not valid settings. */
export function pluginPaths(value: unknown): string[] | null {
  const parsed = parseSettings(JSON.stringify(value));

  return 'errors' in parsed ? null : parsed.settings.plugins;
}

/** The plugin paths settings.json names, or null when it is missing or invalid, so the plugins in force stay. */
export function filePluginPaths(configDir: string): string[] | null {
  const text = readText(settingsPath(configDir));

  if (text === null) {
    return [];
  }

  try {
    return pluginPaths(JSON.parse(text));
  } catch {
    return null;
  }
}

/** A save's refusal, or the version of the text it wrote, so the editor can keep editing over it. */
export type SaveResult = { errors: string[]; version: string | null };

/** Writes settings.json as formatted JSON. Refuses when the file changed since `version` was read, or with the errors of {@link checkSettings}. */
export function saveSettings(
  configDir: string,
  value: unknown,
  version: string | null,
  enabled: ReadonlySet<string>,
  recorded: Readonly<Record<string, string>> = {},
  plugins: PluginSet = pluginSet(),
): SaveResult {
  const path = settingsPath(configDir);

  if (fileVersion(readText(path)) !== version) {
    return { errors: [changed('settings.json')], version: null };
  }

  const errors = checkSettings(value, enabled, recorded, plugins);

  if (errors.length > 0) {
    return { errors, version: null };
  }

  const text = `${JSON.stringify(value, null, 2)}\n`;

  writeAtomic(path, text);
  return { errors: [], version: fileVersion(text) };
}

/**
 * Reads settings.json. A missing file means the defaults and no playbooks; an invalid one keeps `previous` (PRD R42). `recorded` holds the
 * home repository each source's tickets record, which the file may not change.
 */
export function loadConfig(
  configDir: string,
  previous: Config = { settings: DEFAULT_SETTINGS, settingsError: null, settingsWarnings: [], playbooks: new Map(), playbookErrors: [] },
  recorded: Readonly<Record<string, string>> = {},
  plugins: PluginSet = pluginSet(),
): Config {
  let text: string;

  try {
    text = readFileSync(settingsPath(configDir), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { settings: DEFAULT_SETTINGS, settingsError: null, settingsWarnings: [], playbooks: new Map(), playbookErrors: [] };
    }

    return { ...previous, settingsError: `settings.json could not be read: ${(error as Error).message}`, settingsWarnings: [] };
  }

  const parsed = parseSettings(text);

  if ('errors' in parsed) {
    return { ...previous, settingsError: parsed.errors.join(' '), settingsWarnings: [] };
  }

  const sources = checkSources(parsed.settings, recorded, plugins);
  const rejected = [...plugins.errors, ...sources.errors];

  if (rejected.length > 0) {
    return { ...previous, settingsError: rejected.join(' '), settingsWarnings: [] };
  }

  const { playbooks, errors } = parsePlaybooks((JSON.parse(text) as { playbooks?: unknown }).playbooks, parsed.settings.sessions.provider);

  return { settings: sources.settings, settingsError: null, settingsWarnings: parsed.warnings, playbooks, playbookErrors: errors };
}
