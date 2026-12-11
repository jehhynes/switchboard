import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { samePath } from '@volant/domain/git/repo';
import { SOURCE_FIELDS } from '@volant/domain/settings/sections';
import { BUILT_IN_SOURCES, builtInSource } from '@volant/domain/sources/builtInSources';
import { parsePlaybook, parsePlaybooks } from '@volant/domain/settings/playbook';
import { parseSettings, withCurrentKeys } from '@volant/domain/settings/settings';
import { TEMPLATE_VARIABLES, templateError, TRIAGE_VARIABLES } from '@volant/domain/settings/template';
import type { Issue } from '@volant/shared/settings/issue';
import type { Json } from '@volant/shared/routes/settingsRoutes';
import type { Playbook, PlaybookError } from '@volant/domain/settings/playbook';
import type { Provider } from '@volant/domain/model';
import type { ProviderDeclarations } from '@volant/domain/contract/provider';
import type { RepoEntry, Settings, SourceSettings } from '@volant/domain/settings/settings';
import type { SourceIdentity } from '@volant/domain/contract/source';
import type { Result } from '@volant/shared/routes/schema';
import { noKind, parseOptions, pluginSet } from '../sources/plugins.js';
import type { PluginSet } from '../sources/plugins.js';
import { hasCheckout } from '../sessions/sessionStarts.js';
import { moveBackgroundLook } from './moveBackgroundLook.js';
import { moveRepoRoots, withoutRepoRoots } from './moveRepoRoots.js';

export interface Config {
  settings: Settings;
  /** Why settings.json was rejected; the previous settings and playbooks stay in force. */
  settingsError: string | null;
  /** The warnings the server logs for the loaded file; none when the file was rejected. */
  settingsWarnings: string[];
  playbooks: Map<string, Playbook>;
  /** The playbooks left out, each invalid on its own. */
  playbookErrors: PlaybookError[];
  /**
   * Set once the server moved settings.json's repo roots into `repos`: `written`, or why the moved file could not be written, its settings in
   * force from memory.
   */
  repoMove?: { written: true } | { unwritten: string };
}


export function settingsPath(configDir: string): string {
  return join(configDir, 'settings.json');
}

/** Why a source's own keys are invalid, which disables it: each issue its kind's parse gives, or that it has no kind. */
export function sourceIssues(name: string, kind: string, options: Record<string, unknown>, plugins: PluginSet = pluginSet()): Issue[] {
  const plugin = plugins.get(kind);

  if (plugin === undefined) {
    return [{ path: `sources.${name}`, message: `sources.${name}: ${noKind(kind, plugins)}`, scope: 'source' }];
  }

  const parsed = parseOptions(plugin, name, options);

  return 'issues' in parsed ? parsed.issues : [];
}

const NO_IDENTITY: SourceIdentity = { defaultRepository: null, labels: [], claims: [] };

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

  return parseIdentity(value) ?? { error: `the ${source.kind} plugin's describe must give defaultRepository, labels and claims.` };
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

  const defaultRepository = identity['defaultRepository'] === null ? null : fields(identity['defaultRepository'], ['repository', 'setting']);
  const labels = identity['labels'].map((label: unknown) => fields(label, ['repository', 'label', 'setting']));
  const claims = identity['claims'].map((claim: unknown) => fields(claim, ['name', 'setting']));

  if ((identity['defaultRepository'] !== null && defaultRepository === null) || labels.includes(null) || claims.includes(null)) {
    return null;
  }

  return {
    value: {
      defaultRepository: defaultRepository === null ? null : { repository: defaultRepository['repository']!.toLowerCase(), setting: defaultRepository['setting']! },
      labels: labels.map((label) => ({ repository: label!['repository']!.toLowerCase(), label: label!['label']!, setting: label!['setting']! })),
      claims: claims.map((claim) => ({ name: claim!['name']!, setting: claim!['setting']! })),
    },
  };
}

/**
 * Errors between sources, which reject the file whole: no source may take another kind's name, a default repository cannot change
 * under stored tickets, a label names one repository and no source, and no two sources may hold one claim, such as a project board,
 * including a source that is off, because an issue would then belong to both. Also gives the settings with each source's identity, which shared
 * code reads in place of the kind's own keys: the one description checked, so a plugin's later answer cannot differ from it.
 */
export function checkSources(settings: Settings, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet()): { errors: Issue[]; settings: Settings } {
  const errors: Issue[] = [];
  const add = (path: string, message: string): number => errors.push({ path, message, scope: 'file' });
  const sources: Record<string, SourceSettings> = {};
  const claims = new Map<string, string>();
  const labels = new Map<string, string>();
  // A key label, such as `gh`, starts its kind's keys, so no repository label may take one.
  const names = new Set([...Object.keys(settings.sources), ...plugins.all().flatMap((plugin) => plugin.keyLabel ?? []), ...BUILT_IN_SOURCES]);

  for (const [name, source] of Object.entries(settings.sources)) {
    const path = `sources.${name}`;

    if (source.kind !== name && plugins.get(name) !== undefined) {
      add(path, `${path}: ${name} is a source kind, so a source of kind ${source.kind} needs another name.`);
    }

    const described = identityOf(source, plugins);

    if ('error' in described) {
      add(path, `${path}: ${described.error}`);
      continue;
    }

    const identity = described.value;
    sources[name] = { ...source, identity };
    const defaultRepository = identity.defaultRepository;

    // A source whose tickets name their repository gets no second answer for them.
    if (defaultRepository !== null && source.repository !== '') {
      add(`${path}.repository`, `${path}.repository does not apply: this source's tickets name their repository, and ${defaultRepository.setting} names its default.`);
    }

    // Bare keys mean the default repository, so it cannot change under stored tickets.
    if (recorded[name] !== undefined && defaultRepository !== null && defaultRepository.repository !== recorded[name]) {
      add(`${path}.${defaultRepository.setting}`, `${path}.${defaultRepository.setting} cannot change from ${recorded[name]} while the source has tickets; add another source for ${defaultRepository.repository}.`);
    }

    for (const { repository, label, setting } of identity.labels) {
      if (names.has(label)) {
        add(`${path}.${setting}`, `${path}.${setting}: ${label} names a source.`);
      } else if (labels.has(label) && labels.get(label) !== repository) {
        add(`${path}.${setting}`, `${path}.${setting}: ${label} already labels ${labels.get(label)}.`);
      } else {
        labels.set(label, repository);
      }
    }

    for (const claim of identity.claims) {
      const other = claims.get(claim.name);

      if (other === undefined) {
        claims.set(claim.name, name);
      } else {
        add(`${path}.${claim.setting}`, `${path}.${claim.setting}: sources.${other} already reads ${claim.name}.`);
      }
    }
  }

  return { errors, settings: { ...settings, sources } };
}

/** A hash of a file's text, so a save can refuse to overwrite a change made since it was read. Null for a missing file. */
export function fileVersion(text: string): string;
export function fileVersion(text: string | null): string | null;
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

/** Writes through a temporary file, so the server's reload never reads a half-written file. */
export function writeAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

const changed = (file: string) => `${file} changed on disk after the editor read it. Discard your changes and open Settings again to load it.`;

/** The messages of {@link checkErrors}. */
export function checkSettings(value: unknown, providers: ProviderDeclarations, enabled: ReadonlySet<string>, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet(), saved: unknown = undefined): string[] {
  return checkErrors(value, providers, enabled, recorded, plugins, saved).map((issue) => issue.message);
}

/** The issues that refuse a save. */
export function checkErrors(value: unknown, providers: ProviderDeclarations, enabled: ReadonlySet<string>, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet(), saved: unknown = undefined): Issue[] {
  return checkIssues(value, providers, enabled, recorded, plugins, saved).filter((issue) => issue.scope !== 'warning');
}

/**
 * Each `repos` folder that is not a git checkout's top folder, with a `.git` directory or file, as a start requires: a warning for an entry
 * `saved` lists with that folder, so a deleted clone does not refuse every save, and an error for one added or changed.
 */
export function repoFolderIssues(repos: readonly RepoEntry[], saved: readonly RepoEntry[]): Issue[] {
  return repos.flatMap(({ name, folder }, index) =>
    hasCheckout(folder)
      ? []
      : [{ path: `repos[${index}].folder`, message: `repos[${index}].folder: ${folder} is not a git checkout's top folder.`, scope: saved.some((one) => one.name === name && samePath(one.folder, folder)) ? 'warning' : 'file' } satisfies Issue],
  );
}

/** The `repos` entries a settings value lists, none when it is not valid. */
function listedRepos(value: unknown, providers: ProviderDeclarations): RepoEntry[] {
  const parsed = parseSettings(JSON.stringify(value ?? null), providers);

  return 'errors' in parsed ? [] : parsed.settings.repos;
}

/** Why each plugin the settings name failed to load, which rejects the file. */
const pluginIssues = (plugins: PluginSet): Issue[] => plugins.errors.map((message) => ({ path: 'plugins', message, scope: 'file' }));

/**
 * Every error the server would report for these settings, with the settings `providers` declare: the file's own, which reject it whole, then the keys of each source
 * in `enabled`, which disable that source, unknown variables in `setupPrompt`, and each playbook's, which leave that playbook out.
 * Unknown template variables are included because the server finds them only when rendering fails, and a schedule's playbook because only a run
 * fails on it. With `saved`, the file's value now (null for none), each `repos` folder is checked for a checkout ({@link repoFolderIssues}).
 */
export function checkIssues(value: unknown, providers: ProviderDeclarations, enabled: ReadonlySet<string>, recorded: Readonly<Record<string, string>> = {}, plugins: PluginSet = pluginSet(), saved: unknown = undefined): Issue[] {
  const parsed = parseSettings(JSON.stringify(value), providers);

  if ('errors' in parsed) {
    return parsed.errors;
  }

  const folders = saved === undefined ? [] : repoFolderIssues(parsed.settings.repos, listedRepos(saved, providers));
  const errors = [...pluginIssues(plugins), ...checkSources(parsed.settings, recorded, plugins).errors, ...folders];

  const sourcesIn = (value as { sources?: Record<string, { setupPrompt?: string }> }).sources ?? {};

  for (const [name, sourceIn] of Object.entries(sourcesIn)) {
    const setupError = templateError(sourceIn.setupPrompt ?? '');

    if (setupError !== null) {
      errors.push({ path: `sources.${name}.setupPrompt`, message: `sources.${name}.setupPrompt: ${setupError}`, scope: 'source' });
    }

    const source = parsed.settings.sources[name];

    if (source !== undefined && enabled.has(name)) {
      errors.push(...sourceIssues(name, source.kind, source.options, plugins));
    }
  }

  const playbooks = (value as { playbooks?: Record<string, unknown> }).playbooks ?? {};

  for (const [name, entry] of Object.entries(playbooks)) {
    errors.push(...playbookIssues(name, entry, providers, parsed.settings.sessions.provider));
  }

  const { playbooks: loaded, warnings } = parsePlaybooks(playbooks, providers, parsed.settings.sessions.provider);

  // A run of a playbook that is missing or needs a worktree would fail, because a schedule has no source to set one up.
  for (const [name, schedule] of Object.entries(parsed.settings.schedules)) {
    const playbook = loaded.get(schedule.playbook);
    const path = `schedules.${name}.playbook`;

    if (playbook?.kind !== 'task') {
      errors.push({ path, message: `${path} names no task playbook: ${schedule.playbook}.`, scope: 'file' });
    } else if (playbook.requiresWorktree) {
      errors.push({ path, message: `${path} names ${schedule.playbook}, which needs a worktree that a schedule cannot set up.`, scope: 'file' });
    }
  }

  return [...errors, ...parsed.warnings, ...warnings];
}

/** A playbook entry's parse error and its unknown template variable, so the operator sees both at once, each at the key it names where it names one. */
function playbookIssues(name: string, entry: unknown, providers: ProviderDeclarations, defaultProvider: Provider): Issue[] {
  const parsed = parsePlaybook(name, entry, providers, defaultProvider);
  const issue = (message: string, key?: string): Issue => ({ path: key === undefined ? `playbooks.${name}` : `playbooks.${name}.${key}`, message: `playbooks.${name}: ${message}`, scope: 'playbook' });
  const errors = 'error' in parsed ? [issue(parsed.error, parsed.key)] : [];
  const fields = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
  const template = fields['template'];

  if (typeof template === 'string') {
    const unknown = templateError(template, fields['kind'] === 'triage' ? TRIAGE_VARIABLES : TEMPLATE_VARIABLES);

    if (unknown !== null) {
      errors.push(issue(unknown, 'template'));
    }
  }

  return errors;
}

export interface SettingsFile {
  path: string;
  version: string | null;
  /** The parsed JSON, `{}` for a missing file, or null when the file is not JSON. */
  value: Json;
  /** Why the file cannot be edited as JSON. */
  error: string | null;
}

/** Reads settings.json for the settings editor, valid or not, with older keys under their current names so a save writes those. */
export function readSettingsFile(configDir: string): SettingsFile {
  const path = settingsPath(configDir);
  const text = readText(path);
  const file: SettingsFile = { path, version: fileVersion(text), value: {}, error: null };

  if (text === null) {
    return file;
  }

  try {
    return { ...file, value: withCurrentKeys(JSON.parse(text)) as Json };
  } catch (error) {
    return { ...file, value: null, error: `settings.json is not valid JSON: ${(error as Error).message}` };
  }
}

/** The plugin paths a settings value names, or null when it is not valid settings. */
export function pluginPaths(value: unknown, providers: ProviderDeclarations): string[] | null {
  const parsed = parseSettings(JSON.stringify(value), providers);

  return 'errors' in parsed ? null : parsed.settings.plugins;
}

/** settings.json's text from one read, so the plugins resolved for it and the settings loaded from it agree: null for a missing file, or why it could not be read. */
export type SettingsText = { text: string | null } | { error: string };

export function readSettingsText(configDir: string): SettingsText {
  try {
    return { text: readText(settingsPath(configDir)) };
  } catch (error) {
    return { error: (error as Error).message };
  }
}

/**
 * The plugin paths settings.json names, or null when it is unreadable or invalid, so the plugins in force stay. Old repo roots are ignored here:
 * the plugins' repositories are needed to move them.
 */
export function filePluginPaths(read: SettingsText, providers: ProviderDeclarations): string[] | null {
  if ('error' in read) {
    return null;
  }

  if (read.text === null) {
    return [];
  }

  try {
    // As the file loads once its old keys move, so a file that still holds them names its plugins.
    const file: unknown = JSON.parse(read.text);

    return pluginPaths(withoutRepoRoots(moveBackgroundLook(file)?.value ?? file), providers);
  } catch {
    return null;
  }
}

/** A file's parsed value, undefined for a missing or invalid one. */
function savedValue(text: string | null): unknown {
  try {
    return text === null ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A save's refusal, or the version of the text it wrote, so the editor can keep editing over it. */
export type SaveResult = { errors: string[]; version: null } | { errors: []; version: string };

/** Writes settings.json as formatted JSON. Refuses when the file changed since `version` was read, or with the errors of {@link checkSettings}. */
export function saveSettings(
  configDir: string,
  value: unknown,
  version: string | null,
  providers: ProviderDeclarations,
  enabled: ReadonlySet<string>,
  recorded: Readonly<Record<string, string>> = {},
  plugins: PluginSet = pluginSet(),
): SaveResult {
  const path = settingsPath(configDir);
  const before = readText(path);

  if (fileVersion(before) !== version) {
    return { errors: [changed('settings.json')], version: null };
  }

  const errors = checkSettings(value, providers, enabled, recorded, plugins, savedValue(before) ?? null);

  if (errors.length > 0) {
    return { errors, version: null };
  }

  const text = `${JSON.stringify(value, null, 2)}\n`;

  writeAtomic(path, text);
  return { errors: [], version: fileVersion(text) };
}

/** Reads settings.json and loads it with {@link configOf}. */
export function loadConfig(
  configDir: string,
  providers: ProviderDeclarations,
  previous: Config | undefined = undefined,
  recorded: Readonly<Record<string, string>> = {},
  plugins: PluginSet = pluginSet(),
): Config {
  return configOf(readSettingsText(configDir), providers, previous, recorded, plugins);
}

/**
 * settings.json's settings and playbooks, with the settings `providers` declare and the source kinds of `plugins`, which were resolved for
 * this same text. A missing file means the defaults and no playbooks; an invalid one keeps `previous`, by default the defaults.
 * `recorded` holds the default repository each source's tickets record, which the file may not change.
 */
export function configOf(
  read: SettingsText,
  providers: ProviderDeclarations,
  previous: Config | undefined = undefined,
  recorded: Readonly<Record<string, string>> = {},
  plugins: PluginSet = pluginSet(),
): Config {
  const defaults = (): Config => ({ settings: (parseSettings('{}', providers) as { settings: Settings }).settings, settingsError: null, settingsWarnings: [], playbooks: new Map(), playbookErrors: [] });
  const rejected = (errors: readonly Issue[]): Config => ({ ...(previous ?? defaults()), settingsError: errors.map((issue) => issue.message).join(' '), settingsWarnings: [] });

  if ('error' in read) {
    return { ...(previous ?? defaults()), settingsError: `settings.json could not be read: ${read.error}`, settingsWarnings: [] };
  }

  if (read.text === null) {
    return defaults();
  }

  const parsed = parseSettings(read.text, providers);

  if ('errors' in parsed) {
    return rejected(parsed.errors);
  }

  const sources = checkSources(parsed.settings, recorded, plugins);
  const errors = [...pluginIssues(plugins), ...sources.errors];

  if (errors.length > 0) {
    return rejected(errors);
  }

  const { playbooks, errors: playbookErrors, warnings } = parsePlaybooks((JSON.parse(read.text) as { playbooks?: unknown }).playbooks, providers, parsed.settings.sessions.provider);

  return { settings: sources.settings, settingsError: null, settingsWarnings: [...parsed.warnings, ...warnings].map((issue) => issue.message), playbooks, playbookErrors };
}

/** Each source's default repository as its kind describes it from settings.json's own keys, for a file the parse may still refuse. */
function fileIdentities(file: unknown, plugins: PluginSet): Record<string, string> {
  const sourcesIn = typeof file === 'object' && file !== null ? (file as { sources?: unknown }).sources : undefined;
  const common = new Set(['enabled', 'repoRoot', ...SOURCE_FIELDS.map((field) => field.key)]);
  const identities: Record<string, string> = {};

  if (typeof sourcesIn !== 'object' || sourcesIn === null) {
    return identities;
  }

  for (const [name, entry] of Object.entries(sourcesIn as Record<string, unknown>)) {
    if (typeof entry !== 'object' || entry === null || builtInSource(name) !== null) {
      continue;
    }

    const fields = entry as Record<string, unknown>;
    const kind = typeof fields['kind'] === 'string' && fields['kind'] !== '' ? fields['kind'] : name;
    const options = Object.fromEntries(Object.entries(fields).filter(([key]) => !common.has(key)));
    const described = identityOf({ kind, options } as SourceSettings, plugins);

    identities[name] = 'value' in described ? (described.value.defaultRepository?.repository ?? '') : '';
  }

  return identities;
}

/**
 * settings.json's text with the one background's Dim and Blur moved to the dark scheme's ({@link moveBackgroundLook}) and its repo roots moved
 * into `repos` ({@link moveRepoRoots}), formatted as a save writes it, with a line for each moved key and whether repo roots moved; or why the
 * repo roots are not moved, which a result that would not load is too; null when the text holds no old key, or only the background's in a file
 * that would not load, whose parse then says why.
 */
export function movedSettings(
  read: SettingsText,
  providers: ProviderDeclarations,
  recorded: Readonly<Record<string, string>>,
  plugins: PluginSet,
  stored: Readonly<Record<string, readonly string[]>>,
  home: string,
): { text: string; lines: string[]; repos: boolean } | { refused: string } | null {
  if ('error' in read || read.text === null) {
    return null;
  }

  let file: unknown;

  try {
    file = JSON.parse(read.text);
  } catch {
    return null;
  }

  const look = moveBackgroundLook(file);
  const moved = moveRepoRoots(look?.value ?? file, fileIdentities(file, plugins), stored, home);

  if (moved !== null && 'refused' in moved) {
    return { refused: `Repo roots were not moved to Settings › Repositories: ${moved.refused}` };
  }

  if (moved === null && look === null) {
    return null;
  }

  const text = `${JSON.stringify(moved?.value ?? look!.value, null, 2)}\n`;
  const loaded = configOf({ text }, providers, undefined, recorded, plugins);

  if (loaded.settingsError === null) {
    return { text, lines: [...(look?.lines ?? []), ...(moved?.lines ?? [])], repos: moved !== null };
  }

  return moved === null ? null : { refused: `Repo roots were not moved to Settings › Repositories: ${loaded.settingsError}` };
}
