import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '@switchboard/core/db/store';
import type { Session } from '@switchboard/domain/model';
import { createServerApp } from '../root.js';
import { windowsDir } from '../access/workspaces.js';
import { readModel } from '../read-model/readModel.js';
import { buildSnapshot } from '../read-model/snapshot.js';
import type { Snapshot } from '../read-model/snapshot.js';
import type { SnapshotReply, SnapshotRequest } from '../read-model/snapshotWorker.js';
import { useAppHome, closers, noCli, temp, writeSettings } from './appFixtures.js';
import { until } from './helpers.js';
import { testRoot } from './roots.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { heldRecord } from '@switchboard/claude';
import { threadRecord } from '@switchboard/codex';

useAppHome();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the snapshot worker', () => {
  it("shows the composition root's providers, link kinds and work item actions, as the main thread does", async () => {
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

    // Claude alone, with its label, view and limit continuation changed, so a Codex session is one of a provider this server does not register; GitHub's issue kind alone; one more action.
    const { script, contributions } = await testRoot('selectedRoot.mjs');
    const app = await createServerApp({ contributions, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli }, snapshotWorker: script });
    closers.push(() => app.close());
    const store = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));
    closers.push(() => store.close());

    app.services.flow.send({ type: 'adhoc', prompt: 'Two sessions', repoRoot: temp.home, start: false });
    const ticketId = store.work.tickets('adhoc').at(-1)!.id;
    const workItemId = store.work.workItemsForTicket(ticketId)[0]!.id;
    const session = { workItemId, kind: 'task', cwd: temp.home, state: 'idle', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] } satisfies Partial<Session>;

    store.sessions.insertSession({ ...session, id: 'thread-1', provider: 'codex', nativeSessionId: 'thread-native', shortId: 'thread-short', providerRecord: threadRecord(null), launchId: 'launch-1' });
    store.sessions.insertSession({ ...session, id: 'held-1', provider: 'claude', nativeSessionId: 'held-native', shortId: 'held-short', providerRecord: heldRecord(true), launchId: 'launch-2' });
    store.work.addLink({ ticketId, label: 'Fix', target: 'https://github.com/acme/app/pull/12', reportedAt: 0, mentioned: false });
    store.work.addLink({ ticketId, label: 'Bug', target: 'https://github.com/acme/app/issues/7', reportedAt: 0, mentioned: false });
    // A change asks the worker for a build, which now reads both sessions and both links.
    app.services.flow.send({ type: 'adhoc', prompt: 'Rebuild', repoRoot: temp.home, start: false });

    const built = await until(() => {
      const reply = replies.filter((one): one is Extract<SnapshotReply, { snapshot: string }> => 'snapshot' in one).at(-1);
      const snapshot = reply === undefined ? null : (JSON.parse(reply.snapshot) as Snapshot);

      return snapshot?.workItems.find((item) => item.id === workItemId)?.sessions.length === 2 ? { snapshot, model: JSON.parse(reply!.model) as ReturnType<typeof readModel>, inputs: requests.find((one) => one.id === reply!.id)!.inputs } : null;
    }, 10_000);
    const main = buildSnapshot(store, built.inputs, app.services.providers.all());

    expect(built.snapshot).toEqual(JSON.parse(JSON.stringify(main)));
    expect(built.model).toEqual(JSON.parse(JSON.stringify(readModel(main, built.inputs.now, windowsDir(temp.home), contributions.linkKinds, contributions.workActions))));
    expect(built.snapshot.providers.map(({ id, label }) => [id, label])).toEqual([['claude', 'Claude here']]);
    expect(built.snapshot.workItems.find((item) => item.id === workItemId)!.sessions.map(({ id, view }) => [id, view.noMessages])).toEqual([
      ['thread-1', expect.stringContaining('codex')],
      ['held-1', 'Not taken here.'],
    ]);
    // The held session is the work item's latest, so its provider continues it after a limit.
    expect(built.snapshot.workItems.find((item) => item.id === workItemId)!.limitContinues).toBe('Claude here');

    const row = built.model.groups.flatMap((group) => group.rows).find((one) => one.workItemId === workItemId)!;

    // The pull request link is no kind of this root's, the issue link is.
    expect(row.links.map((link) => [link.url, link.kind])).toEqual([
      ['https://github.com/acme/app/pull/12', 'url'],
      ['https://github.com/acme/app/issues/7', 'issue'],
    ]);
    expect(JSON.stringify(row)).toContain('acme-archive');
  });
});
