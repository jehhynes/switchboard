import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { Worker } from 'node:worker_threads';
import { Store } from '@switchboard/core/db/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import { useAppHome, noCli, temp, writeSettings } from './appFixtures.js';
import { testRoot } from './roots.js';

useAppHome();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('stopping the server', () => {
  it('closes the store only once the read-model worker has ended', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const events: string[] = [];
    const terminate = Worker.prototype.terminate;
    const close = Store.prototype.close;

    vi.spyOn(Worker.prototype, 'terminate').mockImplementation(function (this: Worker) {
      return terminate.call(this).then((code) => (events.push('worker ended'), code));
    });
    vi.spyOn(Store.prototype, 'close').mockImplementation(function (this: Store) {
      events.push('store closed');
      close.call(this);
    });

    const { script, contributions } = await testRoot('builtInRoot.mjs');
    const app = await createServerApp({ contributions, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli }, snapshotWorker: script });

    // A change asks the worker for a build, which is still running when the stop begins.
    app.services.flow.send({ type: 'adhoc', prompt: 'Build it', repoRoot: 'D:/scratch', start: false });
    await app.close();

    expect(events).toEqual(['worker ended', 'store closed']);
  });
});
