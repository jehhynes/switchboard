// The Settings editor's routes: reading, checking and saving settings.json from local and paired web pages.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Field } from '../settings/field.js';
import type { Issue } from '../settings/issue.js';
import type { Route } from './route.js';
import { isObject } from './schema.js';
import type { Schema } from './schema.js';

export type { Field, Issue };

/** A JSON value as settings.json holds it. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** settings.json as the server read it: its value, or null and the error when it is not valid JSON. */
export interface SettingsFile {
  path: string;
  version: string | null;
  value: Json | undefined;
  error: string | null;
}

/** What `page-settings-read` answers. */
export interface EditorConfig {
  settings: SettingsFile;
  providers: readonly string[];
  /** Each provider's name, by ID. */
  providerLabels: Readonly<Record<string, string>>;
  /** Each provider's settings, by ID. */
  providerSettings: Readonly<Record<string, ProviderSettings>>;
  templateVariables: readonly string[];
  sourceKinds: readonly string[];
  sourceLabels?: Readonly<Record<string, string>>;
  sourceFields?: Readonly<Record<string, readonly Field[]>>;
  inUse: Readonly<Record<string, number>>;
  enabled: Readonly<Record<string, boolean>>;
  configDir: string;
  /** settings.json's `repos` entries, which a paired device reads only here, since it may not change them. */
  repos?: ReadonlyArray<{ name: string; folder: string }>;
  /** Whether each loaded source's tickets name their repository, so the source takes no `repository`. */
  namesRepository?: Readonly<Record<string, boolean>>;
}

/** Every error and warning of a draft, each at its settings path. */
export interface SettingsCheck {
  issues: Issue[];
}

const SCOPES: readonly string[] = ['file', 'source', 'playbook', 'warning'] satisfies readonly Issue['scope'][];

const isIssue = (value: unknown): value is Issue => isObject(value) && typeof value['path'] === 'string' && typeof value['message'] === 'string' && SCOPES.includes(value['scope'] as string);

/** `version` is the written file's, so the editor's next save names it. */
export interface SettingsSaved {
  saved: true;
  version: string;
}

/** A draft the server saves: the whole file's value, the version the editor read, and the config folder it read it from. */
export type SettingsSave = {
  value: unknown;
  version: string | null;
  configDir?: string;
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry : '')) : []);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function clone<T extends Json | undefined>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/** The field types the editor draws: all but `map`. */
const DRAWN_TYPES = ['text', 'integer', 'boolean', 'list', 'path', 'select'];

/** The declared fields as the server sent them, leaving out one the editor cannot draw, such as a map. */
function drawnFields(value: unknown): Field[] {
  return Array.isArray(value) ? value.filter((field): field is Field => isObject(field) && typeof field['key'] === 'string' && typeof field['label'] === 'string' && DRAWN_TYPES.includes(String(field['type']))) : [];
}

/** A provider's settings as the server sent them. */
function providerSettings(value: unknown): ProviderSettings {
  const entry = isObject(value) ? value : {};
  const launch = isObject(entry['launch']) ? entry['launch'] : {};

  return {
    fields: drawnFields(entry['fields']),
    permissionModes: strings(entry['permissionModes']),
    launch: { permissionMode: text(launch['permissionMode']) ?? '', model: text(launch['model']) ?? '', ...(typeof launch['mode'] === 'string' ? { mode: launch['mode'] } : {}) },
  };
}

/** Reads the server's answer to `page-settings-read`, taking a missing or mistyped part as empty. */
export function parseConfig(body: Record<string, unknown>): EditorConfig {
  const settings = isObject(body['settings']) ? body['settings'] : {};
  const record = <T>(value: unknown, read: (entry: unknown) => T): Record<string, T> => (isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, read(entry)])) : {});

  return {
    settings: { path: text(settings['path']) ?? '', version: text(settings['version']), value: settings['value'] === undefined ? undefined : clone(settings['value'] as Json), error: text(settings['error']) },
    providers: strings(body['providers']),
    providerLabels: record(body['providerLabels'], (entry) => (typeof entry === 'string' ? entry : '')),
    providerSettings: record(body['providerSettings'], providerSettings),
    templateVariables: strings(body['templateVariables']),
    sourceKinds: strings(body['sourceKinds']),
    sourceLabels: record(body['sourceLabels'], (entry) => typeof entry === 'string' ? entry : ''),
    sourceFields: record(body['sourceFields'], drawnFields),
    inUse: record(body['inUse'], (entry) => (typeof entry === 'number' ? entry : 0)),
    enabled: record(body['enabled'], (entry) => entry === true),
    configDir: text(body['configDir']) ?? '',
    repos: Array.isArray(body['repos']) ? body['repos'].flatMap((entry) => (isObject(entry) && typeof entry['name'] === 'string' && typeof entry['folder'] === 'string' ? [{ name: entry['name'], folder: entry['folder'] }] : [])) : [],
    namesRepository: record(body['namesRepository'], (entry) => entry === true),
  };
}

/** A JSON object's schema, refusing anything else with `expected`. */
const object = <T>(expected: string, read: (body: Record<string, unknown>) => T | null): Schema<T> => ({
  parse: (value) => {
    const parsed = isObject(value) ? read(value) : null;

    return parsed === null ? { error: expected } : { value: parsed };
  },
});

/** settings.json with its version, and what the editor offers. */
export const SETTINGS_READ: Route<Record<string, never>, EditorConfig> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-settings-read`,
  input: object('Expected {}.', () => ({})),
  // The file and its folder must be named; the editor's offers default to none.
  response: object('Expected {settings, configDir}.', (body) => (isObject(body['settings']) && typeof body['settings']['path'] === 'string' && typeof body['configDir'] === 'string' ? parseConfig(body) : null)),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The errors and warnings of a draft of settings.json. */
export const SETTINGS_CHECK: Route<{ settings: unknown }, SettingsCheck> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-settings-check`,
  input: object('Expected {settings}.', (body) => ('settings' in body ? { settings: body['settings'] } : null)),
  response: object('Expected {issues}, each with path, message and scope.', (body) => (Array.isArray(body['issues']) && body['issues'].every(isIssue) ? { issues: body['issues'] } : null)),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** Writes the whole settings.json; the server refuses with 409 and `{errors}` when the file changed since `version`, the config folder moved or the draft has errors. */
export const SETTINGS_SAVE: Route<SettingsSave, SettingsSaved> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-settings-save`,
  input: object('Expected {value, version}.', (body) => {
    const version = body['version'];

    // A config folder that is not text names none, so the save is not refused as moved.
    return 'value' in body && (version === null || typeof version === 'string')
      ? { value: body['value'], version, ...(typeof body['configDir'] === 'string' ? { configDir: body['configDir'] } : {}) }
      : null;
  }),
  response: object('Expected {saved, version}.', (body) => (body['saved'] === true && typeof body['version'] === 'string' ? { saved: true, version: body['version'] } : null)),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** What a provider adds to settings.json: its settings, and those of them a session of it starts with. */
export interface ProviderSettings {
  /** Its settings in settings.json's `sessions` object, keyed from there, checked by their type when the file loads. */
  fields: readonly Field[];
  /** The permission modes its sessions can run in, which a playbook run in it may name. */
  permissionModes: readonly string[];
  /**
   * The keys of its fields that hold a new session's permission mode and model, which a task playbook's own override, and, for a provider whose
   * modes switch, `mode`: a select field of `SessionMode` values holding new sessions' mode.
   */
  launch: { permissionMode: string; model: string; mode?: string };
}
