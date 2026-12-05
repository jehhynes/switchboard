import { BUILT_IN_PROVIDERS } from '../runtime.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { Store } from '@switchboard/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../app.js';
import { noCli, temp, writeSettings } from './appFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

const WORKER = resolve(import.meta.dirname, '../../dist/read-model/snapshotWorkerMain.js');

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

    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers: BUILT_IN_PROVIDERS, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli }, snapshotWorker: WORKER });

    // A change asks the worker for a build, which is still running when the stop begins.
    app.runtime.send({ type: 'adhoc', prompt: 'Build it', repoRoot: 'D:/scratch', start: false });
    await app.close();

    expect(events).toEqual(['worker ended', 'store closed']);
  });
});
