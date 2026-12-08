import { SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE } from '@switchboard/shared/routes/settingsRoutes';
import { TEMPLATE_VARIABLES } from '@switchboard/domain/settings/template';
import type { ProviderDeclarations } from '@switchboard/domain/contract/provider';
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

/** The Settings editor's routes (PRD R54, architecture.md § Settings): settings.json read with what the editor offers, a draft checked, and saved. */
export function settingsRoutes({ configDir, providers, plugins, config, enabled, recorded, snapshot }: SettingsRoutesDeps): RouteHandler[] {
  /** Why a write from a Settings window that read another config folder is refused, or null; a body without `configDir` names none. */
  const movedFrom = (read: unknown): string | null =>
    typeof read === 'string' && read !== configDir ? `The config folder is now ${configDir}, not ${read}. Settings reads it again; make your change there.` : null;

  return [
    handleRoute(SETTINGS_READ, async () => ({
      status: 200,
      body: {
        settings: readSettingsFile(configDir),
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
      },
    })),
    handleRoute(SETTINGS_CHECK, async ({ settings }) => {
      const draft = await plugins.resolve(pluginPaths(settings, providers) ?? []);

      return { status: 200, body: { issues: checkIssues(settings, providers, enabled(), recorded(), draft) } };
    }),
    handleRoute(SETTINGS_SAVE, async ({ value, version, configDir: read }): Promise<ReplyTo<typeof SETTINGS_SAVE>> => {
      const moved = movedFrom(read);

      if (moved !== null) {
        return { status: 409, body: { errors: [moved] } };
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

/** Open work items per playbook, so deleting a playbook can say what still uses it. */
function openPlaybooks(snapshot: Snapshot): Record<string, number> {
  const counts: Record<string, number> = {};

  for (const item of snapshot.workItems) if (item.status !== 'done' && item.playbook !== null) counts[item.playbook] = (counts[item.playbook] ?? 0) + 1;

  return counts;
}
