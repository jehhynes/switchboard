import { DEFAULT_SETTINGS } from '../../test/providers.js';
import { Store } from '@switchboard/core';
import type { SnapshotInputs } from '../snapshot.js';
import { PROVIDERS } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

export const T0 = Date.UTC(2026, 10, 19, 12);

export const inputs = (): SnapshotInputs => ({
  settings: DEFAULT_SETTINGS,
  keyLabels: BUILT_IN_KEY_LABELS,
  playbooks: [],
  settingsError: null,
  playbookErrors: [],
  enabled: [],
  sources: [],
  held: [],
  holder: null,
  guarded: [],
  resuming: [],
  nodeError: null,
  hookErrors: { claude: null, codex: null },
  sourceErrors: {},
  kinds: {},
  providers: PROVIDERS,
  now: T0,
  configDir: 'C:/cfg',
});

/** A store with one running work item: in memory, or in a new file at `path`. */
export function storeWithItem(path?: string): Store {
  if (path !== undefined) {
    migrated.write(path);
  }

  const store = path === undefined ? migrated.open() : Store.open(path);
  const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: '1', ref: '#1', sourceId: null, title: 'Built in a worker', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' } as never);

  store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: T0 } as never);

  return store;
}

export const until = async (test: () => boolean): Promise<void> => {
  for (const deadline = Date.now() + 10_000; !test(); ) {
    if (Date.now() > deadline) {
      throw new Error('timed out');
    }

    await new Promise((done) => setTimeout(done, 20));
  }
};

