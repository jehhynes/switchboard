import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registry } from '@switchboard/core';
import type { Result, Schema, SourcePlugin, SourceSettings } from '@switchboard/core';
import { linksIn } from '@switchboard/core/linkKinds';
import type { LinkKinds } from '@switchboard/core/linkKinds';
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

  if (typeof plugin.label !== 'string' || plugin.label === '' || typeof plugin.optionsError !== 'function' || typeof plugin.create !== 'function') {
    return { error: 'it needs a label, optionsError and create.' };
  }

  if (plugin.describe !== undefined && typeof plugin.describe !== 'function') {
    return { error: 'its describe must be a function.' };
  }

  if (plugin.icon !== undefined && !isIcon(plugin.icon)) {
    return { error: 'its icon needs a numeric viewBox with positive dimensions, a path, and optional hex color, width from 1 to 64 and fillRule of nonzero or evenodd.' };
  }

  if (plugin.fields !== undefined && (!Array.isArray(plugin.fields) || !plugin.fields.every(isField))) {
    return { error: 'its fields must each have a key, a label, a type of text, integer, boolean, list, map, path or select, and optional string help, hint and placeholder, a default of the field\'s type, boolean advanced, and for a select its options as strings.' };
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
    (icon['color'] === undefined || (typeof icon['color'] === 'string' && /^#(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(icon['color']))) &&
    (icon['width'] === undefined || (typeof icon['width'] === 'number' && Number.isFinite(icon['width']) && icon['width'] >= 1 && icon['width'] <= 64)) &&
    (icon['fillRule'] === undefined || icon['fillRule'] === 'nonzero' || icon['fillRule'] === 'evenodd');
}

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
    ['help', 'hint', 'placeholder'].every((key) => field[key] === undefined || typeof field[key] === 'string') &&
    (field['default'] === undefined || isDefault(field['type'], field['default'])) &&
    (field['advanced'] === undefined || typeof field['advanced'] === 'boolean') &&
    (field['type'] !== 'select' || (Array.isArray(field['options']) && field['options'].every((option) => typeof option === 'string')))
  );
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
    } else {
      plugins.add(entry.plugin.kind, entry.plugin);
    }
  }

  return { get: (kind) => plugins.get(kind), all: () => plugins.all().map(([, plugin]) => plugin), errors };
}

/**
 * Imports the modules the `plugins` setting names (PRD R1). A module is imported once per path, so a changed build loads when the server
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

  /** Builds a source with its registered kind and the server's source ports. */
  makeSource(name: string, settings: SourceSettings, linkKinds: LinkKinds) {
    const plugin = this.current.get(settings.kind);

    return plugin === undefined ? { error: noKind(settings.kind, this.current) } : plugin.create(name, settings, { bash: BASH, findLinks: (texts) => linksIn(linkKinds, texts) });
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

/** Why a source has no plugin, with why each plugin the settings name failed to load. */
export function noKind(kind: string, plugins: PluginSet = pluginSet()): string {
  return [`Switchboard has no source kind ${kind}.`, ...plugins.errors].join(' ');
}
