import { providerDescriptor } from '@switchboard/domain/providers/provider';
import type { ProviderKind } from '@switchboard/domain/contract/provider';
import type { Registry } from '@switchboard/shared/registry';
import type { SourceIcon } from '@switchboard/shared/routes/listHeaderRoutes';
import type { Config } from '../settings/config.js';
import type { HeldSessions } from '../sessions/heldSessions.js';
import type { HookInstalls } from '../sessions/hookInstalls.js';
import type { SessionLanes } from '../sessions/lanes.js';
import type { SourcesService } from '../sources/service.js';
import type { KeyLabels } from './rows.js';
import type { SnapshotInputs } from './snapshot.js';

export interface SnapshotInputsDeps {
  config(): Config;
  sources: Pick<SourcesService, 'enabled' | 'view'>;
  held: Pick<HeldSessions, 'sessions' | 'state' | 'guarded'>;
  lanes: Pick<SessionLanes, 'resumingIds'>;
  hooks: Pick<HookInstalls, 'errors'>;
  providers: Pick<Registry<ProviderKind>, 'all'>;
  /** The source kind's plugin label; undefined for a kind with no plugin. */
  kindInfo(kind: string): { label: string; icon?: SourceIcon } | undefined;
  /** The registered source kinds' key labels (`keyLabelsOf`). */
  keyLabels(): KeyLabels;
  /** The folder holding settings.json. */
  configDir: string;
  now(): number;
}

/** What the snapshot shows beyond the store, read as one structured-cloneable message for the snapshot worker. */
export function snapshotInputsOf(deps: SnapshotInputsDeps): () => SnapshotInputs {
  return () => {
    const { settings, playbooks, settingsError, playbookErrors } = deps.config();

    return {
      settings,
      playbooks: [...playbooks],
      settingsError,
      playbookErrors: playbookErrors.map(({ name, error }) => ({ name, error })),
      enabled: [...deps.sources.enabled()],
      ...deps.sources.view(),
      held: deps.held.sessions(),
      holder: deps.held.state(),
      guarded: deps.held.guarded(),
      resuming: deps.lanes.resumingIds(),
      ...deps.hooks.errors(),
      kinds: Object.fromEntries(Object.values(settings.sources).map(({ kind }) => [kind, deps.kindInfo(kind) ?? { label: kind }])),
      keyLabels: deps.keyLabels(),
      providers: deps.providers.all().map(providerDescriptor),
      now: deps.now(),
      configDir: deps.configDir,
    };
  };
}
