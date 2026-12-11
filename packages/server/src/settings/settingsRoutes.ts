import { clone, SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE } from '@volant/shared/routes/settingsRoutes';
import type { Json } from '@volant/shared/routes/settingsRoutes';
import { REFUSAL } from '@volant/shared/routes/route';
import { TEMPLATE_VARIABLES } from '@volant/domain/settings/template';
import type { ProviderDeclarations } from '@volant/domain/contract/provider';
import type { Snapshot } from '../read-model/snapshot.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import type { PluginRegistry } from '../sources/plugins.js';
import { checkIssues, pluginPaths, readSettingsFile, saveSettings } from './config.js';
import type { Config } from './config.js';

export interface SettingsRoutesDeps {
  /** The folder holding settings.json. */
  configDir: string;
  providers: ProviderDeclarations;
  plugins: Pick<PluginRegistry, 'current' | 'resolve'>;
  config(): Config;
  /** The sources turned on now. */
  enabled(): ReadonlySet<string>;
  /** The default repository each source's tickets record, which the file may not change. */
  recorded(): Readonly<Record<string, string>>;
  snapshot(): Snapshot;
}

const LOCAL_ONLY_REPLY = {
  status: 403 as const,
  body: { error: 'Do this from the page on the computer that runs Volant Code.', code: REFUSAL.localOnly },
};

/** The Settings editor's routes: settings.json read with what the editor offers, a draft checked, and saved. */
export function settingsRoutes({ configDir, providers, plugins, config, enabled, recorded, snapshot }: SettingsRoutesDeps): RouteHandler[] {
  const remoteAllow = buildRemoteAllowTree(providers);

  /** Why a write from a Settings window that read another config folder is refused, or null; a body without `configDir` names none. */
  const movedFrom = (read: unknown): string | null =>
    typeof read === 'string' && read !== configDir ? `The config folder is now ${configDir}, not ${read}. Settings reads it again; make your change there.` : null;

  return [
    handleRoute(SETTINGS_READ, async (_input, context) => {
      const file = readSettingsFile(configDir);
      const settings = context.remote && isPlainObject(file.value) ? { ...file, value: projectRemote(file.value, remoteAllow) } : file;

      return {
        status: 200,
        body: {
          settings,
          configDir,
          providers: providers.map(([id]) => id),
          providerLabels: Object.fromEntries(providers.map(([id, { label }]) => [id, label])),
          providerSettings: Object.fromEntries(providers.map(([id, { settings }]) => [id, settings])),
          templateVariables: [...TEMPLATE_VARIABLES],
          sourceKinds: plugins.current.all().map((plugin) => plugin.kind),
          sourceLabels: Object.fromEntries(plugins.current.all().map((plugin) => [plugin.kind, plugin.label])),
          sourceFields: Object.fromEntries(plugins.current.all().map((plugin) => [plugin.kind, plugin.settings.fields])),
          inUse: openPlaybooks(snapshot()),
          enabled: Object.fromEntries(Object.keys(config().settings.sources).map((name) => [name, enabled().has(name)])),
          repos: listedRepos(file.value),
          namesRepository: Object.fromEntries(Object.entries(config().settings.sources).map(([name, source]) => [name, (source.identity?.defaultRepository ?? null) !== null])),
        },
      };
    }),
    handleRoute(SETTINGS_CHECK, async ({ settings }, context) => {
      if (context.remote) {
        if (hasDisallowedKeys(settings, remoteAllow)) {
          return LOCAL_ONLY_REPLY;
        }

        const onDisk = readSettingsFile(configDir).value;
        const merged = isPlainObject(settings) ? mergeRemote(isPlainObject(onDisk) ? onDisk : {}, settings, remoteAllow) : settings;
        // Remote checks never load plugin modules from the submitted draft; only already-stored local plugins resolve.
        const draft = await plugins.resolve(pluginPaths(onDisk, providers) ?? []);

        return { status: 200, body: { issues: checkIssues(merged, providers, enabled(), recorded(), draft, onDisk ?? null) } };
      }

      const draft = await plugins.resolve(pluginPaths(settings, providers) ?? []);

      return { status: 200, body: { issues: checkIssues(settings, providers, enabled(), recorded(), draft, readSettingsFile(configDir).value ?? null) } };
    }),
    handleRoute(SETTINGS_SAVE, async ({ value, version, configDir: read }, context): Promise<ReplyTo<typeof SETTINGS_SAVE>> => {
      const moved = movedFrom(read);

      if (moved !== null) {
        return { status: 409, body: { errors: [moved] } };
      }

      if (context.remote) {
        if (hasDisallowedKeys(value, remoteAllow)) {
          return LOCAL_ONLY_REPLY;
        }

        const onDisk = readSettingsFile(configDir).value;
        const merged = isPlainObject(value) ? mergeRemote(isPlainObject(onDisk) ? onDisk : {}, value, remoteAllow) : value;
        const draft = await plugins.resolve(pluginPaths(onDisk, providers) ?? []);
        const result = saveSettings(configDir, merged, version, providers, enabled(), recorded(), draft);

        if (result.version === null) {
          return { status: 409, body: { errors: result.errors } };
        }

        return { status: 200, body: { saved: true, version: result.version } };
      }

      const draft = await plugins.resolve(pluginPaths(value, providers) ?? []);
      const result = saveSettings(configDir, value, version, providers, enabled(), recorded(), draft);

      if (result.version === null) {
        return { status: 409, body: { errors: result.errors } };
      }

      return { status: 200, body: { saved: true, version: result.version } };
    }),
  ];
}

/**
 * Sets `sessions.autoStart` in settings.json, keeping every other key, with the checks of a save from Settings; returns why it could not, or null.
 * The reload that the write causes puts it in force and shows it in every page's list header.
 */
export function autoStartSetter({ configDir, providers, plugins, enabled, recorded }: Pick<SettingsRoutesDeps, 'configDir' | 'providers' | 'plugins' | 'enabled' | 'recorded'>): (on: boolean) => Promise<string | null> {
  return async (on) => {
    const file = readSettingsFile(configDir);

    if (file.error !== null) {
      return file.error;
    }

    // A missing file reads as {}; any other value that is not an object is refused, so the switch never replaces it.
    if (!isPlainObject(file.value)) {
      return 'settings.json must contain an object.';
    }

    const value = file.value;
    const sessions = value['sessions'] ?? {};

    if (!isPlainObject(sessions)) {
      return 'sessions must be an object in settings.json.';
    }

    const draft = await plugins.resolve(pluginPaths(value, providers) ?? []);
    const result = saveSettings(configDir, { ...value, sessions: { ...sessions, autoStart: on } }, file.version, providers, enabled(), recorded(), draft);

    return result.version === null ? result.errors.join(' ') : null;
  };
}

/** Recursive allowlist for settings keys visible and editable on linked/paired devices (`true` allows the whole subtree). */
type AllowTree = true | { [key: string]: AllowTree };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Builds the allowlist matching all Settings pages visible on linked devices (everything except Devices and Advanced). */
function buildRemoteAllowTree(providers: ProviderDeclarations): { [key: string]: AllowTree } {
  const sessions: { [key: string]: AllowTree } = {
    provider: true,
    concurrency: true,
    autoStart: true,
  };

  for (const [, decl] of providers) {
    for (const field of decl.settings.fields) {
      if (field.advanced === true) {
        continue;
      }

      const parts = field.key.split('.');
      let node = sessions;

      for (const part of parts.slice(0, -1)) {
        if (!isPlainObject(node[part])) {
          node[part] = {};
        }

        node = node[part] as { [key: string]: AllowTree };
      }

      node[parts[parts.length - 1]!] = true;
    }
  }

  return {
    sessions,
    triage: true,
    sources: true,
    // Chosen from the repositories the page is given, as a source's repository is.
    primaryRepo: true,
    playbooks: true,
    schedules: true,
    alerts: true,
    web: {
      messageTimes: true,
      foldReplyDetails: true,
      iframeBrowser: true,
      holdToTalk: true,
      background: true,
    },
  };
}

/** Projects `value` to only the keys permitted by `allow`, so local-only/Advanced/unknown settings are never sent to paired devices. */
function projectRemote(value: Record<string, unknown>, allow: { [key: string]: AllowTree }): Record<string, Json> {
  const out: Record<string, Json> = {};

  for (const [key, subAllow] of Object.entries(allow)) {
    if (!Object.hasOwn(value, key)) {
      continue;
    }

    const entry = value[key];

    if (subAllow === true) {
      out[key] = clone(entry as Json);
    } else if (isPlainObject(entry)) {
      const sub = projectRemote(entry, subAllow);

      if (Object.keys(sub).length > 0) {
        out[key] = sub;
      }
    }
  }

  return out;
}

/** True when `draft` contains any key outside `allow` or replaces a scoped section with a non-object. */
function hasDisallowedKeys(draft: unknown, allow: { [key: string]: AllowTree }): boolean {
  if (!isPlainObject(draft)) {
    return false;
  }

  for (const key of Object.keys(draft)) {
    if (!Object.hasOwn(allow, key)) {
      return true;
    }

    const subAllow = allow[key]!;

    if (subAllow === true) {
      continue;
    }

    const entry = draft[key];

    if (!isPlainObject(entry) || hasDisallowedKeys(entry, subAllow)) {
      return true;
    }
  }

  return false;
}

/** Merges an allowlisted remote `draft` onto `current`, preserving every local-only and unknown key in `current`. */
function mergeRemote(current: Record<string, unknown>, draft: Record<string, unknown>, allow: { [key: string]: AllowTree }): Record<string, Json> {
  const out: Record<string, Json> = {};

  // Keep every local-only or unknown key from the on-disk file untouched.
  for (const [key, entry] of Object.entries(current)) {
    if (!Object.hasOwn(allow, key)) {
      out[key] = clone(entry as Json);
    }
  }

  // Apply allowlisted keys from the remote draft (recursing into scoped sections like `sessions` and `web`).
  for (const [key, subAllow] of Object.entries(allow)) {
    if (subAllow === true) {
      if (Object.hasOwn(draft, key)) {
        out[key] = clone(draft[key] as Json);
      }
    } else {
      const curSub = isPlainObject(current[key]) ? current[key] : {};
      const draftSub = isPlainObject(draft[key]) ? draft[key] : {};
      const merged = mergeRemote(curSub, draftSub, subAllow);

      if (Object.keys(merged).length > 0) {
        out[key] = merged;
      }
    }
  }

  return out;
}

/** The `repos` entries of settings.json's value that hold a name and a folder. */
function listedRepos(value: unknown): Array<{ name: string; folder: string }> {
  const repos = isPlainObject(value) ? value['repos'] : undefined;

  return Array.isArray(repos) ? repos.flatMap((entry) => (isPlainObject(entry) && typeof entry['name'] === 'string' && typeof entry['folder'] === 'string' ? [{ name: entry['name'], folder: entry['folder'] }] : [])) : [];
}

/** Open work items per playbook, so deleting a playbook can say what still uses it. */
function openPlaybooks(snapshot: Snapshot): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const item of snapshot.workItems) if (item.status !== 'done' && item.playbook !== null) counts[item.playbook] = (counts[item.playbook] ?? 0) + 1;

  return counts;
}
