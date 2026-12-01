// The Settings editor's routes (PRD R54): reading, checking and saving settings.json from this computer's web page (architecture.md § Settings).
import { PAGE_COMMAND_PATH } from './route.js';
import type { ProviderField, ProviderSettings } from './provider.js';
import type { Route } from './route.js';
import type { Schema } from './schema.js';

export type { ProviderField, ProviderSettings };

/** A JSON value as settings.json holds it. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** settings.json as the hub read it: its value, or null and the error when it is not valid JSON. */
export interface SettingsFile {
  path: string;
  version: string | null;
  value: Json | undefined;
  error: string | null;
}

/** A source setting the editor draws, as plugin.ts's `SourceField` describes it. */
export interface PluginField {
  key: string;
  label: string;
  type: 'text' | 'integer' | 'boolean' | 'list';
  help?: string;
  default?: string | number | boolean | readonly string[];
  hint?: string;
  placeholder?: string;
  advanced?: boolean;
}

/** What `page-settings-read` answers. */
export interface EditorConfig {
  settings: SettingsFile;
  providers: readonly string[];
  /** Each provider's name, by ID; absent from an older hub. */
  providerLabels?: Readonly<Record<string, string>>;
  /** Each provider's settings, by ID. */
  providerSettings: Readonly<Record<string, ProviderSettings>>;
  templateVariables: readonly string[];
  sourceKinds: readonly string[];
  sourceLabels?: Readonly<Record<string, string>>;
  sourceFields?: Readonly<Record<string, readonly PluginField[]>>;
  inUse: Readonly<Record<string, number>>;
  enabled: Readonly<Record<string, boolean>>;
  configDir: string;
}

/** A check error and the settings path it names, such as `sources.acme.repo`. */
export interface SettingsIssue {
  path: string;
  message: string;
}

/** `issues` are the errors whose path the hub knows, each also in `errors`; an older hub sends none. */
export interface SettingsCheck {
  errors: string[];
  warnings: string[];
  issues: SettingsIssue[];
}

/** `version` is the written file's, so the editor's next save names it. */
export interface SettingsSaved {
  saved: true;
  version: string;
}

/** A draft the hub saves: the whole file's value, the version the editor read, and the config folder it read it from. */
export type SettingsSave = {
  value: unknown;
  version: string | null;
  configDir?: string;
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map((entry) => (typeof entry === 'string' ? entry : '')) : []);
const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

export function clone<T extends Json | undefined>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

const PROVIDER_FIELD_TYPES = ['text', 'path', 'select', 'boolean'];
const PROVIDER_FIELD_PLACES = ['card', 'programs', 'experiments'];

/** A provider's settings as the hub sent them; a field the editor cannot draw is left out. */
function providerSettings(value: unknown): ProviderSettings {
  const entry = isObject(value) ? value : {};
  const launch = isObject(entry['launch']) ? entry['launch'] : {};
  const fields = Array.isArray(entry['fields']) ? entry['fields'] : [];

  return {
    fields: fields.filter(
      (field): field is ProviderField & JsonObject =>
        isObject(field) &&
        typeof field['key'] === 'string' &&
        typeof field['label'] === 'string' &&
        PROVIDER_FIELD_TYPES.includes(String(field['type'])) &&
        PROVIDER_FIELD_PLACES.includes(String(field['place'])) &&
        (typeof field['default'] === 'string' || typeof field['default'] === 'boolean'),
    ),
    permissionModes: strings(entry['permissionModes']),
    launch: { permissionMode: text(launch['permissionMode']) ?? '', model: text(launch['model']) ?? '' },
  };
}

/** Reads the hub's answer to `page-settings-read`, taking a missing or mistyped part as empty. */
export function parseConfig(body: Record<string, unknown>): EditorConfig {
  const settings = isObject(body['settings']) ? body['settings'] : {};
  const record = <T>(value: unknown, read: (entry: unknown) => T): Record<string, T> => (isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, read(entry)])) : {});

  return {
    settings: { path: text(settings['path']) ?? '', version: text(settings['version']), value: settings['value'] === undefined ? undefined : clone(settings['value']), error: text(settings['error']) },
    providers: strings(body['providers']),
    providerLabels: record(body['providerLabels'], (entry) => (typeof entry === 'string' ? entry : '')),
    providerSettings: record(body['providerSettings'], providerSettings),
    templateVariables: strings(body['templateVariables']),
    sourceKinds: strings(body['sourceKinds']),
    sourceLabels: record(body['sourceLabels'], (entry) => typeof entry === 'string' ? entry : ''),
    // A field of a type the editor does not draw, such as a map, is left out.
    sourceFields: record(body['sourceFields'], (entry) => Array.isArray(entry) ? entry.filter((field): field is PluginField => isObject(field) && typeof field['key'] === 'string' && typeof field['label'] === 'string' && ['text', 'integer', 'boolean', 'list'].includes(String(field['type']))) : []),
    inUse: record(body['inUse'], (entry) => (typeof entry === 'number' ? entry : 0)),
    enabled: record(body['enabled'], (entry) => entry === true),
    configDir: text(body['configDir']) ?? '',
  };
}

/** A JSON object's schema, refusing anything else with `expected`. */
const object = <T>(expected: string, read: (body: Record<string, unknown>) => T | null): Schema<T> => ({
  parse: (value) => {
    const parsed = isObject(value) ? read(value) : null;

    return parsed === null ? { error: expected } : { value: parsed };
  },
});

/** The page's deadline for each Settings route, the page's command deadline. */
const SETTINGS_MS = 20_000;

/** settings.json with its version, and what the editor offers. */
export const SETTINGS_READ: Route<Record<string, never>, EditorConfig> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-settings-read`,
  input: object('Expected {}.', () => ({})),
  // The file and its folder must be named; the editor's offers default to none.
  response: object('Expected {settings, configDir}.', (body) => (isObject(body['settings']) && typeof body['settings']['path'] === 'string' && typeof body['configDir'] === 'string' ? parseConfig(body) : null)),
  access: { localOnly: true },
  timeoutMs: SETTINGS_MS,
};

/** The errors and warnings of a draft of settings.json. */
export const SETTINGS_CHECK: Route<{ settings: unknown }, SettingsCheck> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-settings-check`,
  input: object('Expected {settings}.', (body) => ('settings' in body ? { settings: body['settings'] } : null)),
  response: object('Expected {errors, warnings}.', (body) =>
    Array.isArray(body['errors'])
      ? {
          errors: body['errors'].map(String),
          warnings: Array.isArray(body['warnings']) ? body['warnings'].map(String) : [],
          issues: Array.isArray(body['issues']) ? body['issues'].filter((issue): issue is SettingsIssue => isObject(issue) && typeof issue['path'] === 'string' && typeof issue['message'] === 'string') : [],
        }
      : null,
  ),
  access: { localOnly: true },
  timeoutMs: SETTINGS_MS,
};

/** Writes the whole settings.json; the hub refuses with 409 and `{errors}` when the file changed since `version`, the config folder moved or the draft has errors. */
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
  access: { localOnly: true },
  timeoutMs: SETTINGS_MS,
};
