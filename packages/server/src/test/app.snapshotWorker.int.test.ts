import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '@switchboard/core';
import { createServerApp } from '../app.js';
import { buildSnapshot } from '../read-model/snapshot.js';
import type { Snapshot } from '../read-model/snapshot.js';
import type { SnapshotReply, SnapshotRequest } from '../read-model/snapshotWorker.js';
import { BUILT_IN_PROVIDERS } from '../runtime.js';
import { closers, noCli, temp, writeSettings } from './appFixtures.js';
import { until } from './helpers.js';
import { LINK_KINDS } from './linkKinds.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { WORK_ACTIONS } from './workActions.js';

const WORKER = resolve(import.meta.dirname, '../../dist/read-model/snapshotWorkerMain.js');

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the snapshot worker', () => {
  it('shows sessions by the providers the composition root gives the app, as the main thread does', async () => {
    const claude = join(temp.home, 'claude.exe');
    writeFileSync(claude, '', { mode: 0o755 });
    writeSettings({ sessions: { installHooks: false, claudePath: claude } });
    const requests: SnapshotRequest[] = [];
    const replies: SnapshotReply[] = [];
    const post = Worker.prototype.postMessage;
    const on = Worker.prototype.on;

    vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: Worker, request: SnapshotRequest) {
      requests.push(request);
      post.call(this, request);
    });
    vi.spyOn(Worker.prototype, 'on').mockImplementation(function (this: Worker, event: string | symbol, listener: (...args: any[]) => void) {
      return on.call(this, event, event === 'message' ? (reply: SnapshotReply) => (replies.push(reply), listener(reply)) : listener);
    });

    // Only Claude, relabelled: a Codex session is one of a provider this server does not register.
    const providers = [['claude', { ...BUILT_IN_PROVIDERS[0]![1], label: 'Claude here' }]] as const;
    const app = await createServerApp({ linkKinds: LINK_KINDS, workActions: WORK_ACTIONS, providers, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli }, snapshotWorker: WORKER });
    closers.push(() => app.close());
    const store = app.runtime['deps'].store;

    app.runtime.send({ type: 'adhoc', prompt: 'Two sessions', repoRoot: 'D:/scratch', start: false });
    const workItemId = store.work.workItemsForTicket(store.work.tickets('adhoc').at(-1)!.id)[0]!.id;
    const session = { workItemId, kind: 'task', cwd: 'D:/scratch', state: 'idle', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] } satisfies Partial<Session>;

    store.sessions.insertSession({ ...session, id: 'thread-1', provider: 'codex', nativeSessionId: 'thread-native', shortId: 'thread-short', execution: 'app-server', launchId: 'launch-1' });
    store.sessions.insertSession({ ...session, id: 'held-1', provider: 'claude', nativeSessionId: 'held-native', shortId: 'held-short', codeMode: true, launchId: 'launch-2' });
    // A change asks the worker for a build, which now reads both sessions.
    app.runtime.send({ type: 'adhoc', prompt: 'Rebuild', repoRoot: 'D:/scratch', start: false });

    const built = await until(() => {
      const reply = replies.filter((one): one is Extract<SnapshotReply, { snapshot: string }> => 'snapshot' in one).at(-1);
      const snapshot = reply === undefined ? null : (JSON.parse(reply.snapshot) as Snapshot);

      return snapshot?.workItems.find((item) => item.id === workItemId)?.sessions.length === 2 ? { snapshot, inputs: requests.find((one) => one.id === reply!.id)!.inputs } : null;
    }, 10_000);

    expect(built.snapshot).toEqual(JSON.parse(JSON.stringify(buildSnapshot(store, built.inputs, app.runtime.providers.all()))));
    expect(built.snapshot.providers.map(({ id, label }) => [id, label])).toEqual([['claude', 'Claude here']]);
    expect(built.snapshot.workItems.find((item) => item.id === workItemId)!.sessions.map(({ id, view }) => [id, view.noMessages])).toEqual([
      ['thread-1', expect.stringContaining('codex')],
      ['held-1', null],
    ]);
  });
});
