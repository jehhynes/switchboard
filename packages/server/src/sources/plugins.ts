import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registry } from '@volant/shared/registry';
import type { Issue } from '@volant/shared/settings/issue';
import type { Result, Schema } from '@volant/shared/routes/schema';
import type { Source, SourceOptionsIssue, SourceOptionsParse, SourcePlugin } from '@volant/domain/contract/source';
import type { SourceSettings } from '@volant/domain/settings/settings';
import { SOURCE_FIELDS } from '@volant/domain/settings/sections';
import { linksIn } from '@volant/domain/links/linkKinds';
import type { LinkKinds } from '@volant/domain/links/linkKinds';
import { findBash } from './bash.js';

const BASH = findBash(process.platform, process.env);

const KIND = /^[a-z0-9][a-z0-9-]*$/;

export type Loaded = { plugin: SourcePlugin } | { error: string };

/** A module's default export as a source plugin. */
export const sourcePlugin: Schema<SourcePlugin> = { parse: parsePlugin };

function parsePlugin(value: unknown): Result<SourcePlugin> {
  const plugin = value as Partial<SourcePlugin> | null;

  if (typeof plugin !== 'object' || plugin === null) {
    return { error: 'its default export is not a source plugin.' };
  }

  if (typeof plugin.kind !== 'string' || !KIND.test(plugin.kind)) {
    return { error: 'its kind must be lowercase letters, digits and hyphens.' };
  }

  if (typeof plugin.label !== 'string' || plugin.label === '' || typeof plugin.settings?.parse !== 'function' || typeof plugin.create !== 'function') {
    return { error: 'it needs a label, settings with a parse, and create.' };
  }

  if (plugin.describe !== undefined && typeof plugin.describe !== 'function') {
    return { error: 'its describe must be a function.' };
  }

  if (plugin.icon !== undefined && !isIcon(plugin.icon)) {
    return { error: 'its icon needs a numeric viewBox with positive dimensions, a path, and optional color (hex, or {dark, light} in hex), width from 1 to 64, fillRule of nonzero or evenodd, outline true and keyColor ({dark, light} in hex).' };
  }

  if (plugin.keyLabel !== undefined && (typeof plugin.keyLabel !== 'string' || !/^\S+$/.test(plugin.keyLabel))) {
    return { error: 'its keyLabel must be text without spaces.' };
  }

  if (!Array.isArray(plugin.settings.fields) || !plugin.settings.fields.every(isField)) {
    return { error: 'its settings.fields must list fields, each with a key, a label, a type of text, integer, boolean, list, map, path or select, and optional string help and hint, a default of the field\'s type, boolean advanced, and for a select its options as strings.' };
  }

  // A key every source has is read before the plugin sees its keys, so the plugin's own would never reach it.
  const common = plugin.settings.fields.find((field) => SOURCE_FIELDS.some((one) => one.key === field.key.split('.')[0]));

  if (common !== undefined) {
    return { error: `its settings.fields declares ${common.key}, which every source has.` };
  }

  return { value: plugin as SourcePlugin };
}

function isIcon(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const icon = value as Record<string, unknown>;
  const parts = typeof icon['viewBox'] === 'string' ? icon['viewBox'].trim().split(/[ ,]+/) : [];
  const box = parts.map(Number);

  return box.length === 4 && parts.every((part) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(part)) && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0 &&
    typeof icon['path'] === 'string' && icon['path'].trim() !== '' &&
    (icon['color'] === undefined || isHex(icon['color']) || isThemeColor(icon['color'])) &&
    (icon['width'] === undefined || (typeof icon['width'] === 'number' && Number.isFinite(icon['width']) && icon['width'] >= 1 && icon['width'] <= 64)) &&
    (icon['fillRule'] === undefined || icon['fillRule'] === 'nonzero' || icon['fillRule'] === 'evenodd') &&
    (icon['outline'] === undefined || icon['outline'] === true) &&
    (icon['keyColor'] === undefined || isThemeColor(icon['keyColor']));
}

const isHex = (value: unknown): boolean => typeof value === 'string' && /^#(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value);
const isThemeColor = (value: unknown): boolean => typeof value === 'object' && value !== null && isHex((value as Record<string, unknown>)['dark']) && isHex((value as Record<string, unknown>)['light']);

const FIELD_TYPES = new Set(['text', 'integer', 'boolean', 'list', 'map', 'path', 'select']);

/** Whether `value` can be a field's default: text for a text field, a whole number for an integer, and so on; a map has none. */
function isDefault(type: unknown, value: unknown): boolean {
  switch (type) {
    case 'text':
    case 'path':
    case 'select':
      return typeof value === 'string';
    case 'integer':
      return Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'list':
      return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
    default:
      return false;
  }
}

function isField(value: unknown): boolean {
  const field = value as Record<string, unknown> | null;

  return (
    typeof field === 'object' &&
    field !== null &&
    typeof field['key'] === 'string' &&
    field['key'] !== '' &&
    typeof field['label'] === 'string' &&
    FIELD_TYPES.has(field['type'] as string) &&
    ['help', 'hint'].every((key) => field[key] === undefined || typeof field[key] === 'string') &&
    (field['default'] === undefined || isDefault(field['type'], field['default'])) &&
    (field['advanced'] === undefined || typeof field['advanced'] === 'boolean') &&
    (field['type'] !== 'select' || (Array.isArray(field['options']) && field['options'].every((option) => typeof option === 'string')))
  );
}

/** Whether `plugin`'s keys would start as those of one of `others` do: by its key label, else its kind. */
function keyClash(plugin: SourcePlugin, others: readonly SourcePlugin[]): boolean {
  const starts = (one: SourcePlugin): string[] => [one.kind, ...(one.keyLabel === undefined ? [] : [one.keyLabel])];
  const own = starts(plugin);

  return others.some((other) => starts(other).some((start) => own.includes(start)));
}

/** The plugins one settings file names: the built-in ones, then those of `plugins`, and why each that failed did. */
export interface PluginSet {
  get(kind: string): SourcePlugin | undefined;
  all(): SourcePlugin[];
  errors: string[];
}

export function pluginSet(loaded: ReadonlyArray<[string, Loaded]> = [], initial: readonly SourcePlugin[] = []): PluginSet {
  const plugins = registry<SourcePlugin>();
  const errors: string[] = [];
  for (const plugin of initial) {
    plugins.add(plugin.kind, plugin);
  }

  for (const [path, entry] of loaded) {
    if ('error' in entry) {
      errors.push(`plugins: ${path}: ${entry.error}`);
    } else if (plugins.get(entry.plugin.kind) !== undefined) {
      errors.push(`plugins: ${path}: another plugin has kind ${entry.plugin.kind}.`);
    } else if (keyClash(entry.plugin, plugins.all().map(([, plugin]) => plugin))) {
      // Keys start with the kind's key label, else its name, and name workspace files, so two kinds never start keys alike.
      errors.push(`plugins: ${path}: another plugin's keys start with ${entry.plugin.keyLabel ?? entry.plugin.kind}.`);
    } else {
      plugins.add(entry.plugin.kind, entry.plugin);
    }
  }

  return { get: (kind) => plugins.get(kind), all: () => plugins.all().map(([, plugin]) => plugin), errors };
}

/**
 * Imports the modules the `plugins` setting names. A module is imported once per path, so a changed build loads when the server
 * restarts. `current` is the set of the settings in force.
 */
export class PluginRegistry {
  private readonly modules = new Map<string, Loaded>();
  current: PluginSet;

  constructor(
    private readonly home = homedir(),
    private readonly importModule: (url: string) => Promise<unknown> = (url) => import(url),
    private readonly initial: readonly SourcePlugin[] = [],
  ) {
    this.current = pluginSet([], initial);
  }

  /** Builds a source with its registered kind, from the value its kind's parse gives, and the server's source ports; or why its keys are invalid. */
  makeSource(name: string, settings: SourceSettings, linkKinds: LinkKinds): { source: Source } | { error: string } {
    const plugin = this.current.get(settings.kind);

    if (plugin === undefined) {
      return { error: noKind(settings.kind, this.current) };
    }

    const parsed = parseOptions(plugin, name, settings.options);

    if ('issues' in parsed) {
      return { error: parsed.issues.map((issue) => issue.message).join(' ') };
    }

    try {
      return { source: plugin.create(name, parsed.value, { bash: BASH, findLinks: (texts) => linksIn(linkKinds, texts) }) };
    } catch (error) {
      return { error: `sources.${name}: the ${settings.kind} plugin's create failed: ${(error as Error).message}` };
    }
  }

  kindInfo(kind: string) {
    const plugin = this.current.get(kind);

    return plugin === undefined ? undefined : { label: plugin.label, ...(plugin.icon === undefined ? {} : { icon: plugin.icon }) };
  }

  /** The set `paths` names, importing each path not imported yet. */
  async resolve(paths: readonly string[]): Promise<PluginSet> {
    const loaded: Array<[string, Loaded]> = [];
    for (const path of paths) {
      const entry = this.modules.get(path) ?? await this.importPlugin(path);
      if ('plugin' in entry) {
        this.modules.set(path, entry);
      }
      loaded.push([path, entry]);
    }

    return pluginSet(loaded, this.initial);
  }

  /** Resolves `paths` and puts that set in force. */
  async use(paths: readonly string[]): Promise<PluginSet> {
    this.current = await this.resolve(paths);

    return this.current;
  }

  private async importPlugin(path: string): Promise<Loaded> {
    const file = path.startsWith('~') ? join(this.home, path.slice(2)) : path;

    try {
      const module = (await this.importModule(pathToFileURL(file).href)) as { default?: unknown };
      const parsed = sourcePlugin.parse(module.default);

      return 'error' in parsed ? parsed : { plugin: parsed.value };
    } catch (error) {
      return { error: `it could not be loaded: ${(error as Error).message}` };
    }
  }
}

/**
 * A source's own keys as its kind's parse reads them: the value, or each issue at its settings path, with the message
 * `sources.<name>.<path> <text>`. A plugin module is outside code, so a parse that throws, or an answer that is not a value with no issues or
 * null with issues that each give a path and a text, is an issue on the source.
 */
export function parseOptions(plugin: SourcePlugin, name: string, options: Record<string, unknown>): { value: unknown } | { issues: Issue[] } {
  const path = `sources.${name}`;
  const refused = (why: string): { issues: Issue[] } => ({ issues: [{ path, message: `${path}: the ${plugin.kind} plugin's settings.parse ${why}`, scope: 'source' }] });
  let parsed: Partial<SourceOptionsParse<unknown>> | null;

  try {
    parsed = plugin.settings.parse(options) as Partial<SourceOptionsParse<unknown>> | null;
  } catch (error) {
    return refused(`failed: ${(error as Error).message}`);
  }

  const issues = typeof parsed === 'object' && parsed !== null && 'value' in parsed && Array.isArray(parsed.issues) ? Array.from(parsed.issues) : null;
  const valid = (issue: SourceOptionsIssue | undefined): boolean => typeof issue?.path === 'string' && typeof issue.text === 'string' && issue.text.trim() !== '';

  if (issues === null || (issues.length > 0 && parsed!.value !== null) || !issues.every(valid)) {
    return refused('must give a value and no issues, or null and issues that each give a path and a text.');
  }

  return issues.length === 0 ? { value: parsed!.value } : { issues: issues.map((issue) => ({ path: `${path}.${issue.path}`, message: `${path}.${issue.path} ${issue.text}`, scope: 'source' })) };
}

/** Why a source has no plugin, with why each plugin the settings name failed to load. */
export function noKind(kind: string, plugins: PluginSet = pluginSet()): string {
  return [`Volant Code has no source kind ${kind}.`, ...plugins.errors].join(' ');
}
